use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use crate::adapter::{evaluate_all_agents, sync_agents, AgentHealthCard, SyncReport};
use crate::backup::{list_backups, restore_backup, BackupSummary};
use crate::config::{load_config, save_config, AppConfig};
use crate::manifest::{
    delete_agent, load_manifest, save_manifest, set_agent_enabled, set_skill_toggle, upsert_agent,
    AgentAdapter, AgentsManifest,
};
use crate::mcp::{live_mcp_search, probe_mcp_health, McpHealthReport, McpSearchResponse};
use crate::sync_git::{
    export_bootstrap_secondary_script, generate_bootstrap_secondary_script, git_historian_status,
    query_syncthing_status, resolve_sync_conflict, run_git_snapshot, scan_sync_conflicts,
    set_auto_snapshot, GitHistorianStatus, SyncConflict, SyncthingStatus,
};
use crate::vault::{
    compute_budget_metrics, create_claim, read_vault_file, release_claim, scan_claims,
    scan_journals, scan_memory_notes, scan_skills, write_vault_file, BudgetMetrics, JournalEntry,
    MemoryNote, SkillEntry, TaskClaim,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSnapshot {
    pub config: AppConfig,
    pub manifest: AgentsManifest,
    pub agents: Vec<AgentHealthCard>,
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
    let manifest = load_manifest(&vault).map_err(err_str)?;
    let agents = evaluate_all_agents(&vault, Some(&repo), &manifest);
    let budgets = compute_budget_metrics(&vault, &manifest);
    let skills = scan_skills(&vault, &manifest).map_err(err_str)?;
    let (journals, _) = scan_journals(&vault).map_err(err_str)?;
    let memory_notes = scan_memory_notes(&vault).map_err(err_str)?;
    let claims = scan_claims(&vault).map_err(err_str)?;
    let backups = list_backups().map_err(err_str)?;
    let conflicts = scan_sync_conflicts(&vault).map_err(err_str)?;
    let git = git_historian_status(&cfg);

    Ok(DashboardSnapshot {
        config: cfg,
        manifest,
        agents,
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
pub fn sync_all_cmd(only_agent_id: Option<String>) -> Result<SyncReport, String> {
    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    let manifest = load_manifest(&vault).map_err(err_str)?;
    sync_agents(&vault, Some(&repo), &manifest, only_agent_id.as_deref()).map_err(err_str)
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
