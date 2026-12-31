use chrono::Local;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

use crate::adapter::sync_agents;
use crate::cloud_sync::{
    is_cloud_configured, is_cloud_sync_backed_off, sync_cloud_if_idle, was_recent_cloud_pull,
};
use crate::config::{expand_path, load_config};
use crate::manifest::load_manifest;
use crate::mcp::{index_vault_hybrid_if_changed, mark_index_dirty};

const CLOUD_AUTO_SYNC_INTERVAL: Duration = Duration::from_secs(900);
const CLOUD_FOCUS_SYNC_COOLDOWN_SECS: u64 = 300;
const CLOUD_LOCAL_PUSH_DEBOUNCE: Duration = Duration::from_secs(5);
const CLOUD_PULL_ECHO_WINDOW_MS: u64 = 4_500;

static LAST_FOCUS_CLOUD_SYNC_SECS: AtomicU64 = AtomicU64::new(0);

/// Trigger a quiet, rate-limited background Cloud <-> Local pull when the user switches to MemoryDeck
/// (at most once every 5m, emitting `vault-changed` ONLY if new cloud notes arrived).
pub fn trigger_cloud_sync_on_focus(app: AppHandle) {
    if is_cloud_sync_backed_off() {
        return;
    }
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let prev = LAST_FOCUS_CLOUD_SYNC_SECS.load(Ordering::Acquire);
    if now_secs.saturating_sub(prev) < CLOUD_FOCUS_SYNC_COOLDOWN_SECS {
        return;
    }
    if LAST_FOCUS_CLOUD_SYNC_SECS
        .compare_exchange(prev, now_secs, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    let vault = PathBuf::from(load_config().vault_path);
    if vault.is_dir() {
        trigger_cloud_sync_background(app, vault);
    }
}

fn is_cloud_synced_rel_path(rel: &str) -> bool {
    rel.ends_with(".md")
        && !rel.contains("/templates/")
        && !rel.contains(".sync-conflict-")
        && (rel.starts_with("02_memory/")
            || rel.starts_with("06_sources/")
            || rel.starts_with("05_journals/"))
}

fn trigger_cloud_sync_background(app: AppHandle, vault: PathBuf) {
    thread::spawn(move || {
        if !is_cloud_configured() {
            return;
        }
        let Ok(manifest) = load_manifest(&vault) else {
            return;
        };
        if manifest.mcp_server.engine != "remote-http" {
            return;
        }
        let idx = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        if let Ok(Some(rep)) = sync_cloud_if_idle(
            &vault,
            &idx,
            Some(&manifest.mcp_server.ollama_url),
            Some(&manifest.mcp_server.embedding_model),
        ) {
            if rep.pulled > 0 || rep.conflicts > 0 {
                let _ = app.emit(
                    "vault-changed",
                    VaultChangeEvent {
                        kind: "cloud_sync".to_string(),
                        paths: vec![],
                        timestamp: Local::now().to_rfc3339(),
                    },
                );
            }
        }
    });
}

/// Periodic background Cloud <-> Local two-way pull loop (startup warmup + every 15 minutes).
pub fn start_cloud_auto_sync_loop(app: AppHandle, initial_vault: PathBuf) {
    thread::spawn(move || {
        // Short startup delay so initial UI render finishes immediately
        thread::sleep(Duration::from_secs(15));
        loop {
            let cfg_vault = PathBuf::from(load_config().vault_path);
            let vault_path = if cfg_vault.is_dir() {
                cfg_vault
            } else {
                initial_vault.clone()
            };
            if vault_path.is_dir() && is_cloud_configured() && !is_cloud_sync_backed_off() {
                if let Ok(manifest) = load_manifest(&vault_path) {
                    if manifest.mcp_server.engine == "remote-http" {
                        let idx = expand_path(&manifest.mcp_server.index_dir, Some(&vault_path));
                        if let Ok(Some(rep)) = sync_cloud_if_idle(
                            &vault_path,
                            &idx,
                            Some(&manifest.mcp_server.ollama_url),
                            Some(&manifest.mcp_server.embedding_model),
                        ) {
                            if rep.pulled > 0 || rep.conflicts > 0 {
                                let _ = app.emit(
                                    "vault-changed",
                                    VaultChangeEvent {
                                        kind: "cloud_sync".to_string(),
                                        paths: vec![],
                                        timestamp: Local::now().to_rfc3339(),
                                    },
                                );
                            }
                        }
                    }
                }
            }
            thread::sleep(CLOUD_AUTO_SYNC_INTERVAL);
        }
    });
}

#[derive(Debug, Clone, Serialize)]
pub struct VaultChangeEvent {
    pub kind: String,
    pub paths: Vec<String>,
    pub timestamp: String,
}

/// Real-time background vault watcher with silent zero-click drift healing:
/// - Incrementally updates local SQLite FTS5 + Ollama vector index whenever a note changes.
/// - Auto-recompiles Hermes compact files or re-links new skills when MEMORY.md, USER.md, or 03_skills/ changes.
/// - Emits debounced live UI events so Dashboard & Menu Bar stay fresh with zero polling.
pub fn start_vault_watcher(app: AppHandle, vault_path: PathBuf) {
    start_cloud_auto_sync_loop(app.clone(), vault_path.clone());
    thread::spawn(move || {
        let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
        let mut watcher = match RecommendedWatcher::new(
            move |res| {
                let _ = tx.send(res);
            },
            notify::Config::default().with_poll_interval(Duration::from_secs(2)),
        ) {
            Ok(w) => w,
            Err(_) => return,
        };

        let mut watching = false;
        if vault_path.is_dir() && watcher.watch(&vault_path, RecursiveMode::Recursive).is_ok() {
            watching = true;
        }

        let mut last_emit = Instant::now() - Duration::from_secs(10);
        let mut pending_paths: Vec<String> = Vec::new();
        let mut last_kind = String::from("modify");
        let mut pending_cloud_push_since: Option<Instant> = None;

        let handle_batch = |app: &AppHandle, vault: &PathBuf, kind: String, paths: Vec<String>| {
            let only_device_presence =
                !paths.is_empty() && paths.iter().all(|p| p.starts_with("04_progress/devices/"));

            // Silent background maintenance: keep local index fresh & heal skill/memory drift
            if !only_device_presence {
                mark_index_dirty();
                if let Ok(manifest) = load_manifest(vault) {
                    let idx = expand_path(&manifest.mcp_server.index_dir, Some(vault));
                    let _ = index_vault_hybrid_if_changed(
                        vault,
                        &idx,
                        Some(&manifest.mcp_server.ollama_url),
                        Some(&manifest.mcp_server.embedding_model),
                    );
                    // Never auto-execute synced `registry/agents.manifest.yaml` changes without user action
                    let needs_sync = paths.iter().any(|p| {
                        p == "AGENTS.md"
                            || p == "MEMORY.md"
                            || p == "USER.md"
                            || p.starts_with("03_skills/")
                    });
                    if needs_sync {
                        let cfg = load_config();
                        let repo = PathBuf::from(&cfg.repo_path);
                        let _ = sync_agents(vault, Some(&repo), &manifest, None);
                    }
                }
            }

            let payload = VaultChangeEvent {
                kind,
                paths,
                timestamp: Local::now().to_rfc3339(),
            };
            let _ = app.emit("vault-changed", payload);
        };

        let mut active_vault = vault_path;
        let mut last_cfg_check = Instant::now();

        loop {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(Ok(event)) => {
                    if matches!(event.kind, notify::EventKind::Access(_)) {
                        continue;
                    }
                    for p in &event.paths {
                        let s = p.to_string_lossy();
                        let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                        if s.contains("/.git/")
                            || s.contains("/.obsidian/")
                            || s.contains("/.trash/")
                            || s.contains("/.index/")
                            || s.ends_with(".DS_Store")
                            || s.ends_with(".tmp")
                            || fname.starts_with(".syncthing.")
                            || fname == ".memorydeck-lock"
                        {
                            continue;
                        }
                        if let Ok(rel) = p.strip_prefix(&active_vault) {
                            let rel_s = rel.to_string_lossy().to_string();
                            if !rel_s.is_empty() && !pending_paths.contains(&rel_s) {
                                pending_paths.push(rel_s);
                            }
                        }
                    }
                    last_kind = format!("{:?}", event.kind);
                    if !pending_paths.is_empty() && last_emit.elapsed() >= Duration::from_millis(800) {
                        let batch = std::mem::take(&mut pending_paths);
                        if batch.iter().any(|p| is_cloud_synced_rel_path(p))
                            && !was_recent_cloud_pull(CLOUD_PULL_ECHO_WINDOW_MS)
                        {
                            pending_cloud_push_since = Some(Instant::now());
                        }
                        handle_batch(&app, &active_vault, last_kind.clone(), batch);
                        last_emit = Instant::now();
                    }
                }
                Ok(Err(_)) => {}
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // Re-attach watcher dynamically if user updated vault_path in Settings
                    if last_cfg_check.elapsed() >= Duration::from_secs(5) {
                        last_cfg_check = Instant::now();
                        let next_vault = PathBuf::from(load_config().vault_path);
                        if next_vault != active_vault && next_vault.is_dir() {
                            if watching {
                                let _ = watcher.unwatch(&active_vault);
                            }
                            active_vault = next_vault;
                            watching = watcher
                                .watch(&active_vault, RecursiveMode::Recursive)
                                .is_ok();
                        }
                    }
                    if !watching && active_vault.is_dir() {
                        if watcher.watch(&active_vault, RecursiveMode::Recursive).is_ok() {
                            watching = true;
                        }
                    }
                    if !pending_paths.is_empty() {
                        let batch = std::mem::take(&mut pending_paths);
                        if batch.iter().any(|p| is_cloud_synced_rel_path(p))
                            && !was_recent_cloud_pull(CLOUD_PULL_ECHO_WINDOW_MS)
                        {
                            pending_cloud_push_since = Some(Instant::now());
                        }
                        handle_batch(&app, &active_vault, last_kind.clone(), batch);
                        last_emit = Instant::now();
                    }
                    if let Some(since) = pending_cloud_push_since {
                        if since.elapsed() >= CLOUD_LOCAL_PUSH_DEBOUNCE {
                            pending_cloud_push_since = None;
                            trigger_cloud_sync_background(app.clone(), active_vault.clone());
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });
}
