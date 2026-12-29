use anyhow::{Context, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

use crate::config::{backups_root, home_dir};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupEntry {
    pub original_path: String,
    pub backup_rel_path: Option<String>,
    pub kind: String, // "file" | "symlink"
    pub symlink_target: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupManifest {
    pub id: String,
    pub created_at: String,
    pub label: String,
    pub entries: Vec<BackupEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSummary {
    pub id: String,
    pub created_at: String,
    pub label: String,
    pub path: String,
    pub file_count: usize,
    pub files: Vec<String>,
}

pub struct BackupSession {
    pub id: String,
    pub root: PathBuf,
    pub label: String,
    pub created_at: String,
    entries: Vec<BackupEntry>,
    seen: HashSet<PathBuf>,
}

impl BackupSession {
    pub fn new(label: &str) -> Self {
        Self::with_root(backups_root(), label)
    }

    pub fn with_root(base_root: PathBuf, label: &str) -> Self {
        let now = Local::now();
        let ts = now.format("%Y%m%dT%H%M%S%.3f").to_string();
        let clean_label: String = label
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let id = format!("{ts}_{clean_label}");
        Self {
            root: base_root.join(&id),
            id,
            label: label.to_string(),
            created_at: now.to_rfc3339(),
            entries: Vec::new(),
            seen: HashSet::new(),
        }
    }

    /// Snapshot an existing file or symlink before modifying or replacing it.
    pub fn backup_target(&mut self, target: &Path) -> Result<bool> {
        if self.seen.contains(target) {
            return Ok(false);
        }
        let meta = match fs::symlink_metadata(target) {
            Ok(m) => m,
            Err(_) => return Ok(false), // Doesn't exist yet; nothing to back up
        };
        self.seen.insert(target.to_path_buf());
        if let Some(base_parent) = self.root.parent() {
            let _ = crate::config::ensure_private_dir(base_parent);
        }
        crate::config::ensure_private_dir(&self.root)?;

        if meta.file_type().is_symlink() {
            let link_target = fs::read_link(target)
                .map(|p| p.to_string_lossy().to_string())
                .ok();
            self.entries.push(BackupEntry {
                original_path: target.to_string_lossy().to_string(),
                backup_rel_path: None,
                kind: "symlink".to_string(),
                symlink_target: link_target,
            });
            self.flush_manifest()?;
            return Ok(true);
        }

        if meta.is_file() {
            let home = home_dir();
            let rel = if let Ok(stripped) = target.strip_prefix(&home) {
                stripped.to_path_buf()
            } else {
                PathBuf::from(target.to_string_lossy().trim_start_matches('/'))
            };
            let dest = self.root.join("files").join(&rel);
            if let Some(parent) = dest.parent() {
                crate::config::ensure_private_dir(parent)?;
            }
            fs::copy(target, &dest).with_context(|| {
                format!(
                    "Failed to back up {} to {}",
                    target.display(),
                    dest.display()
                )
            })?;
            crate::config::set_private_file_mode(&dest);
            self.entries.push(BackupEntry {
                original_path: target.to_string_lossy().to_string(),
                backup_rel_path: Some(
                    PathBuf::from("files")
                        .join(&rel)
                        .to_string_lossy()
                        .to_string(),
                ),
                kind: "file".to_string(),
                symlink_target: None,
            });
            self.flush_manifest()?;
            return Ok(true);
        }

        Ok(false)
    }

    pub fn entry_count(&self) -> usize {
        self.entries.len()
    }

    fn flush_manifest(&self) -> Result<()> {
        let manifest = BackupManifest {
            id: self.id.clone(),
            created_at: self.created_at.clone(),
            label: self.label.clone(),
            entries: self.entries.clone(),
        };
        let manifest_path = self.root.join("backup_manifest.json");
        fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?)?;
        crate::config::set_private_file_mode(&manifest_path);
        if self.label == "sync_all" {
            if let Some(parent) = self.root.parent() {
                let _ = prune_automatic_backups_in(parent, 30);
            }
        }
        Ok(())
    }
}

/// Keep the latest `keep_auto` automatic `sync_all` backups so watcher auto-syncs never bloat disk,
/// while preserving all user `delete_*`, `overwrite_*`, and `pre-migration` backups untouched.
pub fn prune_automatic_backups_in(base_root: &Path, keep_auto: usize) -> Result<usize> {
    if !base_root.is_dir() {
        return Ok(0);
    }
    let mut auto_dirs: Vec<(String, PathBuf)> = Vec::new();
    for entry in fs::read_dir(base_root)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        if id.ends_with("_sync_all") {
            auto_dirs.push((id, path));
        }
    }
    if auto_dirs.len() <= keep_auto {
        return Ok(0);
    }
    auto_dirs.sort_by(|a, b| b.0.cmp(&a.0));
    let mut removed = 0usize;
    for (_, path) in auto_dirs.into_iter().skip(keep_auto) {
        if fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

pub fn list_backups() -> Result<Vec<BackupSummary>> {
    list_backups_in(&backups_root())
}

pub fn list_backups_in(root: &Path) -> Result<Vec<BackupSummary>> {
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut summaries = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        let manifest_file = path.join("backup_manifest.json");
        if manifest_file.is_file() {
            if let Ok(raw) = fs::read_to_string(&manifest_file) {
                if let Ok(bm) = serde_json::from_str::<BackupManifest>(&raw) {
                    summaries.push(BackupSummary {
                        id: bm.id,
                        created_at: bm.created_at,
                        label: bm.label,
                        path: path.to_string_lossy().to_string(),
                        file_count: bm.entries.len(),
                        files: bm.entries.into_iter().map(|e| e.original_path).collect(),
                    });
                    continue;
                }
            }
        }
        // Fallback for manual pre_migration_* backup directories without backup_manifest.json
        let mut files = Vec::new();
        for w in WalkDir::new(&path).into_iter().flatten() {
            if w.file_type().is_file() {
                if let Ok(rel) = w.path().strip_prefix(&path) {
                    files.push(home_dir().join(rel).to_string_lossy().to_string());
                }
            }
        }
        let created_at = fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .map(|t| {
                let dt: chrono::DateTime<Local> = t.into();
                dt.to_rfc3339()
            })
            .unwrap_or_else(|| id.clone());
        summaries.push(BackupSummary {
            id: id.clone(),
            created_at,
            label: "pre-migration".to_string(),
            path: path.to_string_lossy().to_string(),
            file_count: files.len(),
            files,
        });
    }
    summaries.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(summaries)
}

pub fn restore_backup(backup_id: &str) -> Result<Vec<String>> {
    restore_backup_from(&backups_root(), backup_id)
}

pub fn restore_backup_from(base_root: &Path, backup_id: &str) -> Result<Vec<String>> {
    let clean_id = backup_id.trim();
    if clean_id.is_empty()
        || clean_id.contains('/')
        || clean_id.contains('\\')
        || clean_id.contains('\0')
        || clean_id == "."
        || clean_id == ".."
        || clean_id.contains("..")
    {
        anyhow::bail!("Invalid backup identifier");
    }
    let dir = base_root.join(clean_id);
    if !dir.is_dir() {
        anyhow::bail!("Backup '{clean_id}' not found");
    }
    let canon_root = fs::canonicalize(base_root).context("Failed to canonicalize backup root")?;
    let canon_dir = fs::canonicalize(&dir).context("Failed to canonicalize backup folder")?;
    if !canon_dir.starts_with(&canon_root) || canon_dir == canon_root {
        anyhow::bail!("Backup path escapes backup root");
    }

    let mut safety = BackupSession::with_root(base_root.to_path_buf(), &format!("pre_restore_{backup_id}"));
    let mut restored = Vec::new();

    let manifest_file = dir.join("backup_manifest.json");
    if manifest_file.is_file() {
        let raw = fs::read_to_string(&manifest_file)?;
        let bm: BackupManifest = serde_json::from_str(&raw)?;
        for entry in bm.entries {
            let orig = PathBuf::from(&entry.original_path);
            let _ = safety.backup_target(&orig);
            if let Some(parent) = orig.parent() {
                fs::create_dir_all(parent)?;
            }
            if fs::symlink_metadata(&orig).is_ok() {
                let _ = fs::remove_file(&orig);
            }
            if entry.kind == "symlink" {
                if let Some(target) = entry.symlink_target {
                    symlink(&target, &orig)?;
                    restored.push(format!("symlink {} -> {}", orig.display(), target));
                }
            } else if let Some(rel) = entry.backup_rel_path {
                if rel.starts_with('/')
                    || rel.contains('\\')
                    || rel.contains('\0')
                    || Path::new(&rel)
                        .components()
                        .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir))
                {
                    anyhow::bail!("Backup entry path escapes backup directory");
                }
                let src = dir.join(&rel);
                if src.is_file() {
                    let canon_src = fs::canonicalize(&src)?;
                    if !canon_src.starts_with(&canon_dir) {
                        anyhow::bail!("Backup entry escapes backup root");
                    }
                    fs::copy(&canon_src, &orig)?;
                    restored.push(orig.to_string_lossy().to_string());
                }
            }
        }
    } else {
        // Restore legacy pre_migration folder by mapping relative paths back under $HOME
        let home = home_dir();
        for w in WalkDir::new(&dir).into_iter().flatten() {
            if w.file_type().is_file() {
                if let Ok(rel) = w.path().strip_prefix(&dir) {
                    let orig = home.join(rel);
                    let _ = safety.backup_target(&orig);
                    if let Some(parent) = orig.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    if fs::symlink_metadata(&orig).is_ok() {
                        let _ = fs::remove_file(&orig);
                    }
                    fs::copy(w.path(), &orig)?;
                    restored.push(orig.to_string_lossy().to_string());
                }
            }
        }
    }

    Ok(restored)
}
