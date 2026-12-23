use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use crate::adapter::{
    auto_discover_and_sync_all, connect_and_sync_agent, evaluate_all_agents, sync_agents,
    AgentHealthCard, SyncReport,
};
use crate::backup::{list_backups, restore_backup, BackupSummary};
use crate::config::{expand_path, load_config, save_config, AppConfig};
use crate::manifest::{
    builtin_agent_catalog, default_open_source_manifest, delete_agent, load_manifest,
    manifest_path, save_manifest, set_agent_enabled, set_skill_toggle, upsert_agent, AgentAdapter,
    AgentsManifest,
};
use crate::mcp::{
    build_knowledge_graph, detect_ollama_status, index_vault_hybrid, live_mcp_search,
    probe_mcp_health, pull_ollama_model, write_structured_memory_note, HybridIndexStats,
    KnowledgeGraph, McpHealthReport, McpSearchResponse, OllamaEmbeddingStatus,
};
use crate::sync_git::{
    export_bootstrap_secondary_script, generate_bootstrap_secondary_script, git_historian_status,
    query_syncthing_status, resolve_sync_conflict, run_git_snapshot, scan_sync_conflicts,
    set_auto_snapshot, GitHistorianStatus, SyncConflict, SyncthingStatus,
};
use crate::vault::{
    bootstrap_fresh_vault, compute_budget_metrics, create_claim, read_vault_file, release_claim,
    scan_claims, scan_journals, scan_memory_notes, scan_skills, write_vault_file, BudgetMetrics,
    JournalEntry, MemoryNote, SkillEntry, TaskClaim,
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
    pub claims: Vec<TaskClaim>,
    pub backups: Vec<BackupSummary>,
    pub conflicts: Vec<SyncConflict>,
    pub git: GitHistorianStatus,
}

fn err_str(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
pub fn get_dashboard_snapshot() -> Result<DashboardSnapshot, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    let vault_initialized = manifest_path(&vault).is_file();

    let manifest = if vault_initialized {
        load_manifest(&vault).map_err(err_str)?
    } else {
        default_open_source_manifest()
    };

    let agents = evaluate_all_agents(&vault, Some(&repo), &manifest);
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
    let skills = if vault_initialized {
        scan_skills(&vault, &manifest).unwrap_or_default()
    } else {
        vec![]
    };
    let (journals, _) = if vault_initialized {
        scan_journals(&vault).unwrap_or_default()
    } else {
        (vec![], Default::default())
    };
    let memory_notes = if vault_initialized {
        scan_memory_notes(&vault).unwrap_or_default()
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
        claims,
        backups,
        conflicts,
        git,
    })
}

#[tauri::command]
pub fn bootstrap_fresh_vault_cmd() -> Result<SyncReport, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
    let report = auto_discover_and_sync_all(&vault, Some(&repo)).map_err(err_str)?;
    let _ = run_git_snapshot(&cfg, "memorydeck", Some("initial MemoryDeck vault setup"));
    Ok(report)
}

#[tauri::command]
pub fn sync_all_cmd(only_agent_id: Option<String>) -> Result<SyncReport, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    if !manifest_path(&vault).is_file() {
        bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
    }
    let manifest = load_manifest(&vault).map_err(err_str)?;
    sync_agents(&vault, Some(&repo), &manifest, only_agent_id.as_deref()).map_err(err_str)
}

#[tauri::command]
pub fn auto_discover_sync_all_cmd() -> Result<SyncReport, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    if !manifest_path(&vault).is_file() {
        bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
    }
    auto_discover_and_sync_all(&vault, Some(&repo)).map_err(err_str)
}

#[tauri::command]
pub fn connect_agent_one_click_cmd(agent_id: String) -> Result<SyncReport, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    connect_and_sync_agent(&vault, Some(&repo), &agent_id).map_err(err_str)
}

#[tauri::command]
pub fn check_mcp_health_cmd() -> Result<McpHealthReport, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    let manifest = load_manifest(&vault).map_err(err_str)?;
    Ok(probe_mcp_health(&vault, Some(&repo), &manifest.mcp_server))
}

#[tauri::command]
pub fn search_mcp_cmd(query: String) -> Result<McpSearchResponse, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    let manifest = load_manifest(&vault).map_err(err_str)?;
    live_mcp_search(&vault, Some(&repo), &manifest.mcp_server, &query).map_err(err_str)
}

#[tauri::command]
pub fn reindex_hybrid_cmd() -> Result<HybridIndexStats, String> {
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
}

#[tauri::command]
pub fn pull_ollama_model_cmd(model: String) -> Result<String, String> {
    let msg = pull_ollama_model(&model).map_err(err_str)?;
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    if let Ok(mut manifest) = load_manifest(&vault) {
        manifest.mcp_server.embedding_model = model.clone();
        let _ = save_manifest(&vault, &manifest);
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        let _ = index_vault_hybrid(&vault, &index_dir, Some(&manifest.mcp_server.ollama_url), Some(&model));
    }
    Ok(msg)
}

#[tauri::command]
pub fn set_mcp_engine_cmd(engine: String) -> Result<AgentsManifest, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let mut manifest = load_manifest(&vault).map_err(err_str)?;
    manifest.mcp_server.engine = engine;
    save_manifest(&vault, &manifest).map_err(err_str)?;
    Ok(manifest)
}

#[tauri::command]
pub fn toggle_agent_cmd(agent_id: String, enabled: bool) -> Result<AgentsManifest, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    set_agent_enabled(&vault, &agent_id, enabled).map_err(err_str)
}

#[tauri::command]
pub fn upsert_agent_cmd(adapter: AgentAdapter) -> Result<AgentsManifest, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    upsert_agent(&vault, adapter).map_err(err_str)
}

#[tauri::command]
pub fn delete_agent_cmd(agent_id: String) -> Result<AgentsManifest, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    delete_agent(&vault, &agent_id).map_err(err_str)
}

#[tauri::command]
pub fn toggle_skill_cmd(
    skill_name: String,
    agent_id: Option<String>,
    enabled: bool,
) -> Result<SyncReport, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    let manifest =
        set_skill_toggle(&vault, &skill_name, agent_id.as_deref(), enabled).map_err(err_str)?;
    sync_agents(&vault, Some(&repo), &manifest, agent_id.as_deref()).map_err(err_str)
}

#[tauri::command]
pub fn restore_backup_cmd(backup_id: String) -> Result<Vec<String>, String> {
    restore_backup(&backup_id).map_err(err_str)
}

#[tauri::command]
pub fn read_vault_file_cmd(rel_path: String) -> Result<String, String> {
    let cfg = load_config();
    read_vault_file(&PathBuf::from(&cfg.vault_path), &rel_path).map_err(err_str)
}

#[tauri::command]
pub fn write_vault_file_cmd(rel_path: String, content: String) -> Result<BudgetMetrics, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    write_vault_file(&vault, &rel_path, &content).map_err(err_str)?;
    let manifest = load_manifest(&vault).map_err(err_str)?;
    Ok(compute_budget_metrics(&vault, &manifest))
}

#[tauri::command]
pub fn write_memory_note_cmd(
    note_type: String,
    slug: String,
    title: String,
    body: String,
    agent_id: String,
    tags: Vec<String>,
    supersedes_id: Option<String>,
) -> Result<String, String> {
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
        let _ = index_vault_hybrid(
            &vault,
            &index_dir,
            Some(&manifest.mcp_server.ollama_url),
            Some(&manifest.mcp_server.embedding_model),
        );
    }
    Ok(rel)
}

#[tauri::command]
pub fn create_claim_cmd(
    task_id: String,
    agent_id: String,
    branch: String,
    notes: String,
) -> Result<TaskClaim, String> {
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
}

#[tauri::command]
pub fn release_claim_cmd(task_id: String, delete_file: bool) -> Result<(), String> {
    let cfg = load_config();
    release_claim(&PathBuf::from(&cfg.vault_path), &task_id, delete_file).map_err(err_str)
}

#[tauri::command]
pub fn get_syncthing_status_cmd() -> Result<SyncthingStatus, String> {
    let cfg = load_config();
    Ok(query_syncthing_status(&cfg.syncthing_url))
}

#[tauri::command]
pub fn resolve_conflict_cmd(
    conflict_rel_path: String,
    original_rel_path: String,
    resolution: String,
    merged_content: Option<String>,
) -> Result<String, String> {
    let cfg = load_config();
    resolve_sync_conflict(
        &PathBuf::from(&cfg.vault_path),
        &conflict_rel_path,
        &original_rel_path,
        &resolution,
        merged_content.as_deref(),
    )
    .map_err(err_str)
}

#[tauri::command]
pub fn git_snapshot_cmd(agent_tag: String, summary: Option<String>) -> Result<String, String> {
    let cfg = load_config();
    run_git_snapshot(&cfg, &agent_tag, summary.as_deref()).map_err(err_str)
}

#[tauri::command]
pub fn toggle_auto_snapshot_cmd(
    enabled: bool,
    interval_minutes: u32,
) -> Result<GitHistorianStatus, String> {
    let mut cfg = load_config();
    set_auto_snapshot(&mut cfg, enabled, interval_minutes).map_err(err_str)
}

#[tauri::command]
pub fn get_bootstrap_script_cmd() -> Result<String, String> {
    let cfg = load_config();
    let manifest = load_manifest(&PathBuf::from(&cfg.vault_path)).map_err(err_str)?;
    Ok(generate_bootstrap_secondary_script(&cfg, &manifest))
}

#[tauri::command]
pub fn export_bootstrap_script_cmd() -> Result<String, String> {
    let cfg = load_config();
    let manifest = load_manifest(&PathBuf::from(&cfg.vault_path)).map_err(err_str)?;
    let path = export_bootstrap_secondary_script(&cfg, &manifest).map_err(err_str)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn update_app_config_cmd(config: AppConfig) -> Result<AppConfig, String> {
    save_config(&config).map_err(err_str)?;
    Ok(config)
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
