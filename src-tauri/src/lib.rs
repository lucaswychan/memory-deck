pub mod adapter;
pub mod backup;
pub mod chat_apps;
pub mod cloud_sync;
#[cfg(all(feature = "desktop", not(any(target_os = "ios", target_os = "android"))))]
pub mod commands;
pub mod config;
pub mod config_merge;
pub mod devices;
pub mod dream;
pub mod local_http;
pub mod manifest;
pub mod mcp;
#[cfg(feature = "tauri-app")]
pub mod mobile_commands;
pub mod mobile_vault;
pub mod oauth;
pub mod sync_git;
pub mod tunnel;
pub mod updater;
pub mod vault;
#[cfg(all(feature = "desktop", not(any(target_os = "ios", target_os = "android"))))]
pub mod watcher;

#[cfg(all(feature = "desktop", not(any(target_os = "ios", target_os = "android"))))]
use std::path::PathBuf;
#[cfg(all(feature = "desktop", not(any(target_os = "ios", target_os = "android"))))]
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, PhysicalPosition, WindowEvent,
};

#[cfg(all(feature = "desktop", target_os = "macos"))]
pub fn apply_macos_liquid_glass(
    win: &tauri::WebviewWindow,
    radius: f64,
    glass_style: &str,
    transparency: u8,
    fallback_material: window_vibrancy::NSVisualEffectMaterial,
) {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use window_vibrancy::{
        apply_vibrancy, clear_liquid_glass, clear_vibrancy, NSVisualEffectMaterial,
        NSVisualEffectState,
    };

    static LAST_VIBRANCY: OnceLock<Mutex<HashMap<String, (u64, u64)>>> = OnceLock::new();

    let style_owned = glass_style.trim().to_ascii_lowercase();
    let clamped = transparency.min(100);
    // Use native NSVisualEffectView locked to NSVisualEffectState::Active instead of NSGlassEffectView:
    // macOS 26/27 NSGlassEffectView exposes no public Active lock and forces _windowChangedKeyState
    // subdued-to-clear flashes on every focus switch while reparenting WKWebView.
    let material = if clamped == 0 {
        NSVisualEffectMaterial::WindowBackground
    } else {
        match style_owned.as_str() {
            "regular" => fallback_material,
            "tinted" => NSVisualEffectMaterial::UnderWindowBackground,
            _ => NSVisualEffectMaterial::HudWindow,
        }
    };

    let key = (material as u64, radius.to_bits());
    let label = win.label().to_string();
    let cache = LAST_VIBRANCY.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache.lock() {
        if guard.get(&label).copied() == Some(key) {
            return;
        }
        guard.insert(label.clone(), key);
    }

    let win_for_glass = win.clone();
    if win
        .with_webview(move |_webview| {
            let _ = clear_liquid_glass(&win_for_glass);
            let _ = clear_vibrancy(&win_for_glass);
            let _ = apply_vibrancy(
                &win_for_glass,
                material,
                Some(NSVisualEffectState::Active),
                Some(radius),
            );
        })
        .is_err()
    {
        if let Ok(mut guard) = cache.lock() {
            guard.remove(&label);
        }
    }
}

#[cfg(all(feature = "tauri-app", any(target_os = "ios", target_os = "android")))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|_app| {
            let cfg = config::load_config();
            let vault_path = std::path::PathBuf::from(&cfg.vault_path);
            let _ = std::fs::create_dir_all(&vault_path);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            mobile_commands::mobile_get_snapshot_cmd,
            mobile_commands::mobile_search_cmd,
            mobile_commands::mobile_read_note_cmd,
            mobile_commands::mobile_save_note_cmd,
            mobile_commands::mobile_delete_note_cmd,
            mobile_commands::mobile_get_sync_config_cmd,
            mobile_commands::mobile_save_sync_config_cmd,
            mobile_commands::mobile_list_dirty_notes_cmd,
            mobile_commands::mobile_mark_pushed_cmd,
            mobile_commands::mobile_find_missing_manifest_paths_cmd,
            mobile_commands::mobile_apply_bundle_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while building MemoryDeck Mobile application");
}

#[cfg(all(feature = "desktop", not(any(target_os = "ios", target_os = "android"))))]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let cfg = config::load_config();
            let vault_path = PathBuf::from(&cfg.vault_path);

            // Start real-time notify watcher on ~/agent_memory
            watcher::start_vault_watcher(app.handle().clone(), vault_path);

            // Auto-upgrade any legacy `--stage` nightly Dream LaunchAgent plist to `--scheduled`
            let dream_cfg = cfg.clone();
            std::thread::spawn(move || {
                dream::sync_dream_launch_agent_if_outdated(&dream_cfg);
            });

            // Build native macOS Menu Bar right-click menu
            let open_item =
                MenuItem::with_id(app, "open_dashboard", "Open MemoryDeck Dashboard", true, None::<&str>)?;
            let sync_item =
                MenuItem::with_id(app, "sync_all", "Sync All Devices", true, None::<&str>)?;
            let snapshot_enabled = cfg.machine_role == config::MachineRole::PrimaryHistorian;
            let snapshot_item = MenuItem::with_id(
                app,
                "git_snapshot",
                "Snapshot Memory (Git)",
                snapshot_enabled,
                None::<&str>,
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItem::with_id(app, "quit", "Quit MemoryDeck", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[&open_item, &sync_item, &snapshot_item, &sep, &quit_item],
            )?;

            let tray_icon_img =
                Image::from_bytes(include_bytes!("../icons/tray-icon.png"))?;

            let _tray = TrayIconBuilder::with_id("memorydeck-tray")
                .icon_templated(tray_icon_img)
                .tooltip("MemoryDeck — Shared AI Agent Memory & Skills")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open_dashboard" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                    }
                    "sync_all" => {
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            let cfg = config::load_config();
                            let vault = PathBuf::from(&cfg.vault_path);
                            if let Ok(m) = manifest::load_manifest(&vault) {
                                let _ = devices::sync_all_devices(&cfg, &m);
                                let _ = app_handle.emit("tray-sync-complete", ());
                            }
                        });
                    }
                    "git_snapshot" => {
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            let cfg = config::load_config();
                            let _ = sync_git::run_git_snapshot(&cfg, "memorydeck", None);
                            let _ = app_handle.emit(
                                "vault-changed",
                                watcher::VaultChangeEvent {
                                    kind: "git_snapshot".to_string(),
                                    paths: vec![],
                                    timestamp: chrono::Local::now().to_rfc3339(),
                                },
                            );
                        });
                    }
                    "quit" => {
                        if crate::updater::is_install_in_flight() {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        } else {
                            app.exit(0);
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(pop) = app.get_webview_window("tray-popover") {
                            let is_visible = pop.is_visible().unwrap_or(false);
                            if is_visible {
                                let _ = pop.hide();
                            } else {
                                let fallback_scale = pop.scale_factor().unwrap_or(2.0);
                                let raw_x = match rect.position {
                                    tauri::Position::Physical(p) => p.x,
                                    tauri::Position::Logical(l) => (l.x * fallback_scale) as i32,
                                };
                                let raw_y = match rect.position {
                                    tauri::Position::Physical(p) => p.y,
                                    tauri::Position::Logical(l) => (l.y * fallback_scale) as i32,
                                };

                                let target_monitor = pop
                                    .available_monitors()
                                    .ok()
                                    .and_then(|mons| {
                                        mons.into_iter().find(|m| {
                                            let pos = m.position();
                                            let sz = m.size();
                                            raw_x >= pos.x
                                                && raw_x < pos.x + sz.width as i32
                                                && raw_y >= pos.y
                                                && raw_y < pos.y + sz.height as i32
                                        })
                                    })
                                    .or_else(|| pop.current_monitor().ok().flatten());

                                let scale = target_monitor
                                    .as_ref()
                                    .map(|m| m.scale_factor())
                                    .unwrap_or(fallback_scale);
                                let pop_width = (324.0 * scale) as i32;
                                let margin = (12.0 * scale) as i32;
                                let icon_x = match rect.position {
                                    tauri::Position::Physical(p) => p.x,
                                    tauri::Position::Logical(l) => (l.x * scale) as i32,
                                };
                                let icon_y = match rect.position {
                                    tauri::Position::Physical(p) => p.y,
                                    tauri::Position::Logical(l) => (l.y * scale) as i32,
                                };
                                let icon_w = match rect.size {
                                    tauri::Size::Physical(s) => s.width as i32,
                                    tauri::Size::Logical(s) => (s.width * scale) as i32,
                                };
                                let icon_h = match rect.size {
                                    tauri::Size::Physical(s) => s.height as i32,
                                    tauri::Size::Logical(s) => (s.height * scale) as i32,
                                };

                                let mut x = icon_x + icon_w / 2 - pop_width / 2;
                                if let Some(mon) = target_monitor {
                                    let mon_x = mon.position().x;
                                    let mon_w = mon.size().width as i32;
                                    let min_x = mon_x + margin;
                                    let max_x = (mon_x + mon_w - pop_width - margin).max(min_x);
                                    x = x.clamp(min_x, max_x);
                                }
                                let y = icon_y + icon_h + (6.0 * scale) as i32;
                                let _ = pop.set_position(PhysicalPosition::new(x, y));
                                let _ = pop.show();
                                let _ = pop.set_focus();
                                let _ = app.emit("tray-popover-opened", ());
                            }
                        }
                    }
                })
                .build(app)?;

            let initial_theme = cfg.dark_mode.map(|d| {
                if d {
                    tauri::Theme::Dark
                } else {
                    tauri::Theme::Light
                }
            });

            if let Some(pop) = app.get_webview_window("tray-popover") {
                if let Some(t) = initial_theme {
                    let _ = pop.set_theme(Some(t));
                }
                #[cfg(target_os = "macos")]
                apply_macos_liquid_glass(
                    &pop,
                    22.0,
                    &cfg.glass_style,
                    cfg.glass_transparency,
                    window_vibrancy::NSVisualEffectMaterial::Popover,
                );
                let pop_clone = pop.clone();
                pop.on_window_event(move |event| {
                    if let WindowEvent::Focused(false) = event {
                        let _ = pop_clone.hide();
                    }
                });
            }

            if let Some(main_win) = app.get_webview_window("main") {
                if let Some(t) = initial_theme {
                    let _ = main_win.set_theme(Some(t));
                }
                #[cfg(target_os = "macos")]
                apply_macos_liquid_glass(
                    &main_win,
                    26.0,
                    &cfg.glass_style,
                    cfg.glass_transparency,
                    window_vibrancy::NSVisualEffectMaterial::Sidebar,
                );
                let main_clone = main_win.clone();
                let app_handle_for_focus = app.handle().clone();
                main_win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = main_clone.hide();
                    }
                    WindowEvent::Focused(true) => {
                        watcher::trigger_cloud_sync_on_focus(app_handle_for_focus.clone());
                    }
                    _ => {}
                });

                // Safety fallback: reveal main window even if frontend boot stalls or errors
                let main_fallback = main_win.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(750));
                    if !main_fallback.is_visible().unwrap_or(true) {
                        let _ = main_fallback.show();
                        let _ = main_fallback.set_focus();
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_dashboard_snapshot,
            commands::get_tray_snapshot_cmd,
            commands::bootstrap_fresh_vault_cmd,
            commands::save_keybindings_cmd,
            commands::save_chat_app_tone_cmd,
            commands::mark_chat_app_synced_cmd,
            commands::import_chat_memories_cmd,
            commands::sync_all_cmd,
            commands::auto_discover_sync_all_cmd,
            commands::connect_agent_one_click_cmd,
            commands::check_mcp_health_cmd,
            commands::search_mcp_cmd,
            commands::reindex_hybrid_cmd,
            commands::pull_ollama_model_cmd,
            commands::set_mcp_engine_cmd,
            commands::toggle_agent_cmd,
            commands::upsert_agent_cmd,
            commands::delete_agent_cmd,
            commands::toggle_skill_cmd,
            commands::create_skill_cmd,
            commands::delete_skill_cmd,
            commands::restore_backup_cmd,
            commands::read_vault_file_cmd,
            commands::write_vault_file_cmd,
            commands::delete_vault_file_cmd,
            commands::write_memory_note_cmd,
            commands::create_claim_cmd,
            commands::release_claim_cmd,
            commands::get_syncthing_status_cmd,
            commands::get_devices_overview_cmd,
            commands::sync_all_devices_cmd,
            commands::enable_peer_sync_cmd,
            commands::prepare_companion_mac_cmd,
            commands::pair_syncthing_device_cmd,
            commands::unpair_device_cmd,
            commands::revoke_cloud_client_cmd,
            commands::set_vault_git_remote_cmd,
            commands::resolve_conflict_cmd,
            commands::git_snapshot_cmd,
            commands::toggle_auto_snapshot_cmd,
            commands::get_dream_brief_cmd,
            commands::apply_dream_hunks_cmd,
            commands::apply_staged_proposal_cmd,
            commands::dismiss_staged_proposal_cmd,
            commands::draft_dream_ollama_cmd,
            commands::list_dream_agent_models_cmd,
            commands::draft_dream_with_agent_cmd,
            commands::cancel_dream_run_cmd,
            commands::set_dream_agent_cmd,
            commands::set_dream_agent_model_cmd,
            commands::toggle_auto_dream_cmd,
            commands::get_bootstrap_script_cmd,
            commands::export_bootstrap_script_cmd,
            commands::update_app_config_cmd,
            commands::toggle_pin_note_cmd,
            commands::open_vault_path_in_dashboard_cmd,
            commands::open_external_url_cmd,
            commands::fetch_url_metadata_cmd,
            commands::open_main_dashboard_cmd,
            commands::hide_tray_popover_cmd,
            commands::set_app_theme_cmd,
            commands::set_liquid_glass_cmd,
            commands::get_cloud_mcp_status_cmd,
            commands::connect_cloud_mcp_cmd,
            commands::disconnect_cloud_mcp_cmd,
            commands::sync_cloud_bidirectional_cmd,
            commands::get_direct_tunnel_status_cmd,
            commands::setup_cloudflare_named_tunnel_cmd,
            commands::setup_tailscale_funnel_cmd,
            commands::disconnect_direct_tunnel_cmd,
            commands::check_for_updates_cmd,
            commands::install_app_update_cmd,
            commands::quit_app_cmd,
            mobile_commands::mobile_get_snapshot_cmd,
            mobile_commands::mobile_search_cmd,
            mobile_commands::mobile_read_note_cmd,
            mobile_commands::mobile_save_note_cmd,
            mobile_commands::mobile_delete_note_cmd,
            mobile_commands::mobile_get_sync_config_cmd,
            mobile_commands::mobile_save_sync_config_cmd,
            mobile_commands::mobile_list_dirty_notes_cmd,
            mobile_commands::mobile_mark_pushed_cmd,
            mobile_commands::mobile_find_missing_manifest_paths_cmd,
            mobile_commands::mobile_apply_bundle_cmd,
        ])
        .build(tauri::generate_context!())
        .expect("error while building MemoryDeck application")
        .run(|app, event| {
            match event {
                tauri::RunEvent::ExitRequested { api, code, .. } => {
                    if code.is_none() && crate::updater::is_install_in_flight() {
                        api.prevent_exit();
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                }
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen {
                    has_visible_windows: false,
                    ..
                } => {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                }
                _ => {}
            }
        });
}
