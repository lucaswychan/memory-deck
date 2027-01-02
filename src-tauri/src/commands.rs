use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

use crate::adapter::{
    auto_discover_and_sync_all, connect_and_sync_agent, evaluate_all_agents_with_context,
    sync_agents, AgentHealthCard, SyncReport,
};
use crate::backup::{list_backups, restore_backup, BackupSummary};
use crate::chat_apps::{
    build_chat_app_cards, import_chat_memories, mark_chat_app_synced, save_chat_app_tone_override,
    ChatAppCard, ImportChatMemoriesReport,
};
use crate::config::{expand_path, load_config, save_config, update_config, AppConfig, MachineRole};
use crate::devices::{
    count_linked_devices_fast, enable_peer_sync, get_devices_overview, pair_syncthing_device,
    prepare_companion_mac, revoke_cloud_client, set_vault_git_remote, sync_all_devices,
    unpair_device, DevicesOverview, SyncAllDevicesReport,
};
use crate::dream::{
    apply_dream_hunks, apply_staged_proposal, build_dream_brief, cancel_active_dream_run,
    count_pending_proposals, dismiss_proposal_under, draft_dream_proposal_with_agent,
    draft_dream_proposal_with_ollama, dream_state_root, list_dream_agent_models,
    normalize_dream_agent_and_model, set_auto_dream, validate_dream_model_id,
    DreamAgentModelsResult, DreamApplyResult, DreamBrief, DreamHunk, DreamProposal,
};
use crate::manifest::{
    builtin_agent_catalog, default_open_source_manifest, delete_agent, load_manifest,
    manifest_path, save_manifest, set_agent_enabled, set_skill_toggle, upsert_agent, AgentAdapter,
    AgentsManifest,
};
use crate::mcp::{
    build_knowledge_graph_with_health, count_vault_notes_fast, detect_ollama_status,
    evaluate_extended_health, get_recent_mcp_events, index_vault_hybrid,
    index_vault_hybrid_if_changed, invalidate_ollama_cache, mark_index_dirty, probe_mcp_health,
    pull_ollama_model, search_vault_fast, write_structured_memory_note_with_meta,
    HybridIndexStats, KnowledgeGraph, McpHealthReport, McpSearchResponse, McpTelemetrySummary,
    OllamaEmbeddingStatus, VaultHealthReport,
};
use crate::sync_git::{
    export_bootstrap_secondary_script, generate_bootstrap_secondary_script, git_historian_status,
    query_syncthing_status, resolve_sync_conflict, run_git_snapshot, scan_sync_conflicts,
    set_auto_snapshot, GitHistorianStatus, SyncConflict, SyncthingStatus,
};
use crate::vault::{
    bootstrap_fresh_vault, compute_budget_metrics, create_claim, create_vault_skill,
    delete_vault_note, delete_vault_skill, read_vault_file, release_claim, scan_claims,
    scan_journals, scan_memory_notes, scan_skills, scan_sources, write_vault_file, BudgetMetrics,
    JournalEntry, MemoryNote, SkillEntry, TaskClaim,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSnapshot {
    pub app_version: String,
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
    pub vault_health: VaultHealthReport,
    pub mcp_telemetry: McpTelemetrySummary,
    pub chat_apps: Vec<ChatAppCard>,
    #[serde(default)]
    pub pending_dream_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraySnapshot {
    pub vault_initialized: bool,
    pub agents: Vec<AgentHealthCard>,
    pub unconnected_detected: Vec<AgentHealthCard>,
    pub total_per_turn_tokens_est: usize,
    pub notes_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UrlMetadata {
    pub url: String,
    pub title: String,
    pub description: String,
    pub suggested_slug: String,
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

        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));

        // Concurrent fan-out across independent subsystems so snapshots stay snappy at scale
        let (
            (knowledge_graph, broken_links, orphan_notes, mut memory_notes, mut sources, claims, conflicts),
            git,
            (backups, ollama_status, mcp_telemetry),
            (skills, journals, agents, budgets, devices_count),
        ) = std::thread::scope(|s| {
            let vault_ref = &vault;
            let repo_ref = &repo;
            let cfg_ref = &cfg;
            let manifest_ref = &manifest;
            let index_ref = &index_dir;

            let t_notes = s.spawn(move || {
                if !vault_initialized {
                    return (
                        KnowledgeGraph { nodes: vec![], edges: vec![] },
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                    );
                }
                let (kg, broken, orphans) = build_knowledge_graph_with_health(vault_ref);
                let mem = scan_memory_notes(vault_ref).unwrap_or_default();
                let src = scan_sources(vault_ref).unwrap_or_default();
                let clm = scan_claims(vault_ref).unwrap_or_default();
                let conf = scan_sync_conflicts(vault_ref).unwrap_or_default();
                (kg, broken, orphans, mem, src, clm, conf)
            });

            let t_git = s.spawn(move || git_historian_status(cfg_ref));

            let t_aux = s.spawn(move || {
                let bkp = list_backups().unwrap_or_default();
                let ol = detect_ollama_status(
                    index_ref,
                    &manifest_ref.mcp_server.ollama_url,
                    &manifest_ref.mcp_server.embedding_model,
                );
                let tel = get_recent_mcp_events(index_ref, 12);
                (bkp, ol, tel)
            });

            let skills = if vault_initialized {
                scan_skills(vault_ref, manifest_ref).unwrap_or_default()
            } else {
                vec![]
            };
            let (journals, last_journals) = if vault_initialized {
                scan_journals(vault_ref).unwrap_or_default()
            } else {
                (vec![], Default::default())
            };
            let agents = evaluate_all_agents_with_context(
                vault_ref,
                Some(repo_ref),
                manifest_ref,
                &skills,
                &last_journals,
            );
            let budgets = compute_budget_metrics(vault_ref, manifest_ref);
            let devices_count = if vault_initialized {
                count_linked_devices_fast(vault_ref)
            } else {
                1
            };

            (
                t_notes.join().unwrap_or_else(|_| {
                    (
                        KnowledgeGraph { nodes: vec![], edges: vec![] },
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                        vec![],
                    )
                }),
                t_git.join().unwrap_or_else(|_| git_historian_status(cfg_ref)),
                t_aux.join().unwrap_or_else(|_| {
                    (
                        vec![],
                        detect_ollama_status(
                            index_ref,
                            &manifest_ref.mcp_server.ollama_url,
                            &manifest_ref.mcp_server.embedding_model,
                        ),
                        McpTelemetrySummary::default(),
                    )
                }),
                (skills, journals, agents, budgets, devices_count),
            )
        });

        let unconnected_detected = agents
            .iter()
            .filter(|a| a.detected && !a.enabled)
            .cloned()
            .collect();

        let invalid_skills: Vec<String> = skills
            .iter()
            .filter(|sk| !sk.validation.valid)
            .map(|sk| sk.rel_path.clone())
            .collect();
        let now_ms = chrono::Utc::now().timestamp_millis();
        let stale_claims: Vec<String> = claims
            .iter()
            .filter(|c| {
                c.status == "in_progress"
                    && chrono::DateTime::parse_from_rfc3339(&c.started_at)
                        .map(|dt| now_ms - dt.timestamp_millis() > 4 * 3600 * 1000)
                        .unwrap_or(false)
            })
            .map(|c| c.task_id.clone())
            .collect();
        let (bloated_notes, high_drift_notes, cold_memory_pointers, creation_spike_warning, access_stats) =
            if vault_initialized {
                evaluate_extended_health(
                    &vault,
                    &index_dir,
                    &knowledge_graph,
                    &memory_notes,
                    &sources,
                    &budgets,
                )
            } else {
                (vec![], vec![], vec![], None, Default::default())
            };

        for note in &mut memory_notes {
            if let Some(st) = access_stats.get(&note.rel_path) {
                note.read_count = st.read_count;
                note.last_read_at = st.last_read_at;
            }
        }
        for src in &mut sources {
            if let Some(st) = access_stats.get(&src.rel_path) {
                src.read_count = st.read_count;
                src.last_read_at = st.last_read_at;
            }
        }

        let total_issues = broken_links.len()
            + orphan_notes.len()
            + invalid_skills.len()
            + stale_claims.len()
            + bloated_notes.len()
            + high_drift_notes.len();
        let vault_health = VaultHealthReport {
            broken_links,
            orphan_notes,
            invalid_skills,
            stale_claims,
            bloated_notes,
            high_drift_notes,
            cold_memory_pointers,
            creation_spike_warning,
            total_issues,
        };

        let chat_apps = build_chat_app_cards(&vault, &cfg, &agents);
        let pending_dream_count = count_pending_proposals();

        Ok(DashboardSnapshot {
            app_version: crate::updater::CURRENT_APP_VERSION.to_string(),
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
            vault_health,
            mcp_telemetry,
            chat_apps,
            pending_dream_count,
        })
    })
    .await
}

/// Ultra-fast (<5ms) snapshot dedicated to the macOS Menu Bar Tray Popover.
/// Skips git subprocesses, backup directory scans, and full knowledge graph walks.
#[tauri::command]
pub async fn get_tray_snapshot_cmd() -> Result<TraySnapshot, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let vault_initialized = manifest_path(&vault).is_file();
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
        let agents = evaluate_all_agents_with_context(
            &vault,
            Some(&repo),
            &manifest,
            &skills,
            &Default::default(),
        );
        let unconnected_detected = agents
            .iter()
            .filter(|a| a.detected && !a.enabled)
            .cloned()
            .collect();
        let budgets = compute_budget_metrics(&vault, &manifest);
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        let notes_count = if vault_initialized {
            count_vault_notes_fast(&vault, &index_dir)
        } else {
            0
        };
        Ok(TraySnapshot {
            vault_initialized,
            agents,
            unconnected_detected,
            total_per_turn_tokens_est: budgets.total_per_turn_tokens_est,
            notes_count,
        })
    })
    .await
}

#[tauri::command]
pub async fn bootstrap_fresh_vault_cmd(
    selected_agent_ids: Option<Vec<String>>,
) -> Result<SyncReport, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo_opt = if cfg.repo_path.trim().is_empty() {
            None
        } else {
            Some(PathBuf::from(&cfg.repo_path))
        };
        bootstrap_fresh_vault(&vault, &cfg.hostname).map_err(err_str)?;
        let report = match selected_agent_ids {
            Some(ids) => {
                let mut manifest = load_manifest(&vault).map_err(err_str)?;
                let chosen: std::collections::HashSet<&str> =
                    ids.iter().map(|s| s.as_str()).collect();
                for a in &mut manifest.agents {
                    a.enabled = chosen.contains(a.id.as_str());
                }
                save_manifest(&vault, &manifest).map_err(err_str)?;
                sync_agents(&vault, repo_opt.as_deref(), &manifest, None).map_err(err_str)?
            }
            None => auto_discover_and_sync_all(&vault, repo_opt.as_deref()).map_err(err_str)?,
        };
        let _ = run_git_snapshot(&cfg, "memorydeck", Some("initial MemoryDeck setup"));
        Ok(report)
    })
    .await
}

#[tauri::command]
pub async fn save_keybindings_cmd(
    keybindings: std::collections::BTreeMap<String, String>,
) -> Result<AppConfig, String> {
    run_blocking(move || {
        let mut cfg = load_config();
        let cleaned = keybindings
            .into_iter()
            .filter_map(|(k, v)| {
                let key = k.trim().to_string();
                if key.is_empty() || key.len() > 64 {
                    return None;
                }
                let val = v.trim().to_string();
                if val.len() > 64 {
                    return None;
                }
                Some((key, val))
            })
            .collect();
        cfg.keybindings = cleaned;
        save_config(&cfg).map_err(err_str)?;
        Ok(cfg)
    })
    .await
}

#[tauri::command]
pub async fn save_chat_app_tone_cmd(app_id: String, tone_override: String) -> Result<(), String> {
    run_blocking(move || {
        let mut cfg = load_config();
        save_chat_app_tone_override(&mut cfg, &app_id, &tone_override).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn mark_chat_app_synced_cmd(
    app_id: String,
    compiled_hash: String,
) -> Result<(), String> {
    run_blocking(move || {
        let mut cfg = load_config();
        mark_chat_app_synced(&mut cfg, &app_id, &compiled_hash).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn import_chat_memories_cmd(
    app_id: String,
    raw_text: String,
) -> Result<ImportChatMemoriesReport, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let rep = import_chat_memories(&vault, &app_id, &raw_text).map_err(err_str)?;
        if rep.imported_count > 0 {
            if let Ok(manifest) = load_manifest(&vault) {
                let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
                let _ = index_vault_hybrid_if_changed(
                    &vault,
                    &index_dir,
                    Some(&manifest.mcp_server.ollama_url),
                    Some(&manifest.mcp_server.embedding_model),
                );
            }
        }
        Ok(rep)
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
        let clean = engine.trim();
        if !matches!(clean, "memorydeck-fts5" | "basic-memory" | "remote-http") {
            return Err(format!("Unsupported MCP engine '{clean}'"));
        }
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let mut manifest = load_manifest(&vault).map_err(err_str)?;
        manifest.mcp_server.engine = clean.to_string();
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
pub async fn delete_skill_cmd(skill_dir_name: String) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let clean_name = skill_dir_name.trim().to_string();
        let backup_id = delete_vault_skill(&vault, &clean_name).map_err(err_str)?;
        mark_index_dirty();
        if let Ok(mut manifest) = load_manifest(&vault) {
            let mut changed = false;
            let before_global = manifest.global_disabled_skills.len();
            manifest.global_disabled_skills.retain(|s| s != &clean_name);
            if manifest.global_disabled_skills.len() != before_global {
                changed = true;
            }
            for agent in &mut manifest.agents {
                let before = agent.skills_mapping.disabled_skills.len();
                agent
                    .skills_mapping
                    .disabled_skills
                    .retain(|s| s != &clean_name);
                if agent.skills_mapping.disabled_skills.len() != before {
                    changed = true;
                }
            }
            if changed {
                let _ = save_manifest(&vault, &manifest);
            }
            // Prune dangling per-skill symlinks across ALL agents (including paused ones)
            let skills_root = vault.join("03_skills");
            for agent in &manifest.agents {
                if agent.skills_mapping.mode != "per_skill_symlink" {
                    continue;
                }
                for raw_dir in &agent.skills_mapping.targets {
                    let link_path = expand_path(raw_dir, Some(&vault)).join(&clean_name);
                    if let Ok(meta) = std::fs::symlink_metadata(&link_path) {
                        if meta.file_type().is_symlink() {
                            if let Ok(target) = std::fs::read_link(&link_path) {
                                if target.starts_with(&skills_root) {
                                    let _ = std::fs::remove_file(&link_path);
                                }
                            }
                        }
                    }
                }
            }
            let _ = sync_agents(&vault, Some(&repo), &manifest, None);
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
pub async fn restore_backup_cmd(backup_id: String) -> Result<Vec<String>, String> {
    run_blocking(move || {
        let restored = restore_backup(&backup_id).map_err(err_str)?;
        mark_index_dirty();
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        if let Ok(manifest) = load_manifest(&vault) {
            let restored_skill = restored.iter().any(|p| p.contains("/03_skills/"));
            if restored_skill {
                let _ = sync_agents(&vault, Some(&repo), &manifest, None);
            }
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let _ = index_vault_hybrid_if_changed(
                &vault,
                &index_dir,
                Some(&manifest.mcp_server.ollama_url),
                Some(&manifest.mcp_server.embedding_model),
            );
        }
        Ok(restored)
    })
    .await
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
        mark_index_dirty();
        let manifest = load_manifest(&vault).map_err(err_str)?;
        crate::adapter::sync_compiled_rules_for_source(&vault, &manifest, &rel_path);
        if rel_path.ends_with(".md") {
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
        mark_index_dirty();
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
    confidence: Option<String>,
    evidence: Option<String>,
) -> Result<String, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let rel = write_structured_memory_note_with_meta(
            &vault,
            &note_type,
            &slug,
            &title,
            &body,
            &agent_id,
            &tags,
            supersedes_id.as_deref(),
            confidence.as_deref(),
            evidence.as_deref(),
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
pub async fn update_app_config_cmd(config: AppConfig) -> Result<AppConfig, String> {
    run_blocking(move || {
        // Merge only general settings onto a fresh disk config so concurrent theme/glass/dream edits are never clobbered
        let mut disk_cfg = load_config();
        let clean_vault = config.vault_path.trim();
        if !clean_vault.is_empty() {
            disk_cfg.vault_path = clean_vault.to_string();
        }
        disk_cfg.repo_path = config.repo_path.trim().to_string();
        let clean_st = config.syncthing_url.trim();
        if !clean_st.is_empty() {
            disk_cfg.syncthing_url = clean_st.to_string();
        }
        disk_cfg.machine_role = config.machine_role;

        // Switching to Companion Mac must cleanly unload both Git Historian and Dream LaunchAgents
        if disk_cfg.machine_role == MachineRole::SecondaryNode {
            if disk_cfg.auto_snapshot_enabled {
                let mins = disk_cfg.auto_snapshot_interval_minutes;
                let _ = set_auto_snapshot(&mut disk_cfg, false, mins);
            }
            if disk_cfg.auto_dream_enabled {
                let _ = set_auto_dream(&mut disk_cfg, false, None, None);
            }
        }
        save_config(&disk_cfg).map_err(err_str)?;
        Ok(disk_cfg)
    })
    .await
}

#[tauri::command]
pub async fn toggle_pin_note_cmd(rel_path: String) -> Result<Vec<String>, String> {
    run_blocking(move || {
        let clean = rel_path.trim().trim_start_matches("./").to_string();
        if clean.is_empty() || clean.contains("..") {
            return Err("Invalid note path".to_string());
        }
        let mut cfg = load_config();
        if let Some(pos) = cfg.pinned_paths.iter().position(|p| p == &clean) {
            cfg.pinned_paths.remove(pos);
        } else {
            cfg.pinned_paths.insert(0, clean);
            cfg.pinned_paths.truncate(24);
        }
        save_config(&cfg).map_err(err_str)?;
        Ok(cfg.pinned_paths)
    })
    .await
}

#[tauri::command]
pub fn open_vault_path_in_dashboard_cmd(app: AppHandle, rel_path: String) -> Result<(), String> {
    if let Some(pop) = app.get_webview_window("tray-popover") {
        let _ = pop.hide();
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    let _ = app.emit("open-vault-path", rel_path);
    Ok(())
}

#[tauri::command]
pub fn open_external_url_cmd(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("mailto:"))
    {
        return Err("Only http(s) and mailto URLs are allowed".to_string());
    }
    if trimmed.contains('\0') || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("Invalid URL".to_string());
    }
    std::process::Command::new("/usr/bin/open")
        .arg(trimmed)
        .spawn()
        .map_err(err_str)?;
    Ok(())
}

fn is_globally_routable_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let octs = v4.octets();
            let is_cgnat = octs[0] == 100 && (octs[1] & 0b1100_0000) == 64; // 100.64.0.0/10
            let is_bench = octs[0] == 198 && (octs[1] == 18 || octs[1] == 19);
            !(v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || is_cgnat
                || is_bench)
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_globally_routable_ip(std::net::IpAddr::V4(mapped));
            }
            let seg0 = v6.segments()[0];
            let is_unique_local = (seg0 & 0xfe00) == 0xfc00;
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || is_unique_local
                || is_link_local)
        }
    }
}

fn is_disallowed_fetch_host(host: &str) -> bool {
    let h = host.trim().trim_matches(['[', ']']).to_lowercase();
    if h.is_empty()
        || h == "localhost"
        || h.ends_with(".local")
        || h.ends_with(".internal")
        || h.ends_with(".localhost")
    {
        return true;
    }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return !is_globally_routable_ip(ip);
    }
    false
}

fn decode_basic_html_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[tauri::command]
pub async fn fetch_url_metadata_cmd(url: String) -> Result<UrlMetadata, String> {
    run_blocking(move || {
        use std::net::ToSocketAddrs;
        let trimmed = url.trim().to_string();
        if trimmed.chars().any(|c| c.is_control()) {
            return Err("Invalid URL".to_string());
        }
        let parsed = url::Url::parse(&trimmed).map_err(|_| "Enter a valid https:// or http:// URL".to_string())?;
        if !matches!(parsed.scheme(), "https" | "http") {
            return Err("Enter an https:// or http:// URL".to_string());
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err("URLs with embedded credentials are not supported".to_string());
        }
        let host = parsed.host_str().unwrap_or("").trim().to_string();
        if is_disallowed_fetch_host(&host) {
            return Err("Refusing to fetch private or localhost addresses".to_string());
        }
        let port = parsed.port_or_known_default().unwrap_or(443);
        let addrs: Vec<std::net::SocketAddr> = (host.as_str(), port)
            .to_socket_addrs()
            .map_err(|_| "Could not resolve host".to_string())?
            .collect();
        if addrs.is_empty() || !addrs.iter().all(|a| is_globally_routable_ip(a.ip())) {
            return Err("Refusing to fetch private or non-public IP addresses".to_string());
        }
        let pinned_ip = addrs[0].ip();
        let resolve_arg = match pinned_ip {
            std::net::IpAddr::V4(v4) => format!("{host}:{port}:{v4}"),
            std::net::IpAddr::V6(v6) => format!("{host}:{port}:[{v6}]"),
        };

        let out = std::process::Command::new("/usr/bin/curl")
            .args([
                "-fsS",
                "--max-time",
                "6",
                "--max-filesize",
                "300000",
                "--max-redirs",
                "0",
                "--proto",
                "=http,https",
                "--resolve",
                &resolve_arg,
                "-A",
                "MemoryDeck/1.0 (+https://github.com/lucaswychan/memory-deck)",
                "--",
                parsed.as_str(),
            ])
            .output()
            .map_err(|e| format!("Could not run curl: {e}"))?;

        if !out.status.success() {
            return Err("Could not fetch page metadata (site blocked or unreachable)".to_string());
        }
        let html = String::from_utf8_lossy(&out.stdout);

        let og_title_re = regex::Regex::new(
            r#"(?is)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']"#,
        )
        .unwrap();
        let title_re = regex::Regex::new(r"(?is)<title[^>]*>(.*?)</title>").unwrap();
        let og_desc_re = regex::Regex::new(
            r#"(?is)<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']"#,
        )
        .unwrap();

        let title = og_title_re
            .captures(&html)
            .and_then(|c| c.get(1))
            .or_else(|| title_re.captures(&html).and_then(|c| c.get(1)))
            .map(|m| decode_basic_html_entities(m.as_str()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| host.to_string());

        let description = og_desc_re
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| decode_basic_html_entities(m.as_str()))
            .unwrap_or_default();

        let suggested_slug: String = title
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect::<String>()
            .split('-')
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("-")
            .chars()
            .take(56)
            .collect();

        Ok(UrlMetadata {
            url: trimmed,
            title,
            description,
            suggested_slug,
        })
    })
    .await
}

#[tauri::command]
pub async fn get_dream_brief_cmd() -> Result<DreamBrief, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).unwrap_or_else(|_| default_open_source_manifest());
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        Ok(build_dream_brief(&vault, &index_dir, &cfg, &manifest))
    })
    .await
}

#[tauri::command]
pub async fn apply_dream_hunks_cmd(hunks: Vec<DreamHunk>) -> Result<DreamApplyResult, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let res = apply_dream_hunks(&vault, &hunks).map_err(err_str)?;
        if res.applied > 0 {
            if let Ok(manifest) = load_manifest(&vault) {
                let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
                let _ = index_vault_hybrid_if_changed(
                    &vault,
                    &index_dir,
                    Some(&manifest.mcp_server.ollama_url),
                    Some(&manifest.mcp_server.embedding_model),
                );
            }
        }
        Ok(res)
    })
    .await
}

#[tauri::command]
pub async fn apply_staged_proposal_cmd(
    proposal_id: String,
    hunk_ids: Option<Vec<String>>,
) -> Result<DreamApplyResult, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let res = apply_staged_proposal(&vault, &proposal_id, hunk_ids.as_deref()).map_err(err_str)?;
        if res.applied > 0 {
            if let Ok(manifest) = load_manifest(&vault) {
                let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
                let _ = index_vault_hybrid_if_changed(
                    &vault,
                    &index_dir,
                    Some(&manifest.mcp_server.ollama_url),
                    Some(&manifest.mcp_server.embedding_model),
                );
            }
        }
        Ok(res)
    })
    .await
}

#[tauri::command]
pub async fn dismiss_staged_proposal_cmd(proposal_id: String) -> Result<(), String> {
    run_blocking(move || dismiss_proposal_under(&dream_state_root(), &proposal_id).map_err(err_str))
        .await
}

#[tauri::command]
pub async fn draft_dream_ollama_cmd(model: Option<String>) -> Result<DreamProposal, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).map_err(err_str)?;
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        draft_dream_proposal_with_ollama(&vault, &index_dir, &cfg, &manifest, model.as_deref())
            .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn list_dream_agent_models_cmd(
    agent_id: String,
    force_refresh: Option<bool>,
) -> Result<DreamAgentModelsResult, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).unwrap_or_else(|_| default_open_source_manifest());
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        list_dream_agent_models(
            &index_dir,
            &manifest,
            &agent_id,
            force_refresh.unwrap_or(false),
        )
        .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn draft_dream_with_agent_cmd(
    agent_id: Option<String>,
    model: Option<String>,
    deep: Option<bool>,
) -> Result<DreamProposal, String> {
    run_blocking(move || {
        let cfg = if let Some(ref aid) = agent_id {
            let (norm_agent, inline_model) = normalize_dream_agent_and_model(aid, model.as_deref());
            let clean_model = match inline_model {
                Some(ref m_raw) => validate_dream_model_id(m_raw).map_err(err_str)?,
                None => None,
            };
            update_config(|c| {
                if !norm_agent.is_empty() {
                    c.dream_agent = norm_agent.clone();
                }
                if let Some(ref clean_m) = clean_model {
                    c.dream_agent_models.insert(norm_agent.clone(), clean_m.clone());
                }
                Ok(c.clone())
            })
            .map_err(err_str)?
        } else {
            load_config()
        };
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).map_err(err_str)?;
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        draft_dream_proposal_with_agent(
            &vault,
            &index_dir,
            &cfg,
            &manifest,
            agent_id.as_deref(),
            model.as_deref(),
            deep.unwrap_or(false),
        )
        .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub fn cancel_dream_run_cmd() -> bool {
    cancel_active_dream_run()
}

#[tauri::command]
pub async fn set_dream_agent_cmd(agent_id: String) -> Result<String, String> {
    run_blocking(move || {
        let (norm_agent, inline_model) = normalize_dream_agent_and_model(&agent_id, None);
        let clean_inline = match inline_model {
            Some(ref m) => validate_dream_model_id(m).map_err(err_str)?,
            None => None,
        };
        update_config(|cfg| {
            cfg.dream_agent = norm_agent.clone();
            if let Some(clean) = clean_inline {
                cfg.dream_agent_models.insert(norm_agent.clone(), clean);
            }
            Ok(cfg.dream_agent.clone())
        })
        .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn set_dream_agent_model_cmd(agent_id: String, model: String) -> Result<String, String> {
    run_blocking(move || {
        let (norm_agent, _) = normalize_dream_agent_and_model(&agent_id, None);
        if norm_agent.is_empty() {
            return Err("Dream agent ID is required".to_string());
        }
        let clean = validate_dream_model_id(&model).map_err(err_str)?;
        update_config(|cfg| {
            // Migrate any legacy `ollama:<old>` agent string cleanly
            if cfg.dream_agent.starts_with("ollama:") && norm_agent == "ollama" {
                cfg.dream_agent = "ollama".to_string();
            }
            let saved = match clean {
                Some(m) => {
                    cfg.dream_agent_models.insert(norm_agent.clone(), m.clone());
                    m
                }
                None => {
                    cfg.dream_agent_models.remove(&norm_agent);
                    String::new()
                }
            };
            Ok(saved)
        })
        .map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn toggle_auto_dream_cmd(
    enabled: bool,
    hour: Option<u8>,
    minute: Option<u8>,
) -> Result<bool, String> {
    run_blocking(move || {
        let mut cfg = load_config();
        set_auto_dream(&mut cfg, enabled, hour, minute).map_err(err_str)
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
pub fn set_app_theme_cmd(app: AppHandle, dark: bool) -> Result<(), String> {
    let target_theme = if dark {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    };
    let mut cfg = load_config();
    if cfg.dark_mode != Some(dark) {
        cfg.dark_mode = Some(dark);
        let _ = save_config(&cfg);
    }
    for label in ["main", "tray-popover"] {
        if let Some(win) = app.get_webview_window(label) {
            // Skip redundant NSWindow appearance invalidation when theme already matches (prevents startup blink)
            if win.theme().ok() == Some(target_theme) {
                continue;
            }
            let _ = win.set_theme(Some(target_theme));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn set_liquid_glass_cmd(
    app: AppHandle,
    style: String,
    transparency: u8,
    persist: Option<bool>,
) -> Result<(), String> {
    let clean_style = match style.trim().to_ascii_lowercase().as_str() {
        "regular" => "regular".to_string(),
        "tinted" => "tinted".to_string(),
        _ => "clear".to_string(),
    };
    let clean_transparency = transparency.min(100);

    if persist.unwrap_or(true) {
        let mut cfg = load_config();
        cfg.glass_style = clean_style.clone();
        cfg.glass_transparency = clean_transparency;
        save_config(&cfg).map_err(err_str)?;
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(win) = app.get_webview_window("main") {
            crate::apply_macos_liquid_glass(
                &win,
                26.0,
                &clean_style,
                clean_transparency,
                window_vibrancy::NSVisualEffectMaterial::Sidebar,
            );
        }
        if let Some(pop) = app.get_webview_window("tray-popover") {
            crate::apply_macos_liquid_glass(
                &pop,
                22.0,
                &clean_style,
                clean_transparency,
                window_vibrancy::NSVisualEffectMaterial::Popover,
            );
        }
    }

    let _ = app.emit(
        "glass-settings-changed",
        serde_json::json!({
            "style": clean_style,
            "transparency": clean_transparency,
        }),
    );
    Ok(())
}

#[tauri::command]
pub async fn get_cloud_mcp_status_cmd() -> Result<crate::cloud_sync::CloudMcpStatus, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).ok();
        let active_in_manifest = manifest
            .as_ref()
            .map(|m| m.mcp_server.engine == "remote-http")
            .unwrap_or(false);
        let manifest_url = manifest
            .as_ref()
            .and_then(|m| m.mcp_server.remote_url.as_deref());
        Ok(crate::cloud_sync::build_cloud_status(
            active_in_manifest,
            manifest_url,
        ))
    })
    .await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudConnectOutcome {
    pub status: crate::cloud_sync::CloudMcpStatus,
    pub probe: crate::cloud_sync::CloudProbeReport,
    pub sync_report: SyncReport,
    pub cloud_sync: Option<crate::cloud_sync::CloudSyncReport>,
}

#[tauri::command]
pub async fn connect_cloud_mcp_cmd(
    url: String,
    token: String,
    migrate_agents: Option<bool>,
    run_initial_sync: Option<bool>,
) -> Result<CloudConnectOutcome, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let norm_url = crate::cloud_sync::normalize_cloud_mcp_url(&url).map_err(err_str)?;

        let mut creds = crate::cloud_sync::load_cloud_credentials();
        let effective_token = if token.trim().is_empty() {
            creds.token.trim().to_string()
        } else {
            token.trim().to_string()
        };
        if effective_token.is_empty() {
            return Err("Enter your Cloud MCP Personal Access Token (mdk_...) first.".to_string());
        }

        let probe = crate::cloud_sync::probe_cloud_mcp(&norm_url, &effective_token);
        if !probe.reachable {
            return Err(probe.message);
        }

        creds.url = norm_url.clone();
        creds.token = effective_token;
        crate::cloud_sync::save_cloud_credentials(&creds).map_err(err_str)?;

        let mut manifest = load_manifest(&vault).map_err(err_str)?;
        let should_migrate = migrate_agents.unwrap_or(true);
        if should_migrate {
            manifest.mcp_server.engine = "remote-http".to_string();
            manifest.mcp_server.remote_url = Some(norm_url.clone());
            save_manifest(&vault, &manifest).map_err(err_str)?;
        }

        let sync_report = if should_migrate {
            sync_agents(&vault, Some(&repo), &manifest, None).map_err(err_str)?
        } else {
            SyncReport {
                backup_id: None,
                backed_up_files: 0,
                synced_agents: 0,
                warnings: 0,
                errors: 0,
                logs: Vec::new(),
            }
        };

        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        let cloud_sync = if run_initial_sync.unwrap_or(true) {
            Some(
                crate::cloud_sync::sync_cloud_bidirectional(
                    &vault,
                    &index_dir,
                    Some(&manifest.mcp_server.ollama_url),
                    Some(&manifest.mcp_server.embedding_model),
                )
                .map_err(err_str)?,
            )
        } else {
            None
        };

        let status = crate::cloud_sync::build_cloud_status(
            manifest.mcp_server.engine == "remote-http",
            manifest.mcp_server.remote_url.as_deref(),
        );
        Ok(CloudConnectOutcome {
            status,
            probe,
            sync_report,
            cloud_sync,
        })
    })
    .await
}

#[tauri::command]
pub async fn disconnect_cloud_mcp_cmd() -> Result<SyncReport, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let repo = PathBuf::from(&cfg.repo_path);
        let mut manifest = load_manifest(&vault).map_err(err_str)?;
        manifest.mcp_server.engine = "memorydeck-fts5".to_string();
        save_manifest(&vault, &manifest).map_err(err_str)?;
        sync_agents(&vault, Some(&repo), &manifest, None).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn sync_cloud_bidirectional_cmd() -> Result<crate::cloud_sync::CloudSyncReport, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        let manifest = load_manifest(&vault).map_err(err_str)?;
        let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
        crate::cloud_sync::sync_cloud_bidirectional(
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
pub async fn get_direct_tunnel_status_cmd() -> Result<crate::tunnel::DirectTunnelStatus, String> {
    run_blocking(|| Ok(crate::tunnel::probe_direct_tunnel_status())).await
}

#[tauri::command]
pub async fn setup_cloudflare_named_tunnel_cmd(
    hostname: String,
    token: String,
) -> Result<crate::tunnel::DirectTunnelStatus, String> {
    run_blocking(move || {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        crate::tunnel::setup_cloudflare_named_tunnel(&vault, &hostname, &token).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn setup_tailscale_funnel_cmd() -> Result<crate::tunnel::DirectTunnelStatus, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        crate::tunnel::setup_tailscale_funnel(&vault).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn disconnect_direct_tunnel_cmd() -> Result<crate::tunnel::DirectTunnelStatus, String> {
    run_blocking(|| {
        let cfg = load_config();
        let vault = PathBuf::from(&cfg.vault_path);
        crate::tunnel::disconnect_direct_tunnel(&vault).map_err(err_str)
    })
    .await
}

#[tauri::command]
pub async fn check_for_updates_cmd(
    force: Option<bool>,
) -> Result<crate::updater::UpdateInfo, String> {
    run_blocking(move || crate::updater::check_for_updates(force.unwrap_or(false)).map_err(err_str))
        .await
}

#[tauri::command]
pub async fn install_app_update_cmd(
    app: AppHandle,
) -> Result<crate::updater::UpdateInstallResult, String> {
    let app_for_emit = app.clone();
    let res = run_blocking(move || {
        crate::updater::download_and_install_update(true, |progress| {
            let _ = app_for_emit.emit("update-progress", &progress);
        })
        .map_err(err_str)
    })
    .await?;

    if res.relaunch_scheduled {
        let app_for_exit = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(280));
            app_for_exit.exit(0);
            // Hard safety fallback in case WebKit teardown stalls beyond 1.5s
            std::thread::sleep(std::time::Duration::from_millis(1500));
            std::process::exit(0);
        });
    }
    Ok(res)
}

#[tauri::command]
pub fn quit_app_cmd(app: AppHandle) {
    if !crate::updater::is_install_in_flight() {
        app.exit(0);
    }
}
