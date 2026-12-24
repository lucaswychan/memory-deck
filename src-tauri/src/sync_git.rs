use anyhow::{Context, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::Duration;
use walkdir::WalkDir;

use crate::backup::BackupSession;
use crate::config::{home_dir, resolve_binary_abs, save_config, AppConfig, MachineRole};
use crate::manifest::AgentsManifest;
use crate::vault::safe_vault_join;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncthingFolderStatus {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub path: String,
    pub state: String,
    pub need_bytes: u64,
    #[serde(default)]
    pub global_bytes: u64,
    pub global_files: u64,
    pub local_files: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncthingStatus {
    pub installed: bool,
    pub running: bool,
    pub api_url: String,
    pub version: Option<String>,
    pub device_id: Option<String>,
    pub folders: Vec<SyncthingFolderStatus>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncConflict {
    pub conflict_rel_path: String,
    pub original_rel_path: String,
    pub original_exists: bool,
    pub conflict_content: String,
    pub original_content: String,
    pub modified_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitCommitItem {
    pub hash: String,
    pub short_hash: String,
    pub date: String,
    pub author: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHistorianStatus {
    pub machine_role: MachineRole,
    pub is_git_repo: bool,
    pub branch: String,
    pub dirty_files: Vec<String>,
    pub commits: Vec<GitCommitItem>,
    pub auto_snapshot_enabled: bool,
    pub auto_snapshot_interval_minutes: u32,
    pub launch_agent_installed: bool,
    pub launch_agent_path: String,
}

/// Ensure Syncthing API keys are ONLY ever sent to a local loopback endpoint.
pub(crate) fn is_loopback_url(api_url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(api_url.trim()) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    matches!(
        parsed.host_str(),
        Some("127.0.0.1") | Some("localhost") | Some("::1") | Some("[::1]")
    )
}

fn syncthing_http_client() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .timeout(Duration::from_millis(1000))
            .build()
            .expect("syncthing reqwest client")
    })
}

pub(crate) fn read_syncthing_config_xml() -> Option<String> {
    let candidates = [
        home_dir().join("Library/Application Support/Syncthing/config.xml"),
        home_dir().join(".config/syncthing/config.xml"),
    ];
    for path in candidates {
        if let Ok(xml) = fs::read_to_string(path) {
            return Some(xml);
        }
    }
    None
}

pub(crate) fn read_syncthing_api_key() -> Option<String> {
    static API_KEY_RE: OnceLock<Regex> = OnceLock::new();
    let re = API_KEY_RE.get_or_init(|| Regex::new(r"<apikey>([^<]+)</apikey>").unwrap());
    let xml = read_syncthing_config_xml()?;
    re.captures(&xml).map(|caps| caps[1].trim().to_string())
}

pub fn query_syncthing_status(api_url: &str) -> SyncthingStatus {
    query_syncthing_status_for_vault(api_url, None)
}

pub fn query_syncthing_status_for_vault(
    api_url: &str,
    vault_filter: Option<&Path>,
) -> SyncthingStatus {
    let installed = resolve_binary_abs("syncthing").is_some()
        || Path::new("/Applications/Syncthing.app").exists();

    if !is_loopback_url(api_url) {
        return SyncthingStatus {
            installed,
            running: false,
            api_url: api_url.to_string(),
            version: None,
            device_id: None,
            folders: Vec::new(),
            message: "Refusing to query non-loopback Syncthing API URL".to_string(),
        };
    }

    let api_key = read_syncthing_api_key();
    let client = syncthing_http_client();
    let vault_canon = vault_filter.and_then(|v| fs::canonicalize(v).ok().or_else(|| Some(v.to_path_buf())));

    let base = api_url.trim_end_matches('/');
    let mut req = client.get(format!("{base}/rest/system/status"));
    if let Some(ref k) = api_key {
        req = req.header("X-API-Key", k);
    }

    match req.send() {
        Ok(resp) if resp.status().is_success() => {
            let body: serde_json::Value = resp.json().unwrap_or_default();
            let device_id = body
                .get("myID")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let mut version = None;
            let mut ver_req = client.get(format!("{base}/rest/system/version"));
            if let Some(ref k) = api_key {
                ver_req = ver_req.header("X-API-Key", k);
            }
            if let Ok(vr) = ver_req.send() {
                if let Ok(vj) = vr.json::<serde_json::Value>() {
                    version = vj
                        .get("version")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                }
            }

            let mut folders = Vec::new();
            let mut cfg_req = client.get(format!("{base}/rest/config/folders"));
            if let Some(ref k) = api_key {
                cfg_req = cfg_req.header("X-API-Key", k);
            }
            if let Ok(cr) = cfg_req.send() {
                if let Ok(arr) = cr.json::<Vec<serde_json::Value>>() {
                    for f in arr {
                        let fid = f.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let label = f
                            .get("label")
                            .and_then(|v| v.as_str())
                            .unwrap_or(&fid)
                            .to_string();
                        let fpath = f
                            .get("path")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        if fid.is_empty() {
                            continue;
                        }

                        // Skip /rest/db/status on unrelated folders when vault_filter is set
                        let should_query_db = match &vault_canon {
                            None => true,
                            Some(vc) => {
                                if fid == "memorydeck-vault" {
                                    true
                                } else if !fpath.is_empty() {
                                    let exp = crate::config::expand_path(&fpath, None);
                                    let fc = fs::canonicalize(&exp).unwrap_or(exp);
                                    fc == *vc
                                } else {
                                    false
                                }
                            }
                        };

                        let db = if should_query_db {
                            let mut db_req = client.get(format!(
                                "{base}/rest/db/status?folder={}",
                                urlencoding::encode(&fid)
                            ));
                            if let Some(ref k) = api_key {
                                db_req = db_req.header("X-API-Key", k);
                            }
                            db_req
                                .send()
                                .ok()
                                .and_then(|r| r.json::<serde_json::Value>().ok())
                                .unwrap_or_default()
                        } else {
                            serde_json::Value::Null
                        };

                        folders.push(SyncthingFolderStatus {
                            id: fid,
                            label,
                            path: fpath,
                            state: db
                                .get("state")
                                .and_then(|v| v.as_str())
                                .unwrap_or("idle")
                                .to_string(),
                            need_bytes: db.get("needBytes").and_then(|v| v.as_u64()).unwrap_or(0),
                            global_bytes: db
                                .get("globalBytes")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            global_files: db
                                .get("globalFiles")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0),
                            local_files: db.get("localFiles").and_then(|v| v.as_u64()).unwrap_or(0),
                        });
                    }
                }
            }

            SyncthingStatus {
                installed: true,
                running: true,
                api_url: api_url.to_string(),
                version,
                device_id,
                folders,
                message: "Connected to local Syncthing REST API".to_string(),
            }
        }
        Ok(resp) => SyncthingStatus {
            installed,
            running: true,
            api_url: api_url.to_string(),
            version: None,
            device_id: None,
            folders: Vec::new(),
            message: format!(
                "Syncthing responded with HTTP {} (check API key in Syncthing config.xml)",
                resp.status()
            ),
        },
        Err(_) => SyncthingStatus {
            installed,
            running: false,
            api_url: api_url.to_string(),
            version: None,
            device_id: None,
            folders: Vec::new(),
            message: if installed {
                "Syncthing is installed but not currently running (start via `brew services start syncthing`)".to_string()
            } else {
                "Syncthing not installed yet (install via `brew install syncthing && brew services start syncthing`; .stignore is pre-configured)".to_string()
            },
        },
    }
}

pub fn scan_sync_conflicts(vault_path: &Path) -> Result<Vec<SyncConflict>> {
    let re = Regex::new(r"\.sync-conflict-[0-9]{8}-[0-9]{6}-[A-Za-z0-9]+").unwrap();
    let mut conflicts = Vec::new();

    for entry in WalkDir::new(vault_path).into_iter().filter_entry(|e| {
        let n = e.file_name().to_string_lossy();
        if matches!(n.as_ref(), ".git" | ".obsidian" | ".trash") {
            return false;
        }
        // Skip ephemeral device presence directory so JSON heartbeats never trip Markdown conflict UI
        if let Ok(rel) = e.path().strip_prefix(vault_path) {
            if rel == Path::new("04_progress/devices") {
                return false;
            }
        }
        true
    }) {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().to_string();
        if !fname.contains(".sync-conflict-") {
            continue;
        }
        let path = entry.path();
        let conflict_rel = path
            .strip_prefix(vault_path)
            .unwrap_or(path)
            .to_string_lossy()
            .to_string();
        let orig_fname = re.replace(&fname, "").to_string();
        let orig_path = path.with_file_name(orig_fname);
        let orig_rel = orig_path
            .strip_prefix(vault_path)
            .unwrap_or(&orig_path)
            .to_string_lossy()
            .to_string();

        let conflict_content = fs::read_to_string(path).unwrap_or_default();
        let original_exists = orig_path.is_file();
        let original_content = if original_exists {
            fs::read_to_string(&orig_path).unwrap_or_default()
        } else {
            String::new()
        };
        let modified_at = fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .map(|t| {
                let dt: chrono::DateTime<chrono::Local> = t.into();
                dt.to_rfc3339()
            })
            .unwrap_or_default();

        conflicts.push(SyncConflict {
            conflict_rel_path: conflict_rel,
            original_rel_path: orig_rel,
            original_exists,
            conflict_content,
            original_content,
            modified_at,
        });
    }
    conflicts.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    Ok(conflicts)
}

pub fn resolve_sync_conflict(
    vault_path: &Path,
    conflict_rel_path: &str,
    original_rel_path: &str,
    resolution: &str, // "keep_local" | "keep_conflict" | "save_merged"
    merged_content: Option<&str>,
) -> Result<String> {
    let conflict_abs = safe_vault_join(vault_path, conflict_rel_path)?;
    let original_abs = safe_vault_join(vault_path, original_rel_path)?;
    if !conflict_abs.is_file() {
        anyhow::bail!("Conflict file not found: {conflict_rel_path}");
    }

    let mut backup = BackupSession::new("resolve_conflict");
    let _ = backup.backup_target(&conflict_abs);
    if original_abs.is_file() {
        let _ = backup.backup_target(&original_abs);
    }

    match resolution {
        "keep_local" => {
            fs::remove_file(&conflict_abs)?;
            Ok(format!("Kept local '{original_rel_path}' and archived conflict copy"))
        }
        "keep_conflict" => {
            let content = fs::read_to_string(&conflict_abs)?;
            fs::write(&original_abs, content)?;
            fs::remove_file(&conflict_abs)?;
            Ok(format!("Replaced '{original_rel_path}' with conflict version"))
        }
        "save_merged" => {
            let content = merged_content.context("merged_content required for save_merged")?;
            fs::write(&original_abs, content)?;
            fs::remove_file(&conflict_abs)?;
            Ok(format!("Saved merged content to '{original_rel_path}'"))
        }
        other => anyhow::bail!("Unknown resolution '{other}'"),
    }
}

pub fn launch_agent_plist_path() -> PathBuf {
    home_dir().join("Library/LaunchAgents/dev.memorydeck.historian.plist")
}

pub fn git_historian_status(cfg: &AppConfig) -> GitHistorianStatus {
    let vault = PathBuf::from(&cfg.vault_path);
    let is_git_repo = vault.join(".git").exists();
    let plist_path = launch_agent_plist_path();
    let launch_agent_installed = plist_path.is_file();

    if !is_git_repo {
        return GitHistorianStatus {
            machine_role: cfg.machine_role.clone(),
            is_git_repo: false,
            branch: String::new(),
            dirty_files: Vec::new(),
            commits: Vec::new(),
            auto_snapshot_enabled: cfg.auto_snapshot_enabled,
            auto_snapshot_interval_minutes: cfg.auto_snapshot_interval_minutes,
            launch_agent_installed,
            launch_agent_path: plist_path.to_string_lossy().to_string(),
        };
    }

    let git = resolve_binary_abs("git")
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/usr/bin/git".to_string());

    let branch = Command::new(&git)
        .current_dir(&vault)
        .args(["branch", "--show-current"])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| "main".to_string());

    let dirty_files = Command::new(&git)
        .current_dir(&vault)
        .args(["status", "--porcelain"])
        .output()
        .ok()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter(|l| !l.trim().is_empty())
                .map(|l| l.to_string())
                .collect()
        })
        .unwrap_or_default();

    let commits = Command::new(&git)
        .current_dir(&vault)
        .args([
            "log",
            "-n",
            "25",
            "--pretty=format:%H%x1f%h%x1f%ai%x1f%an%x1f%s",
        ])
        .output()
        .ok()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter_map(|line| {
                    let parts: Vec<&str> = line.split('\x1f').collect();
                    if parts.len() == 5 {
                        Some(GitCommitItem {
                            hash: parts[0].to_string(),
                            short_hash: parts[1].to_string(),
                            date: parts[2].to_string(),
                            author: parts[3].to_string(),
                            message: parts[4].to_string(),
                        })
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    GitHistorianStatus {
        machine_role: cfg.machine_role.clone(),
        is_git_repo: true,
        branch,
        dirty_files,
        commits,
        auto_snapshot_enabled: cfg.auto_snapshot_enabled,
        auto_snapshot_interval_minutes: cfg.auto_snapshot_interval_minutes,
        launch_agent_installed,
        launch_agent_path: plist_path.to_string_lossy().to_string(),
    }
}

pub fn run_git_snapshot(
    cfg: &AppConfig,
    agent_tag: &str,
    summary: Option<&str>,
) -> Result<String> {
    if cfg.machine_role != MachineRole::PrimaryHistorian {
        anyhow::bail!(
            "Git snapshots are restricted to primary_historian machines (this node is secondary_node)"
        );
    }
    let vault = PathBuf::from(&cfg.vault_path);
    run_git_commit_if_dirty(&vault, agent_tag, summary)
}

pub(crate) fn run_git_commit_if_dirty(
    vault: &Path,
    agent_tag: &str,
    summary: Option<&str>,
) -> Result<String> {
    crate::vault::ensure_vault_ignore_rules(vault);
    let git = resolve_binary_abs("git")
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/usr/bin/git".to_string());

    if !vault.join(".git").exists() {
        Command::new(&git)
            .current_dir(vault)
            .args(["init", "-b", "main"])
            .status()?;
    }

    let status_out = Command::new(&git)
        .current_dir(vault)
        .args(["status", "--porcelain"])
        .output()?;
    let dirty = String::from_utf8_lossy(&status_out.stdout);
    if dirty.trim().is_empty() {
        return Ok("Vault working tree is already clean; nothing to commit.".to_string());
    }

    let add_status = Command::new(&git)
        .current_dir(vault)
        .args(["add", "-A"])
        .status()?;
    if !add_status.success() {
        anyhow::bail!("git add -A failed");
    }

    let msg_body = summary
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            format!(
                "automated vault snapshot ({})",
                chrono::Local::now().format("%Y-%m-%d %H:%M HKT")
            )
        });
    let commit_msg = format!("memory({agent_tag}): {msg_body}");

    let commit_out = Command::new(&git)
        .current_dir(vault)
        .args(["commit", "-m", &commit_msg])
        .output()?;
    if !commit_out.status.success() {
        let stderr = String::from_utf8_lossy(&commit_out.stderr);
        anyhow::bail!("git commit failed: {stderr}");
    }

    let head = Command::new(&git)
        .current_dir(&vault)
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| "HEAD".to_string());

    Ok(format!("Committed {head}: {commit_msg}"))
}

pub fn set_auto_snapshot(
    cfg: &mut AppConfig,
    enabled: bool,
    interval_minutes: u32,
) -> Result<GitHistorianStatus> {
    if cfg.machine_role != MachineRole::PrimaryHistorian && enabled {
        anyhow::bail!("Auto-snapshot LaunchAgent can only be enabled on primary_historian");
    }
    let interval = interval_minutes.max(5);
    cfg.auto_snapshot_enabled = enabled;
    cfg.auto_snapshot_interval_minutes = interval;
    save_config(cfg)?;

    let plist_path = launch_agent_plist_path();
    if let Some(parent) = plist_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let launchctl = "/bin/launchctl";
    // Always unload first if present
    if plist_path.is_file() {
        let _ = Command::new(launchctl)
            .args(["unload", "-w", &plist_path.to_string_lossy()])
            .output();
    }

    if enabled {
        let mut cli_candidates: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                cli_candidates.push(dir.join("memorydeck-cli"));
            }
        }
        cli_candidates.push(PathBuf::from(
            "/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-cli",
        ));
        cli_candidates.push(home_dir().join("Applications/MemoryDeck.app/Contents/MacOS/memorydeck-cli"));
        cli_candidates.push(home_dir().join(".memorydeck/bin/memorydeck-cli"));
        cli_candidates.push(PathBuf::from(&cfg.repo_path).join("src-tauri/target/release/memorydeck-cli"));

        let cli_bin = cli_candidates.into_iter().find(|p| p.is_file());
        let escaped_vault = cfg.vault_path.replace('\'', "'\\''");
        let fallback_sh = format!(
            "cd '{escaped_vault}' && /usr/bin/git add -A && (/usr/bin/git diff --cached --quiet || /usr/bin/git commit -m \"memory(historian): scheduled snapshot $(date '+%Y-%m-%d %H:%M')\")"
        );

        let program_args_xml = if let Some(bin) = cli_bin {
            format!(
                "    <string>{}</string>\n    <string>snapshot</string>\n    <string>--agent</string>\n    <string>historian</string>",
                bin.display()
            )
        } else {
            format!(
                "    <string>/bin/zsh</string>\n    <string>-lc</string>\n    <string>{}</string>",
                fallback_sh.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
            )
        };

        let log_dir = home_dir().join(".memorydeck/logs");
        fs::create_dir_all(&log_dir)?;
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.memorydeck.historian</string>
  <key>ProgramArguments</key>
  <array>
{program_args_xml}
  </array>
  <key>StartInterval</key>
  <integer>{}</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>{}</string>
  <key>StandardErrorPath</key>
  <string>{}</string>
</dict>
</plist>
"#,
            interval * 60,
            log_dir.join("historian.out.log").display(),
            log_dir.join("historian.err.log").display()
        );
        fs::write(&plist_path, plist)?;
        let _ = Command::new(launchctl)
            .args(["load", "-w", &plist_path.to_string_lossy()])
            .output();
    } else if plist_path.is_file() {
        let _ = fs::remove_file(&plist_path);
    }

    Ok(git_historian_status(cfg))
}

pub fn generate_bootstrap_secondary_script(_cfg: &AppConfig, manifest: &AgentsManifest) -> String {
    let server_id = &manifest.mcp_server.server_id;
    let project_name = &manifest.mcp_server.project_name;

    format!(
        r###"#!/usr/bin/env bash
# ==============================================================================
# MemoryDeck — Secondary Mac Bootstrap Script (MacBook / secondary_node)
# ==============================================================================
# Run this 1-command script on your secondary Mac AFTER Syncthing finishes
# syncing ~/agent_vault peer-to-peer from your primary_historian Mac mini.
#
# What it does (zero LLM tokens, 100% local, backup-first):
#   1. Configures ~/.memorydeck/config.json as role = "secondary_node" (no .git commits)
#   2. Initializes a machine-local SQLite MCP index in ~/.memorydeck/index/
#   3. Backs up existing agent configs to ~/.memorydeck/backups/<timestamp>/
#   4. Wires rules symlinks, per-skill symlinks, Hermes external_dirs + compact memory,
#      and surgical JSON/TOML/YAML MCP configs using absolute binary paths
# ==============================================================================
set -euo pipefail

VAULT="${{VAULT_PATH:-$HOME/agent_vault}}"
STATE="$HOME/.memorydeck"
INDEX_DIR="$STATE/index"
BACKUP_DIR="$STATE/backups/$(date +%Y%m%dT%H%M%S)_secondary_bootstrap"
HOST_SHORT="$(scutil --get LocalHostName 2>/dev/null || hostname -s)"

echo "▶ MemoryDeck Secondary Node Bootstrap"
echo "  Host:  $HOST_SHORT"
echo "  Vault: $VAULT"

if [ ! -d "$VAULT" ] || [ ! -f "$VAULT/registry/agents.manifest.yaml" ]; then
  echo "✗ Vault not found at $VAULT. Wait for Syncthing to finish syncing ~/agent_vault first."
  exit 1
fi

mkdir -p "$STATE/backups" "$INDEX_DIR" "$BACKUP_DIR"

# 1. Write machine-local MemoryDeck config (secondary_node — never runs git commits)
cat > "$STATE/config.json" <<EOF
{{
  "vault_path": "$VAULT",
  "repo_path": "$HOME/code/memorydeck",
  "machine_role": "secondary_node",
  "hostname": "$HOST_SHORT",
  "auto_snapshot_enabled": false,
  "auto_snapshot_interval_minutes": 30,
  "syncthing_url": "http://127.0.0.1:8384"
}}
EOF
echo "✓ Wrote $STATE/config.json (role: secondary_node)"

# 2. Resolve native Rust memorydeck-mcp binary (preferred) or uvx fallback
MCP_ABS=""
for candidate in \
  "/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-mcp" \
  "$HOME/.memorydeck/bin/memorydeck-mcp" \
  "$HOME/code/memorydeck/src-tauri/target/release/memorydeck-mcp"; do
  if [ -x "$candidate" ]; then
    MCP_ABS="$candidate"
    break
  fi
done

UVX_ABS=""
for candidate in "$HOME/.local/bin/uvx" "/opt/homebrew/bin/uvx" "/usr/local/bin/uvx" "$(command -v uvx 2>/dev/null || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then
    UVX_ABS="$candidate"
    break
  fi
done

if [ -n "$MCP_ABS" ]; then
  echo "✓ Found native Rust Hybrid MCP at $MCP_ABS (SQLite FTS5 + local Ollama RRF)"
elif [ -n "$UVX_ABS" ]; then
  echo "✓ Found uvx at $UVX_ABS — initializing isolated basic-memory index in $INDEX_DIR"
  cat > "$INDEX_DIR/config.json" <<EOF
{{
  "projects": {{
    "{project_name}": "$VAULT"
  }},
  "default_project": "{project_name}",
  "ensure_frontmatter_on_sync": false,
  "cloud_promo_opt_out": true,
  "auto_update": false,
  "log_level": "WARNING"
}}
EOF
else
  echo "⚠ Neither MemoryDeck.app nor uvx found yet. Drag MemoryDeck.app into /Applications for built-in Rust Hybrid MCP."
fi

# 3. If memorydeck-cli is already installed, delegate directly to the Rust adapter engine!
for cli in "/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-cli" "$HOME/.memorydeck/bin/memorydeck-cli" "$HOME/code/memorydeck/src-tauri/target/release/memorydeck-cli"; do
  if [ -x "$cli" ]; then
    echo "▶ Running native MemoryDeck adapter engine: $cli auto-sync"
    "$cli" auto-sync
    echo "✓ Secondary Mac wired via memorydeck-cli!"
    exit 0
  fi
done

# 4. Zero-dependency Python 3 surgical fallback wirer (matches MemoryDeck manifest semantics)
VAULT_ENV="$VAULT" MCP_ENV="$MCP_ABS" UVX_ENV="$UVX_ABS" INDEX_ENV="$INDEX_DIR" BACKUP_ENV="$BACKUP_DIR" python3 - <<'PY'
import json, os, re, shutil
from pathlib import Path

home = Path.home()
vault = Path(os.environ["VAULT_ENV"])
mcp_bin = os.environ["MCP_ENV"]
uvx = os.environ["UVX_ENV"]
index_dir = os.environ["INDEX_ENV"]
backup_dir = Path(os.environ["BACKUP_ENV"])

def backup(p: Path):
    if p.exists() or p.is_symlink():
        rel = p.relative_to(home) if str(p).startswith(str(home)) else Path(str(p).lstrip("/"))
        dst = backup_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        if p.is_symlink():
            (dst.with_suffix(dst.suffix + ".symlink")).write_text(os.readlink(p))
        elif p.is_file():
            shutil.copy2(p, dst)

def ensure_symlink(src: Path, dst: Path):
    if dst.is_symlink() and Path(os.readlink(dst)) == src:
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    backup(dst)
    if dst.is_symlink() or dst.is_file():
        dst.unlink()
    elif dst.is_dir():
        shutil.rmtree(dst)
    os.symlink(src, dst)

def merge_json(path: Path, root_key: str, entry: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = path.read_text() if path.exists() else ""
    data = json.loads(raw) if raw.strip() else {{}}
    if not isinstance(data.get(root_key), dict):
        data[root_key] = {{}}
    data[root_key]["{server_id}"] = entry
    backup(path)
    path.write_text(json.dumps(data, indent=2) + "\n")

skills = [d.name for d in (vault / "03_skills").iterdir() if d.is_dir() and (d / "SKILL.md").is_file()]
if mcp_bin:
    mcp_entry = {{
        "command": mcp_bin,
        "args": ["--vault", str(vault), "--index-dir", index_dir],
        "env": {{
            "MEMORYDECK_VAULT_PATH": str(vault),
            "MEMORYDECK_INDEX_DIR": index_dir,
            "MEMORYDECK_OLLAMA_URL": "http://127.0.0.1:11434",
            "MEMORYDECK_EMBED_MODEL": "nomic-embed-text",
        }},
    }}
elif uvx:
    mcp_entry = {{
        "command": uvx,
        "args": ["--from", "basic-memory", "basic-memory", "mcp", "--project", "{project_name}"],
        "env": {{
            "BASIC_MEMORY_CONFIG_DIR": index_dir,
            "BASIC_MEMORY_ENSURE_FRONTMATTER_ON_SYNC": "false",
            "BASIC_MEMORY_CLOUD_PROMO_OPT_OUT": "true",
            "BASIC_MEMORY_AUTO_UPDATE": "false",
        }},
    }}
else:
    mcp_entry = None

# Wire Codex if detected
if (home / ".codex").exists():
    ensure_symlink(vault / "AGENTS.md", home / ".codex/AGENTS.md")
    for sk in skills:
        ensure_symlink(vault / "03_skills" / sk, home / ".codex/skills" / sk)
    print("✓ Wired Codex rules & skills")

# Wire Antigravity / Gemini if detected
if (home / ".gemini").exists():
    ensure_symlink(vault / "AGENTS.md", home / ".gemini/AGENTS.md")
    ensure_symlink(vault / "AGENTS.md", home / ".gemini/config/AGENTS.md")
    for sk in skills:
        ensure_symlink(vault / "03_skills" / sk, home / ".gemini/config/skills" / sk)
        ensure_symlink(vault / "03_skills" / sk, home / ".agents/skills" / sk)
    if mcp_entry:
        merge_json(home / ".gemini/config/mcp_config.json", "mcpServers", mcp_entry)
        merge_json(home / ".gemini/antigravity/mcp_config.json", "mcpServers", mcp_entry)
    print("✓ Wired Google Antigravity rules, skills & MCP")

# Wire Claude Code if detected
if (home / ".claude").exists():
    ensure_symlink(vault / "AGENTS.md", home / ".claude/CLAUDE.md")
    for sk in skills:
        ensure_symlink(vault / "03_skills" / sk, home / ".claude/skills" / sk)
    if mcp_entry:
        merge_json(home / ".claude.json", "mcpServers", mcp_entry)
    print("✓ Wired Claude Code rules, skills & MCP")

# Wire Hermes compact memories if detected
if (home / ".hermes").exists():
    def extract_compact(md_text: str) -> str:
        m = re.search(r"##\s+Hermes Compact Summary\s*\n(.*?)(?=\n##\s+|\Z)", md_text, re.S)
        return m.group(1).strip() if m else md_text.strip()
    mem_c = extract_compact((vault / "MEMORY.md").read_text())
    usr_c = extract_compact((vault / "USER.md").read_text())
    (home / ".hermes/memories").mkdir(parents=True, exist_ok=True)
    if len(mem_c) <= 2200:
        backup(home / ".hermes/memories/MEMORY.md")
        (home / ".hermes/memories/MEMORY.md").write_text(mem_c + "\n")
    if len(usr_c) <= 1375:
        backup(home / ".hermes/memories/USER.md")
        (home / ".hermes/memories/USER.md").write_text(usr_c + "\n")
    print("✓ Wired Hermes compact MEMORY.md & USER.md (run MemoryDeck.app for YAML MCP/skills merge)")
PY

echo ""
echo "✅ Secondary Mac bootstrap complete! Backups stored in: $BACKUP_DIR"
echo "   Tip: Open /Applications/MemoryDeck.app to inspect live health & finish TOML/YAML merges."
"###
    )
}

pub fn export_bootstrap_secondary_script(
    cfg: &AppConfig,
    manifest: &AgentsManifest,
) -> Result<PathBuf> {
    let vault = PathBuf::from(&cfg.vault_path);
    let scripts_dir = vault.join("scripts");
    fs::create_dir_all(&scripts_dir)?;
    let out = scripts_dir.join("bootstrap_secondary_mac.sh");
    let script = generate_bootstrap_secondary_script(cfg, manifest);
    fs::write(&out, script)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&out)?.permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&out, perms)?;
    }
    Ok(out)
}
