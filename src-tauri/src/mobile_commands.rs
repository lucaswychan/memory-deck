//! Native Tauri v2 Mobile IPC Commands (iOS / Android offline SQLite FTS5 vault + sync helpers).
//! Registered on mobile builds AND desktop builds (so `?view=mobile` can be tested live on macOS too).

use std::collections::HashSet;
use std::path::PathBuf;

use crate::config::{default_index_dir, load_config};
use crate::mobile_vault::{
    build_mobile_snapshot, canonical_content_hash, delete_mobile_note, ios_apply_remote_bundle,
    ios_dirty_paths, ios_find_missing_manifest_paths, ios_list_dirty_notes, ios_mark_local_dirty,
    ios_mark_pushed, load_ios_sync_config, read_mobile_note, save_ios_sync_config,
    save_mobile_note, search_mobile_vault, BundleManifestEntry, IosApplyBundleReport,
    IosDirtyNote, IosSyncConfig, MobileBundle, MobileDeleteOutcome, MobileNotePayload,
    MobileSaveOutcome, MobileSaveRequest, MobileSearchResponse, MobileSnapshot,
};

fn vault_and_index() -> (PathBuf, PathBuf) {
    let cfg = load_config();
    (PathBuf::from(cfg.vault_path), default_index_dir())
}

#[tauri::command]
pub fn mobile_get_snapshot_cmd() -> MobileSnapshot {
    let (vault, idx) = vault_and_index();
    let dirty = ios_dirty_paths(&idx);
    build_mobile_snapshot(&vault, &idx, None, None, None, &dirty)
}

#[tauri::command]
pub fn mobile_search_cmd(
    query: String,
    limit: Option<usize>,
    folder: Option<String>,
    status: Option<String>,
) -> Result<MobileSearchResponse, String> {
    let (vault, idx) = vault_and_index();
    search_mobile_vault(
        &vault,
        &idx,
        None,
        None,
        &query,
        limit.unwrap_or(15),
        folder.as_deref(),
        status.as_deref(),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mobile_read_note_cmd(rel_path: String) -> Result<MobileNotePayload, String> {
    let (vault, _) = vault_and_index();
    read_mobile_note(&vault, &rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mobile_save_note_cmd(req: MobileSaveRequest) -> Result<MobileSaveOutcome, String> {
    let (vault, idx) = vault_and_index();
    let outcome = save_mobile_note(&vault, &idx, None, None, &req, "ios")
        .map_err(|e| e.to_string())?;
    if outcome.ok {
        let dirty_rel = outcome
            .conflict_rel_path
            .as_deref()
            .unwrap_or(&outcome.rel_path);
        let dirty_hash = if outcome.conflict_rel_path.is_some() {
            canonical_content_hash(&req.content)
        } else {
            outcome.content_hash.clone()
        };
        ios_mark_local_dirty(&idx, dirty_rel, &dirty_hash).map_err(|e| e.to_string())?;
    }
    Ok(outcome)
}

#[tauri::command]
pub fn mobile_delete_note_cmd(rel_path: String) -> Result<MobileDeleteOutcome, String> {
    let (vault, idx) = vault_and_index();
    delete_mobile_note(&vault, &idx, None, None, &rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mobile_get_sync_config_cmd() -> IosSyncConfig {
    load_ios_sync_config()
}

#[tauri::command]
pub fn mobile_save_sync_config_cmd(config: IosSyncConfig) -> Result<(), String> {
    save_ios_sync_config(&config).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mobile_list_dirty_notes_cmd() -> Result<Vec<IosDirtyNote>, String> {
    let (vault, idx) = vault_and_index();
    ios_list_dirty_notes(&vault, &idx).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mobile_mark_pushed_cmd(
    rel_path: String,
    pushed_local_hash: String,
    server_hash: String,
) -> Result<(), String> {
    let (_, idx) = vault_and_index();
    ios_mark_pushed(&idx, &rel_path, &pushed_local_hash, &server_hash).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mobile_find_missing_manifest_paths_cmd(
    manifest: Vec<BundleManifestEntry>,
    bundled_paths: Vec<String>,
) -> Vec<String> {
    let (vault, idx) = vault_and_index();
    let bundled_set: HashSet<String> = bundled_paths.into_iter().collect();
    ios_find_missing_manifest_paths(&vault, &idx, &manifest, &bundled_set)
}

#[tauri::command]
pub fn mobile_apply_bundle_cmd(bundle: MobileBundle) -> Result<IosApplyBundleReport, String> {
    let (vault, idx) = vault_and_index();
    ios_apply_remote_bundle(&vault, &idx, &bundle).map_err(|e| e.to_string())
}
