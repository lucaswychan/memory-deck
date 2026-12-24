use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use crate::adapter::{
    auto_discover_and_sync_all, connect_and_sync_agent, evaluate_all_agents_with_context,
    sync_agents, AgentHealthCard, SyncReport,
};
use crate::backup::{list_backups, restore_backup, BackupSummary};
use crate::config::{expand_path, load_config, save_config, AppConfig, MachineRole};
use crate::devices::{
    count_linked_devices_fast, enable_peer_sync, get_devices_overview, pair_syncthing_device,
    prepare_companion_mac, revoke_cloud_client, set_vault_git_remote, sync_all_devices,
    unpair_device, DevicesOverview, SyncAllDevicesReport,
};
use crate::manifest::{
    builtin_agent_catalog, default_open_source_manifest, delete_agent, load_manifest,
    manifest_path, save_manifest, set_agent_enabled, set_skill_toggle, upsert_agent, AgentAdapter,
    AgentsManifest,
};
use crate::mcp::{
    build_knowledge_graph, count_vault_notes_fast, detect_ollama_status, index_vault_hybrid,
    index_vault_hybrid_if_changed, invalidate_ollama_cache, probe_mcp_health, pull_ollama_model,
    search_vault_fast, write_structured_memory_note, HybridIndexStats, KnowledgeGraph,
    McpHealthReport, McpSearchResponse, OllamaEmbeddingStatus,
};
use crate::sync_git::{
    export_bootstrap_secondary_script, generate_bootstrap_secondary_script, git_historian_status,
    query_syncthing_status, resolve_sync_conflict, run_git_snapshot, scan_sync_conflicts,
    set_auto_snapshot, GitHistorianStatus, SyncConflict, SyncthingStatus,
};
use crate::vault::{
    bootstrap_fresh_vault, compute_budget_metrics, create_claim, create_vault_skill,
    delete_vault_note, read_vault_file, release_claim, scan_claims, scan_journals,
    scan_memory_notes, scan_skills, scan_sources, write_vault_file, BudgetMetrics, JournalEntry,
    MemoryNote, SkillEntry, TaskClaim,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSnapshot {
    pub vault_initialized: bool,
    pub config: AppConfig,
    pub manifest: AgentsManifest,
    pub agents: Vec<AgentHealthCard>,
    pub unconnected_detected: Vec<AgentHealthCard>,
    pub builtin_presets: Vec<AgentAdapter>,
    pub ollama_status: OllamaEmbeddingStatus,
    pub knowledge_graph: KnowledgeGraph,
    pub budgets: BudgetMetrics,
    pub skills: Vec<SkillEntry>,
    pub journals: Vec<JournalEntry>,
    pub memory_notes: Vec<MemoryNote>,
    pub sources: Vec<MemoryNote>,
    pub claims: Vec<TaskClaim>,
    pub backups: Vec<BackupSummary>,
    pub conflicts: Vec<SyncConflict>,
    pub git: GitHistorianStatus,
    pub devices_count: usize,
}

fn err_str(e: impl std::fmt::Display) -> String {
    e.to_string()
}

async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(err_str)?
}

#[tauri::command]
pub async fn get_dashboard_snapshot() -> Result<DashboardSnapshot, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let vault_initialized = manifest_path(&vault).is_file();

        // Resilient load: never brick the UI if a user edits agents.manifest.yaml externally with a typo
        let manifest = if vault_initialized {
            load_manifest(&vault).unwrap_or_else(|_| default_open_source_manifest())
        } else {
            default_open_source_manifest()
        };

        let skills = if vault_initialized {
            scan_skills(&vault, &manifest).unwrap_or_default()
        } else {
            vec![]
        };
        let (journals, last_journals) = if vault_initialized {
            scan_journals(&vault).unwrap_or_default()
        } else {
            (vec![], Default::default())
        };
        let agents = evaluate_all_agents_with_context(
            &vault,
            Some(&repo),
            &manifest,
            &skills,
            &last_journals,
        );
        let unconnected_detected = agents
            .iter()
            .filter(|a| a.detected && !a.enabled)
            .cloned()
            .collect();
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        let ollama_status = detect_ollama_status(
            &index_dir,
            &manifest.mcp_server.ollama_url,
            &manifest.mcp_server.embedding_model,
        );

        let budgets = compute_budget_metrics(&vault, &manifest);
        let memory_notes = if vault_initialized {
            scan_memory_notes(&vault).unwrap_or_default()
        } else {
            vec![]
        };
        let sources = if vault_initialized {
            scan_sources(&vault).unwrap_or_default()
        } else {
            vec![]
        };
        let claims = if vault_initialized {
            scan_claims(&vault).unwrap_or_default()
        } else {
            vec![]
        };
        let knowledge_graph = if vault_initialized {
            build_knowledge_graph(&vault)
        } else {
            KnowledgeGraph {
                nodes: vec![],
                edges: vec![],
            }
        };
        let backups = list_backups().unwrap_or_default();
        let conflicts = if vault_initialized {
            scan_sync_conflicts(&vault).unwrap_or_default()
        } else {
            vec![]
        };
        let git = git_historian_status(&cfg);
        let devices_count = if vault_initialized {
            count_linked_devices_fast(&vault)
        } else {
            1
        };

        Ok(DashboardSnapshot {
            vault_initialized,
            config: cfg,
            manifest,
            agents,
            unconnected_detected,
            builtin_presets: builtin_agent_catalog(),
            ollama_status,
            knowledge_graph,
            budgets,
            skills,
            journals,
            memory_notes,
            sources,
            claims,
            backups,
            conflicts,
            git,
            devices_count,
        })
    })
    .await
}

#[tauri::command]
pub async fn bootstrap_fresh_vault_cmd() -> Result<SyncReport, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
        let report = auto_discover_and_sync_all(&vault, Some(&repo)).map_err(err_str)?;
        let _ = run_git_snapshot(&cfg, "memorydeck", Some("initial MemoryDeck vault setup"));
        Ok(report)
    })
    .await
}

#[tauri::command]
pub async fn sync_all_cmd(only_agent_id: Option<String>) -> Result<SyncReport, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        if !manifest_path(&vault).is_file() {
            bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
        }
        let manifest = load_manifest(&vault).map_err(err_str)?;
        sync_agents(&vault, Some(&repo), &manifest, only_agent_id.as_deref()).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn auto_discover_sync_all_cmd() -> Result<SyncReport, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        if !manifest_path(&vault).is_file() {
            bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
        }
        auto_discover_and_sync_all(&vault, Some(&repo)).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn connect_agent_one_click_cmd(agent_id: String) -> Result<SyncReport, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        connect_and_sync_agent(&vault, Some(&repo), &agent_id).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn check_mcp_health_cmd() -> Result<McpHealthReport, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let manifest = load_manifest(&vault).map_err(err_str)?;
        Ok(probe_mcp_health(&vault, Some(&repo), &manifest.mcp_server))
    })
    .await
}

#[tauri::command]
pub async fn search_mcp_cmd(query: String) -> Result<McpSearchResponse, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).map_err(err_str)?;
        search_vault_fast(&vault, &manifest.mcp_server, &query).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn reindex_hybrid_cmd() -> Result<HybridIndexStats, String> {
    run_blocking(|| {
        invalidate_ollama_cache();
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).map_err(err_str)?;
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        index_vault_hybrid(
            &vault,
            &index_dir,
            Some(&manifest.mcp_server.ollama_url),
            Some(&manifest.mcp_server.embedding_model),
        )
        .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn pull_ollama_model_cmd(model: String) -> Result<String, String> {
    run_blocking(move || {
        let msg = pull_ollama_model(&model).map_err(err_str)?;
        invalidate_ollama_cache();
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        if let Ok(mut manifest) = load_manifest(&vault) {
            manifest.mcp_server.embedding_model = model.clone();
            let _ = save_manifest(&vault, &manifest);
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let _ = index_vault_hybrid(
                &vault,
                &index_dir,
                Some(&manifest.mcp_server.ollama_url),
                Some(&model),
            );
        }
        Ok(msg)
    })
    .await
}

#[tauri::command]
pub async fn set_mcp_engine_cmd(engine: String) -> Result<AgentsManifest, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let mut manifest = load_manifest(&vault).map_err(err_str)?;
        manifest.mcp_server.engine = engine;
        save_manifest(&vault, &manifest).map_err(err_str)?;
        Ok(manifest)
    })
    .await
}

#[tauri::command]
pub async fn toggle_agent_cmd(agent_id: String, enabled: bool) -> Result<AgentsManifest, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        set_agent_enabled(&vault, &agent_id, enabled).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn upsert_agent_cmd(adapter: AgentAdapter) -> Result<AgentsManifest, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        upsert_agent(&vault, adapter).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn delete_agent_cmd(agent_id: String) -> Result<AgentsManifest, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        delete_agent(&vault, &agent_id).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn toggle_skill_cmd(
    skill_name: String,
    agent_id: Option<String>,
    enabled: bool,
) -> Result<SyncReport, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let manifest =
            set_skill_toggle(&vault, &skill_name, agent_id.as_deref(), enabled).map_err(err_str)?;
        sync_agents(&vault, Some(&repo), &manifest, agent_id.as_deref()).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn create_skill_cmd(
    slug: String,
    description: String,
    body: String,
) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let rel_path = create_vault_skill(&vault, &slug, &description, &body).map_err(err_str)?;
        if let Ok(manifest) = load_manifest(&vault) {
            let _ = sync_agents(&vault, Some(&repo), &manifest, None);
        }
        Ok(rel_path)
    })
    .await
}

#[tauri::command]
pub async fn restore_backup_cmd(backup_id: String) -> Result<Vec<String>, String> {
    run_blocking(move || restore_backup(&backup_id).map_err(err_str)).await
}

#[tauri::command]
pub async fn read_vault_file_cmd(rel_path: String) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        read_vault_file(&PathBuf::from(&cfg.vault_path), &rel_path).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn write_vault_file_cmd(rel_path: String, content: String) -> Result<BudgetMetrics, String> {
    run_blocking(move || {
        // Validate manifest YAML BEFORE touching disk so typos never brick the app!
        if rel_path == "registry/agents.manifest.yaml" {
            serde_yaml::from_str::<AgentsManifest>(&content)
                .map_err(|e| format!("Invalid YAML in agents.manifest.yaml (file not saved): {e}"))?;
        }
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        write_vault_file(&vault, &rel_path, &content).map_err(err_str)?;
        let manifest = load_manifest(&vault).map_err(err_str)?;
        if rel_path.starts_with("02_memory/") || rel_path.starts_with("06_sources/") {
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let _ = index_vault_hybrid_if_changed(
                &vault,
                &index_dir,
                Some(&manifest.mcp_server.ollama_url),
                Some(&manifest.mcp_server.embedding_model),
            );
        }
        Ok(compute_budget_metrics(&vault, &manifest))
    })
    .await
}

#[tauri::command]
pub async fn delete_vault_file_cmd(rel_path: String) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let backup_id = delete_vault_note(&vault, &rel_path).map_err(err_str)?;
        if let Ok(manifest) = load_manifest(&vault) {
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let _ = index_vault_hybrid_if_changed(
                &vault,
                &index_dir,
                Some(&manifest.mcp_server.ollama_url),
                Some(&manifest.mcp_server.embedding_model),
            );
        }
        Ok(backup_id)
    })
    .await
}

#[tauri::command]
pub async fn write_memory_note_cmd(
    note_type: String,
    slug: String,
    title: String,
    body: String,
    agent_id: String,
    tags: Vec<String>,
    supersedes_id: Option<String>,
) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let rel = write_structured_memory_note(
            &vault,
            &note_type,
            &slug,
            &title,
            &body,
            &agent_id,
            &tags,
            supersedes_id.as_deref(),
        )
        .map_err(err_str)?;
        if let Ok(manifest) = load_manifest(&vault) {
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let _ = index_vault_hybrid_if_changed(
                &vault,
                &index_dir,
                Some(&manifest.mcp_server.ollama_url),
                Some(&manifest.mcp_server.embedding_model),
            );
        }
        Ok(rel)
    })
    .await
}

#[tauri::command]
pub async fn create_claim_cmd(
    task_id: String,
    agent_id: String,
    branch: String,
    notes: String,
) -> Result<TaskClaim, String> {
    run_blocking(move || {
        let cfg = load_config();
        create_claim(
            &PathBuf::from(&cfg.vault_path),
            &task_id,
            &agent_id,
            &cfg.hostname,
            &branch,
            &notes,
        )
        .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn release_claim_cmd(task_id: String, delete_file: bool) -> Result<(), String> {
    run_blocking(move || {
        let cfg = load_config();
        release_claim(&PathBuf::from(&cfg.vault_path), &task_id, delete_file).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn get_syncthing_status_cmd() -> Result<SyncthingStatus, String> {
    run_blocking(|| {
        let cfg = load_config();
        Ok(query_syncthing_status(&cfg.syncthing_url))
    })
    .await
}

#[tauri::command]
pub async fn get_devices_overview_cmd() -> Result<DevicesOverview, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).unwrap_or_else(|_| default_open_source_manifest());
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        let notes_count = if manifest_path(&vault).is_file() {
            count_vault_notes_fast(&vault, &index_dir)
        } else {
            0
        };
        Ok(get_devices_overview(&cfg, &manifest, notes_count))
    })
    .await
}

#[tauri::command]
pub async fn sync_all_devices_cmd() -> Result<SyncAllDevicesReport, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        if !manifest_path(&vault).is_file() {
            bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
        }
        let manifest = load_manifest(&vault).map_err(err_str)?;
        sync_all_devices(&cfg, &manifest).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn enable_peer_sync_cmd() -> Result<String, String> {
    run_blocking(|| {
        let cfg = load_config();
        enable_peer_sync(&cfg).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn prepare_companion_mac_cmd() -> Result<String, String> {
    run_blocking(|| {
        let mut cfg = load_config();
        prepare_companion_mac(&mut cfg).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn pair_syncthing_device_cmd(
    peer_device_id: String,
    peer_name: String,
) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        pair_syncthing_device(&cfg, &peer_device_id, &peer_name).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn unpair_device_cmd(
    device_id: String,
    syncthing_device_id: Option<String>,
) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        unpair_device(&cfg, &device_id, syncthing_device_id.as_deref()).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn revoke_cloud_client_cmd(client_name: String) -> Result<String, String> {
    run_blocking(move || revoke_cloud_client(&client_name).map_err(err_str)).await
}

#[tauri::command]
pub async fn set_vault_git_remote_cmd(remote_url: String) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        set_vault_git_remote(&cfg, &remote_url).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn resolve_conflict_cmd(
    conflict_rel_path: String,
    original_rel_path: String,
    resolution: String,
    merged_content: Option<String>,
) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        resolve_sync_conflict(
            &PathBuf::from(&cfg.vault_path),
            &conflict_rel_path,
            &original_rel_path,
            &resolution,
            merged_content.as_deref(),
        )
        .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn git_snapshot_cmd(agent_tag: String, summary: Option<String>) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        run_git_snapshot(&cfg, &agent_tag, summary.as_deref()).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn toggle_auto_snapshot_cmd(
    enabled: bool,
    interval_minutes: u32,
) -> Result<GitHistorianStatus, String> {
    run_blocking(move || {
        let mut cfg = load_config();
        set_auto_snapshot(&mut cfg, enabled, interval_minutes).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn get_bootstrap_script_cmd() -> Result<String, String> {
    run_blocking(|| {
        let cfg = load_config();
        let manifest = load_manifest(&PathBuf::from(&cfg.vault_path)).map_err(err_str)?;
        Ok(generate_bootstrap_secondary_script(&cfg, &manifest))
    })
    .await
}

#[tauri::command]
pub async fn export_bootstrap_script_cmd() -> Result<String, String> {
    run_blocking(|| {
        let cfg = load_config();
        let manifest = load_manifest(&PathBuf::from(&cfg.vault_path)).map_err(err_str)?;
        let path = export_bootstrap_secondary_script(&cfg, &manifest).map_err(err_str)?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
}

#[tauri::command]
pub async fn update_app_config_cmd(mut config: AppConfig) -> Result<AppConfig, String> {
    run_blocking(move || {
        // Switching to Companion Mac must cleanly unload any active Git Historian LaunchAgent
        if config.machine_role == MachineRole::SecondaryNode && config.auto_snapshot_enabled {
            let mins = config.auto_snapshot_interval_minutes;
            let _ = set_auto_snapshot(&mut config, false, mins);
        }
        save_config(&config).map_err(err_str)?;
        Ok(config)
    })
    .await
}

#[tauri::command]
pub fn open_main_dashboard_cmd(app: AppHandle) -> Result<(), String> {
    if let Some(pop) = app.get_webview_window("tray-popover") {
        let _ = pop.hide();
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub fn hide_tray_popover_cmd(app: AppHandle) -> Result<(), String> {
    if let Some(pop) = app.get_webview_window("tray-popover") {
        let _ = pop.hide();
    }
    Ok(())
}

#[tauri::command]
pub fn quit_app_cmd(app: AppHandle) {
    app.exit(0);
}
