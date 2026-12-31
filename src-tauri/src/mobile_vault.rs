//! Cross-platform Mobile Vault & Bidirectional Sync Engine.
//! Powers BOTH:
//!   1. Mac mini `/api/mobile/*` HTTPS endpoints inside `memorydeck-mcp` (for `/app` PWA & Native iOS sync)
//!   2. Native Tauri v2 iOS offline SQLite FTS5 vault (`Documents/vault`) + dirty-tracking & bundle apply
//! Zero external TLS crates: Native iOS performs HTTPS transport via WKWebView's Apple TLS 1.3 `fetch()`.

use anyhow::{Context, Result};
use chrono::Local;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

use crate::config::{detect_hostname, state_dir};
use crate::manifest::load_manifest;
use crate::mcp::{
    detect_ollama_status, find_backlinks, index_vault_hybrid_if_changed, search_vault_hybrid,
    write_structured_memory_note_with_meta, BacklinksReport, OllamaEmbeddingStatus, VaultSearchHit,
};
use crate::oauth::{random_hex, sha256};
use crate::vault::{
    compute_budget_metrics, delete_vault_note_with_backup_root, parse_frontmatter,
    scan_memory_notes, scan_skills, scan_sources, BudgetMetrics,
};

const READ_ROOT_FILES: &[&str] = &["MEMORY.md", "USER.md", "AGENTS.md", "04_progress/active_context.md"];
const WRITE_ROOT_FILES: &[&str] = &["MEMORY.md", "USER.md", "04_progress/active_context.md"];
const READ_PREFIXES: &[&str] = &["01_context/", "02_memory/", "03_skills/", "05_journals/", "06_sources/"];
const WRITE_PREFIXES: &[&str] = &["02_memory/", "05_journals/", "06_sources/"];

pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn file_mtime_unix(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Canonical SHA-256 hex digest over LF-normalized UTF-8 text (identical across macOS and iOS).
pub fn canonical_content_hash(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n");
    let digest = sha256(normalized.as_bytes());
    let mut s = String::with_capacity(64);
    for b in digest {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// Strict path-traversal and allowlist guard for mobile vault access.
pub fn validate_mobile_vault_path(vault: &Path, rel_path: &str, for_write: bool) -> Result<PathBuf> {
    let clean = rel_path.trim().trim_start_matches("./");
    if clean.is_empty() || clean.contains('\0') || clean.contains('\\') {
        anyhow::bail!("Invalid memory path");
    }
    if !clean.ends_with(".md") {
        anyhow::bail!("Only Markdown (.md) notes are accessible from mobile");
    }

    let rel = Path::new(clean);
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.starts_with('.') {
                    anyhow::bail!("Hidden paths are not accessible from mobile");
                }
            }
            _ => anyhow::bail!("Path traversal is not allowed"),
        }
    }

    let allowed = if for_write {
        WRITE_ROOT_FILES.contains(&clean) || WRITE_PREFIXES.iter().any(|p| clean.starts_with(p))
    } else {
        READ_ROOT_FILES.contains(&clean) || READ_PREFIXES.iter().any(|p| clean.starts_with(p))
    };
    if !allowed {
        anyhow::bail!("Path '{clean}' is outside the mobile memory allowlist");
    }

    let joined = vault.join(rel);
    if vault.exists() {
        let canon_vault = fs::canonicalize(vault).context("Failed to canonicalize memory root")?;
        if joined.exists() {
            let canon_target = fs::canonicalize(&joined).context("Failed to canonicalize target")?;
            if !canon_target.starts_with(&canon_vault) {
                anyhow::bail!("Symlink escape outside memory folder is not allowed");
            }
        } else {
            // Check nearest existing ancestor to guard against symlinked parent dirs
            let mut cur = joined.parent();
            while let Some(p) = cur {
                if p.exists() {
                    let canon_parent = fs::canonicalize(p).context("Failed to canonicalize parent")?;
                    if !canon_parent.starts_with(&canon_vault) {
                        anyhow::bail!("Parent symlink escapes memory root");
                    }
                    break;
                }
                cur = p.parent();
            }
        }
    }

    Ok(joined)
}

/// Atomic write via sibling `.tmp` file + rename (safe with Syncthing and macOS FSEvents).
pub fn atomic_write_text(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let fname = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "note.md".to_string());
    let tmp_name = format!(".{fname}.tmp.{}", random_hex(6));
    let tmp_path = path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(tmp_name);
    fs::write(&tmp_path, content)?;
    fs::rename(&tmp_path, path).or_else(|e| {
        let _ = fs::remove_file(&tmp_path);
        Err(e)
    })?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileNoteSummary {
    pub rel_path: String,
    pub title: String,
    pub folder: String, // "root" | "memory" | "source" | "skill" | "context"
    pub note_type: String,
    pub status: String,
    pub superseded_by: String,
    #[serde(default)]
    pub confidence: String,
    #[serde(default)]
    pub evidence: String,
    pub tags: Vec<String>,
    pub updated_at: String,
    pub mtime_unix: u64,
    pub content_hash: String,
    pub snippet: String,
    pub dirty: bool,
    pub is_conflict: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileDeviceSummary {
    pub device_name: String,
    pub role: String,
    pub platform: String,
    pub last_seen_at: String,
    pub notes_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileOAuthClientSummary {
    pub client_name: String,
    pub active_tokens: usize,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileSnapshot {
    pub server_time: u64,
    pub hostname: String,
    pub vault_ready: bool,
    pub engine: OllamaEmbeddingStatus,
    pub budgets: Option<BudgetMetrics>,
    pub notes: Vec<MobileNoteSummary>,
    pub devices: Vec<MobileDeviceSummary>,
    pub oauth_clients: Vec<MobileOAuthClientSummary>,
    pub dirty_count: usize,
    pub conflict_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileSearchResponse {
    pub mode: String,
    pub query: String,
    pub latency_ms: u64,
    pub hits: Vec<VaultSearchHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileNotePayload {
    pub rel_path: String,
    pub content: String,
    pub content_hash: String,
    pub mtime_unix: u64,
    pub writable: bool,
    pub backlinks: BacklinksReport,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileSaveRequest {
    pub mode: String, // "create" | "put"
    #[serde(default, alias = "note_type")]
    pub kind: String, // "fact" | "decision" | "lesson" | "source"
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub rel_path: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub expected_hash: Option<String>,
    #[serde(default)]
    pub on_conflict: Option<String>, // "reject" | "preserve_both"
    #[serde(default)]
    pub confidence: Option<String>,
    #[serde(default)]
    pub evidence: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileSaveOutcome {
    pub ok: bool,
    pub rel_path: String,
    pub content_hash: String,
    pub mtime_unix: u64,
    pub conflict: bool,
    pub conflict_rel_path: Option<String>,
    pub current_hash: Option<String>,
    pub current_content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleManifestEntry {
    pub rel_path: String,
    pub content_hash: String,
    pub mtime_unix: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BundleFileEntry {
    pub rel_path: String,
    pub content: String,
    pub content_hash: String,
    pub mtime_unix: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileBundle {
    pub server_time: u64,
    pub hostname: String,
    pub manifest: Vec<BundleManifestEntry>,
    pub files: Vec<BundleFileEntry>,
}

fn read_oauth_clients_summary(oauth_path: &Path) -> Vec<MobileOAuthClientSummary> {
    let Ok(raw) = fs::read_to_string(oauth_path) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    let now = now_unix();
    let clients = val.get("clients").and_then(|v| v.as_object());
    let tokens = val.get("tokens").and_then(|v| v.as_object());
    let mut by_name: HashMap<String, (usize, String)> = HashMap::new();
    if let Some(toks) = tokens {
        for tok in toks.values() {
            let exp = tok.get("expires_at").and_then(|v| v.as_u64()).unwrap_or(0);
            if exp <= now {
                continue;
            }
            let cid = tok.get("client_id").and_then(|v| v.as_str()).unwrap_or("");
            let scope = tok
                .get("scope")
                .and_then(|v| v.as_str())
                .unwrap_or("memory:read memory:write")
                .to_string();
            let cname = clients
                .and_then(|c| c.get(cid))
                .and_then(|c| c.get("client_name"))
                .and_then(|v| v.as_str())
                .unwrap_or(if cid.is_empty() { "Connected Client" } else { cid })
                .to_string();
            let entry = by_name.entry(cname).or_insert((0, scope));
            entry.0 += 1;
        }
    }
    let mut list: Vec<MobileOAuthClientSummary> = by_name
        .into_iter()
        .map(|(client_name, (active_tokens, scope))| MobileOAuthClientSummary {
            client_name,
            active_tokens,
            scope,
        })
        .collect();
    list.sort_by(|a, b| a.client_name.cmp(&b.client_name));
    list
}

fn read_linked_devices_summary(vault: &Path) -> Vec<MobileDeviceSummary> {
    let dir = vault.join("04_progress/devices");
    if !dir.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for ent in entries.flatten() {
            let p = ent.path();
            if p.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                    out.push(MobileDeviceSummary {
                        device_name: v
                            .get("display_name")
                            .or_else(|| v.get("device_name"))
                            .or_else(|| v.get("hostname"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("Mac")
                            .to_string(),
                        role: v
                            .get("machine_role")
                            .or_else(|| v.get("role"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("secondary_node")
                            .to_string(),
                        platform: v
                            .get("os_arch")
                            .or_else(|| v.get("platform"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("macos")
                            .to_string(),
                        last_seen_at: v
                            .get("last_seen_at")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string(),
                        notes_count: v
                            .get("vault_note_count")
                            .or_else(|| v.get("notes_count"))
                            .and_then(|x| x.as_u64())
                            .unwrap_or(0) as usize,
                    });
                }
            }
        }
    }
    out.sort_by(|a, b| b.last_seen_at.cmp(&a.last_seen_at));
    out
}

fn first_snippet(body: &str) -> String {
    body.lines()
        .map(|l| l.trim())
        .filter(|l| {
            !l.is_empty()
                && !l.starts_with('#')
                && !l.starts_with("---")
                && !l.starts_with("```")
                && !l.starts_with('|')
        })
        .take(2)
        .collect::<Vec<_>>()
        .join(" ")
        .replace("**", "")
        .replace("__", "")
        .replace("[[", "")
        .replace("]]", "")
        .chars()
        .take(160)
        .collect()
}

pub fn build_mobile_snapshot(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
    oauth_path: Option<&Path>,
    dirty_paths: &HashSet<String>,
) -> MobileSnapshot {
    let mut notes = Vec::new();
    let mut seen = HashSet::new();

    // 1. Root Context files
    for &rel in READ_ROOT_FILES {
        let full = vault.join(rel);
        if full.is_file() {
            if let Ok(raw) = fs::read_to_string(&full) {
                let (_, body) = parse_frontmatter(&raw);
                let title = rel
                    .rsplit('/')
                    .next()
                    .unwrap_or(rel)
                    .to_string();
                let mtime = file_mtime_unix(&full);
                notes.push(MobileNoteSummary {
                    rel_path: rel.to_string(),
                    title,
                    folder: "root".to_string(),
                    note_type: "root".to_string(),
                    status: "active".to_string(),
                    superseded_by: String::new(),
                    confidence: String::new(),
                    evidence: String::new(),
                    tags: vec!["root".to_string()],
                    updated_at: chrono::DateTime::<chrono::Utc>::from_timestamp(mtime as i64, 0)
                        .map(|dt| dt.with_timezone(&Local).to_rfc3339())
                        .unwrap_or_default(),
                    mtime_unix: mtime,
                    content_hash: canonical_content_hash(&raw),
                    snippet: first_snippet(&body),
                    dirty: dirty_paths.contains(rel),
                    is_conflict: false,
                });
                seen.insert(rel.to_string());
            }
        }
    }

    // 2. 02_memory/ distilled notes
    for n in scan_memory_notes(vault).unwrap_or_default() {
        if !seen.insert(n.rel_path.clone()) {
            continue;
        }
        let full = vault.join(&n.rel_path);
        let raw = fs::read_to_string(&full).unwrap_or_default();
        let mtime = file_mtime_unix(&full);
        let is_conflict = n.rel_path.contains(".sync-conflict-");
        notes.push(MobileNoteSummary {
            dirty: dirty_paths.contains(&n.rel_path),
            is_conflict,
            rel_path: n.rel_path,
            title: n.title,
            folder: "memory".to_string(),
            note_type: n.note_type,
            status: n.status,
            superseded_by: n.superseded_by,
            confidence: n.confidence,
            evidence: n.evidence,
            tags: n.tags,
            updated_at: n.updated_at,
            mtime_unix: mtime,
            content_hash: canonical_content_hash(&raw),
            snippet: n.snippet,
        });
    }

    // 3. 06_sources/ organized research library
    for s in scan_sources(vault).unwrap_or_default() {
        if !seen.insert(s.rel_path.clone()) {
            continue;
        }
        let full = vault.join(&s.rel_path);
        let raw = fs::read_to_string(&full).unwrap_or_default();
        let mtime = file_mtime_unix(&full);
        let is_conflict = s.rel_path.contains(".sync-conflict-");
        notes.push(MobileNoteSummary {
            dirty: dirty_paths.contains(&s.rel_path),
            is_conflict,
            rel_path: s.rel_path,
            title: s.title,
            folder: "source".to_string(),
            note_type: "source".to_string(),
            status: s.status,
            superseded_by: s.superseded_by,
            confidence: s.confidence,
            evidence: s.evidence,
            tags: s.tags,
            updated_at: s.updated_at,
            mtime_unix: mtime,
            content_hash: canonical_content_hash(&raw),
            snippet: s.snippet,
        });
    }

    // 4. 03_skills/ portable SKILL.md playbooks
    // Fall back to default manifest so Native iOS offline vaults (which only sync .md files)
    // still scan and display every synced 03_skills/*/SKILL.md playbook.
    let manifest_opt = load_manifest(vault).ok();
    let fallback_manifest = crate::manifest::default_open_source_manifest();
    let effective_manifest = manifest_opt.as_ref().unwrap_or(&fallback_manifest);
    for sk in scan_skills(vault, effective_manifest).unwrap_or_default() {
        if !seen.insert(sk.rel_path.clone()) {
            continue;
        }
        let full = vault.join(&sk.rel_path);
        let raw = fs::read_to_string(&full).unwrap_or_default();
        let mtime = file_mtime_unix(&full);
        notes.push(MobileNoteSummary {
            dirty: false,
            is_conflict: false,
            rel_path: sk.rel_path,
            title: sk.name,
            folder: "skill".to_string(),
            note_type: "skill".to_string(),
            status: if sk.validation.valid { "active" } else { "invalid" }.to_string(),
            superseded_by: String::new(),
            confidence: String::new(),
            evidence: String::new(),
            tags: vec!["skill".to_string()],
            updated_at: chrono::DateTime::<chrono::Utc>::from_timestamp(mtime as i64, 0)
                .map(|dt| dt.with_timezone(&Local).to_rfc3339())
                .unwrap_or_default(),
            mtime_unix: mtime,
            content_hash: canonical_content_hash(&raw),
            snippet: sk.description,
        });
    }

    // Also include 01_context/, 05_journals/, and any conflict copies inside 02_memory/ or 06_sources/
    for prefix in ["01_context", "02_memory", "05_journals", "06_sources"] {
        let dir = vault.join(prefix);
        if !dir.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&dir).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            let Ok(rel_os) = path.strip_prefix(vault) else {
                continue;
            };
            let rel = rel_os.to_string_lossy().replace('\\', "/");
            let fname_lower = path
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if seen.contains(&rel)
                || rel.contains("/templates/")
                || rel.starts_with("templates/")
                || fname_lower == "readme.md"
            {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(path) {
                let (fm_opt, body) = parse_frontmatter(&raw);
                let mtime = file_mtime_unix(path);
                let is_conflict = rel.contains(".sync-conflict-");
                let extracted_title = fm_opt
                    .as_ref()
                    .and_then(|fm| fm.get("title").and_then(|v| v.as_str()))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        body.lines()
                            .find_map(|l| l.trim().strip_prefix("# ").map(|h| h.trim().to_string()))
                            .filter(|s| !s.is_empty())
                    })
                    .unwrap_or_else(|| {
                        path.file_stem()
                            .map(|s| s.to_string_lossy().replace('_', " "))
                            .unwrap_or_else(|| rel.clone())
                    });
                let mut tags = Vec::new();
                if is_conflict {
                    tags.push("conflict".to_string());
                } else if prefix == "05_journals" {
                    // Surface agent/source segment (e.g. `05_journals/cloud/muse/...` -> `muse`) as a clean tag
                    let segs: Vec<&str> = rel.split('/').collect();
                    if segs.len() >= 4 && !segs[2].is_empty() {
                        tags.push(segs[2].to_string());
                    }
                }
                notes.push(MobileNoteSummary {
                    dirty: dirty_paths.contains(&rel),
                    is_conflict,
                    rel_path: rel.clone(),
                    title: extracted_title,
                    folder: if prefix == "06_sources" {
                        "source"
                    } else if prefix == "05_journals" {
                        "journal"
                    } else if prefix == "01_context" {
                        "context"
                    } else {
                        "memory"
                    }
                    .to_string(),
                    note_type: if prefix == "06_sources" {
                        "source"
                    } else if prefix == "05_journals" {
                        "journal"
                    } else if prefix == "01_context" {
                        "context"
                    } else {
                        "note"
                    }
                    .to_string(),
                    status: "active".to_string(),
                    superseded_by: String::new(),
                    confidence: String::new(),
                    evidence: String::new(),
                    tags,
                    updated_at: chrono::DateTime::<chrono::Utc>::from_timestamp(mtime as i64, 0)
                        .map(|dt| dt.with_timezone(&Local).to_rfc3339())
                        .unwrap_or_default(),
                    mtime_unix: mtime,
                    content_hash: canonical_content_hash(&raw),
                    snippet: first_snippet(&body),
                });
                seen.insert(rel);
            }
        }
    }

    notes.sort_by(|a, b| {
        b.mtime_unix
            .cmp(&a.mtime_unix)
            .then_with(|| a.rel_path.cmp(&b.rel_path))
    });

    let conflict_count = notes.iter().filter(|n| n.is_conflict).count();
    let dirty_count = dirty_paths.len();

    let mut engine = match (ollama_url, embed_model) {
        (Some(u), Some(m)) => detect_ollama_status(index_dir, u, m),
        _ => OllamaEmbeddingStatus {
            ollama_running: false,
            model_ready: false,
            active_model: None,
            preferred_model: "offline-fts5".to_string(),
            installed_models: Vec::new(),
            indexed_notes: notes.len(),
            indexed_vectors: 0,
        },
    };
    // Privacy: never expose full host Ollama model inventory to remote mobile clients
    engine.installed_models.clear();
    let budgets = manifest_opt
        .as_ref()
        .map(|m| compute_budget_metrics(vault, m));

    MobileSnapshot {
        server_time: now_unix(),
        hostname: detect_hostname(),
        vault_ready: vault.exists(),
        engine,
        budgets,
        notes,
        devices: read_linked_devices_summary(vault),
        oauth_clients: oauth_path
            .map(read_oauth_clients_summary)
            .unwrap_or_default(),
        dirty_count,
        conflict_count,
    }
}

pub fn search_mobile_vault(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
    query: &str,
    limit: usize,
    folder: Option<&str>,
    status: Option<&str>,
) -> Result<MobileSearchResponse> {
    let t0 = std::time::Instant::now();
    let clamped_k = limit.clamp(1, 30);
    let _ = index_vault_hybrid_if_changed(vault, index_dir, ollama_url, embed_model);
    let (mode, hits) = search_vault_hybrid(
        vault,
        index_dir,
        ollama_url,
        embed_model,
        query,
        clamped_k,
        folder,
        status,
    )?;
    Ok(MobileSearchResponse {
        mode,
        query: query.to_string(),
        latency_ms: t0.elapsed().as_millis() as u64,
        hits,
    })
}

pub fn read_mobile_note_with_backlinks(
    vault: &Path,
    rel_path: &str,
    backlinks: BacklinksReport,
) -> Result<MobileNotePayload> {
    let target = validate_mobile_vault_path(vault, rel_path, false)?;
    let content = fs::read_to_string(&target)
        .with_context(|| format!("Note not found: {rel_path}"))?;
    let writable = validate_mobile_vault_path(vault, rel_path, true).is_ok();
    Ok(MobileNotePayload {
        rel_path: rel_path.trim().trim_start_matches("./").to_string(),
        content_hash: canonical_content_hash(&content),
        mtime_unix: file_mtime_unix(&target),
        content,
        writable,
        backlinks,
    })
}

pub fn read_mobile_note(vault: &Path, rel_path: &str) -> Result<MobileNotePayload> {
    let bl = find_backlinks(vault, rel_path);
    read_mobile_note_with_backlinks(vault, rel_path, bl)
}

fn slugify_title(raw: &str) -> String {
    let s: String = raw
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let collapsed: String = s
        .split('-')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let trimmed: String = collapsed.chars().take(60).collect();
    if trimmed.is_empty() {
        format!("note-{}", Local::now().format("%Y%m%d-%H%M%S"))
    } else {
        trimmed
    }
}

fn refresh_frontmatter_updated_at(raw: &str) -> String {
    let trimmed = raw.trim_start_matches('\u{feff}');
    if !trimmed.starts_with("---\n") && !trimmed.starts_with("---\r\n") {
        return raw.to_string();
    }
    let after_open = if let Some(r) = trimmed.strip_prefix("---\r\n") {
        r
    } else if let Some(r) = trimmed.strip_prefix("---\n") {
        r
    } else {
        return raw.to_string();
    };
    let Some(close_idx) = after_open.find("\n---") else {
        return raw.to_string();
    };
    let fm = &after_open[..close_idx];
    let rest = &after_open[close_idx..];
    let now = Local::now().to_rfc3339();
    let mut replaced = false;
    let new_fm: String = fm
        .lines()
        .map(|line| {
            if line.starts_with("updated_at:") {
                replaced = true;
                format!("updated_at: \"{now}\"")
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    if replaced {
        format!("---\n{new_fm}{rest}")
    } else {
        raw.to_string()
    }
}

pub fn save_mobile_note(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
    req: &MobileSaveRequest,
    agent_tag: &str,
) -> Result<MobileSaveOutcome> {
    if req.mode == "create" {
        let kind = match req.kind.trim().to_lowercase().as_str() {
            "decision" => "decision",
            "lesson" => "lesson",
            "source" => "source",
            _ => "fact",
        };
        let title = if req.title.trim().is_empty() {
            "Untitled Note".to_string()
        } else {
            req.title.trim().to_string()
        };
        let base_slug = if req.slug.trim().is_empty() {
            slugify_title(&title)
        } else {
            slugify_title(&req.slug)
        };
        // Never overwrite an existing note on mobile create: deduplicate slug cleanly
        let target_dir = match kind {
            "decision" => vault.join("02_memory/decisions"),
            "fact" => vault.join("02_memory/facts"),
            "source" => vault.join("06_sources"),
            _ => vault.join("02_memory/lessons"),
        };
        let mut slug = base_slug.clone();
        if target_dir.join(format!("{slug}.md")).exists() {
            for n in 2..=999 {
                let cand = format!("{base_slug}-{n}");
                if !target_dir.join(format!("{cand}.md")).exists() {
                    slug = cand;
                    break;
                }
            }
            if target_dir.join(format!("{slug}.md")).exists() {
                slug = format!("{base_slug}-{}", random_hex(3));
            }
        }
        let rel_path = write_structured_memory_note_with_meta(
            vault,
            kind,
            &slug,
            &title,
            &req.body,
            agent_tag,
            &req.tags,
            None,
            req.confidence.as_deref(),
            req.evidence.as_deref(),
        )?;
        let full = vault.join(&rel_path);
        let written = fs::read_to_string(&full).unwrap_or_default();
        let _ = index_vault_hybrid_if_changed(vault, index_dir, ollama_url, embed_model);
        return Ok(MobileSaveOutcome {
            ok: true,
            rel_path,
            content_hash: canonical_content_hash(&written),
            mtime_unix: file_mtime_unix(&full),
            conflict: false,
            conflict_rel_path: None,
            current_hash: None,
            current_content: None,
        });
    }

    // mode == "put" (update or create explicit path with strict conflict detection)
    let target = validate_mobile_vault_path(vault, &req.rel_path, true)?;
    let clean_rel = req.rel_path.trim().trim_start_matches("./").to_string();
    let on_conflict = req.on_conflict.as_deref().unwrap_or("reject");
    let content_to_write = refresh_frontmatter_updated_at(&req.content);

    if target.is_file() {
        let existing = fs::read_to_string(&target).unwrap_or_default();
        let existing_hash = canonical_content_hash(&existing);
        // expected_hash == Some("") means client created this note offline expecting no Mac file yet!
        if let Some(ref expected) = req.expected_hash {
            if expected != &existing_hash {
                // Incoming content already identical to disk? Treat as clean no-op
                if canonical_content_hash(&req.content) == existing_hash {
                    return Ok(MobileSaveOutcome {
                        ok: true,
                        rel_path: clean_rel,
                        content_hash: existing_hash,
                        mtime_unix: file_mtime_unix(&target),
                        conflict: false,
                        conflict_rel_path: None,
                        current_hash: None,
                        current_content: None,
                    });
                }
                if on_conflict == "preserve_both" {
                    let ts = Local::now().format("%Y%m%d-%H%M%S");
                    let stem = target
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_else(|| "note".to_string());
                    let conflict_name = format!("{stem}.sync-conflict-{ts}-ios.md");
                    let conflict_rel = match Path::new(&clean_rel).parent() {
                        Some(p) if !p.as_os_str().is_empty() => {
                            format!("{}/{conflict_name}", p.to_string_lossy().replace('\\', "/"))
                        }
                        _ => conflict_name,
                    };
                    let conflict_full = validate_mobile_vault_path(vault, &conflict_rel, true)?;
                    atomic_write_text(&conflict_full, &content_to_write)?;
                    let _ = index_vault_hybrid_if_changed(vault, index_dir, ollama_url, embed_model);
                    return Ok(MobileSaveOutcome {
                        ok: true,
                        rel_path: clean_rel,
                        content_hash: existing_hash,
                        mtime_unix: file_mtime_unix(&target),
                        conflict: true,
                        conflict_rel_path: Some(conflict_rel),
                        current_hash: None,
                        current_content: None,
                    });
                } else {
                    return Ok(MobileSaveOutcome {
                        ok: false,
                        rel_path: clean_rel,
                        content_hash: existing_hash.clone(),
                        mtime_unix: file_mtime_unix(&target),
                        conflict: true,
                        conflict_rel_path: None,
                        current_hash: Some(existing_hash),
                        current_content: Some(existing),
                    });
                }
            }
        }
    }

    atomic_write_text(&target, &content_to_write)?;
    let _ = index_vault_hybrid_if_changed(vault, index_dir, ollama_url, embed_model);
    Ok(MobileSaveOutcome {
        ok: true,
        rel_path: clean_rel,
        content_hash: canonical_content_hash(&content_to_write),
        mtime_unix: file_mtime_unix(&target),
        conflict: false,
        conflict_rel_path: None,
        current_hash: None,
        current_content: None,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileDeleteOutcome {
    pub ok: bool,
    pub rel_path: String,
    pub backup_id: String,
}

/// Delete a mobile-writable note (`02_memory/` excluding templates, or `06_sources/`)
/// after taking a timestamped backup, then refresh local SQLite FTS5 & sync metadata.
pub fn delete_mobile_note(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
    rel_path: &str,
) -> Result<MobileDeleteOutcome> {
    delete_mobile_note_with_backup_root(
        vault,
        index_dir,
        ollama_url,
        embed_model,
        rel_path,
        &crate::config::backups_root(),
    )
}

pub fn delete_mobile_note_with_backup_root(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
    rel_path: &str,
    backup_root: &Path,
) -> Result<MobileDeleteOutcome> {
    let clean_rel = rel_path.trim().trim_start_matches("./").to_string();
    let allowed = (clean_rel.starts_with("02_memory/")
        && !clean_rel.starts_with("02_memory/templates/"))
        || clean_rel.starts_with("05_journals/")
        || clean_rel.starts_with("06_sources/");
    if !allowed {
        anyhow::bail!("Only memory notes, journals, and reference sources can be deleted");
    }
    let backup_id = delete_vault_note_with_backup_root(vault, &clean_rel, backup_root)?;
    if let Ok(conn) = open_sync_meta_db(index_dir) {
        let _ = conn.execute(
            "DELETE FROM mobile_sync_meta WHERE rel_path = ?1",
            params![&clean_rel],
        );
    }
    let _ = index_vault_hybrid_if_changed(vault, index_dir, ollama_url, embed_model);
    Ok(MobileDeleteOutcome {
        ok: true,
        rel_path: clean_rel,
        backup_id,
    })
}

/// Collect all syncable vault Markdown files for Native iOS offline pull (`?since=<unix_ts>`).
pub fn build_mobile_bundle(vault: &Path, since_unix: u64) -> MobileBundle {
    let mut manifest = Vec::new();
    let mut files = Vec::new();
    let mut seen = HashSet::new();

    let mut consider = |rel: String, full: &Path| {
        if !full.is_file() || !seen.insert(rel.clone()) {
            return;
        }
        if validate_mobile_vault_path(vault, &rel, false).is_err() {
            return;
        }
        let mtime = file_mtime_unix(full);
        let Ok(raw) = fs::read_to_string(full) else {
            return;
        };
        let hash = canonical_content_hash(&raw);
        manifest.push(BundleManifestEntry {
            rel_path: rel.clone(),
            content_hash: hash.clone(),
            mtime_unix: mtime,
        });
        if since_unix == 0 || mtime >= since_unix {
            files.push(BundleFileEntry {
                rel_path: rel,
                content: raw,
                content_hash: hash,
                mtime_unix: mtime,
            });
        }
    };

    for &root in READ_ROOT_FILES {
        consider(root.to_string(), &vault.join(root));
    }

    for prefix in ["01_context", "02_memory", "03_skills", "05_journals", "06_sources"] {
        let dir = vault.join(prefix);
        if !dir.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&dir).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            if let Ok(rel_os) = p.strip_prefix(vault) {
                let rel = rel_os.to_string_lossy().replace('\\', "/");
                consider(rel, p);
            }
        }
    }

    manifest.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

    MobileBundle {
        server_time: now_unix(),
        hostname: detect_hostname(),
        manifest,
        files,
    }
}

// ============================================================================
// NATIVE iOS OFFLINE SYNC STATE (`mobile_sync.json` + SQLite `mobile_sync_meta`)
// ============================================================================

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IosSyncConfig {
    pub server_url: String,
    pub bearer_token: String,
    pub linked_mac_name: String,
    pub last_sync_server_time: u64,
    pub last_sync_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IosDirtyNote {
    pub rel_path: String,
    pub base_hash: String,
    pub local_hash: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IosApplyBundleReport {
    pub files_written: usize,
    pub files_removed: usize,
    pub total_indexed: usize,
    pub index_ms: u64,
    pub server_time: u64,
}

fn ios_sync_config_path() -> PathBuf {
    state_dir().join("mobile_sync.json")
}

pub fn load_ios_sync_config() -> IosSyncConfig {
    fs::read_to_string(ios_sync_config_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_ios_sync_config(cfg: &IosSyncConfig) -> Result<()> {
    let path = ios_sync_config_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(cfg)?;
    fs::write(&path, json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn open_sync_meta_db(index_dir: &Path) -> Result<Connection> {
    fs::create_dir_all(index_dir)?;
    let conn = Connection::open(index_dir.join("memorydeck_fts5.db"))?;
    conn.busy_timeout(Duration::from_millis(2500))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS mobile_sync_meta (
            rel_path TEXT PRIMARY KEY,
            base_hash TEXT NOT NULL,
            local_hash TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 0
        );",
    )?;
    Ok(conn)
}

pub fn ios_dirty_paths(index_dir: &Path) -> HashSet<String> {
    let Ok(conn) = open_sync_meta_db(index_dir) else {
        return HashSet::new();
    };
    let mut set = HashSet::new();
    if let Ok(mut stmt) = conn.prepare("SELECT rel_path FROM mobile_sync_meta WHERE dirty = 1") {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for r in rows.flatten() {
                set.insert(r);
            }
        }
    }
    set
}

pub fn ios_mark_local_dirty(index_dir: &Path, rel_path: &str, new_hash: &str) -> Result<()> {
    let conn = open_sync_meta_db(index_dir)?;
    let existing_base: Option<String> = conn
        .query_row(
            "SELECT base_hash FROM mobile_sync_meta WHERE rel_path = ?1",
            params![rel_path],
            |r| r.get(0),
        )
        .ok();
    let base = existing_base.unwrap_or_default();
    conn.execute(
        "INSERT INTO mobile_sync_meta (rel_path, base_hash, local_hash, dirty)
         VALUES (?1, ?2, ?3, 1)
         ON CONFLICT(rel_path) DO UPDATE SET local_hash = excluded.local_hash, dirty = 1",
        params![rel_path, base, new_hash],
    )?;
    Ok(())
}

pub fn ios_list_dirty_notes(vault: &Path, index_dir: &Path) -> Result<Vec<IosDirtyNote>> {
    let conn = open_sync_meta_db(index_dir)?;
    let mut stmt = conn.prepare(
        "SELECT rel_path, base_hash, local_hash FROM mobile_sync_meta WHERE dirty = 1 ORDER BY rel_path",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        let (rel_path, base_hash, local_hash) = row;
        if let Ok(full) = validate_mobile_vault_path(vault, &rel_path, true) {
            if let Ok(content) = fs::read_to_string(&full) {
                out.push(IosDirtyNote {
                    rel_path,
                    base_hash,
                    local_hash,
                    content,
                });
            }
        }
    }
    Ok(out)
}

pub fn ios_mark_pushed(
    index_dir: &Path,
    rel_path: &str,
    pushed_local_hash: &str,
    server_hash: &str,
) -> Result<()> {
    let conn = open_sync_meta_db(index_dir)?;
    // Race-safe clear: only mark dirty=0 if user didn't save a newer local edit while push was in flight!
    conn.execute(
        "INSERT INTO mobile_sync_meta (rel_path, base_hash, local_hash, dirty)
         VALUES (?1, ?2, ?2, 0)
         ON CONFLICT(rel_path) DO UPDATE SET
           base_hash = excluded.base_hash,
           dirty = CASE WHEN mobile_sync_meta.local_hash = ?3 THEN 0 ELSE 1 END",
        params![rel_path, server_hash, pushed_local_hash],
    )?;
    Ok(())
}

/// Compare Mac's manifest against local iOS disk hashes and return paths missing or mismatched
/// (catches Syncthing peer files and conflict winners whose mtime < since_unix).
pub fn ios_find_missing_manifest_paths(
    vault: &Path,
    index_dir: &Path,
    manifest: &[BundleManifestEntry],
    already_bundled: &HashSet<String>,
) -> Vec<String> {
    let dirty = ios_dirty_paths(index_dir);
    let mut missing = Vec::new();
    for entry in manifest {
        if dirty.contains(&entry.rel_path) || already_bundled.contains(&entry.rel_path) {
            continue;
        }
        let Ok(target) = validate_mobile_vault_path(vault, &entry.rel_path, false) else {
            continue;
        };
        let local_matches = fs::read_to_string(&target)
            .map(|raw| canonical_content_hash(&raw) == entry.content_hash)
            .unwrap_or(false);
        if !local_matches {
            missing.push(entry.rel_path.clone());
        }
    }
    missing
}

/// Apply a pulled Mac bundle into the local iOS offline vault, prune deleted non-dirty files,
/// and rebuild the on-device SQLite FTS5 index in one pass.
pub fn ios_apply_remote_bundle(
    vault: &Path,
    index_dir: &Path,
    bundle: &MobileBundle,
) -> Result<IosApplyBundleReport> {
    fs::create_dir_all(vault)?;
    let dirty = ios_dirty_paths(index_dir);
    let conn = open_sync_meta_db(index_dir)?;

    let mut files_written = 0usize;
    for f in &bundle.files {
        if dirty.contains(&f.rel_path) {
            continue;
        }
        if let Ok(target) = validate_mobile_vault_path(vault, &f.rel_path, false) {
            let needs_write = match fs::read_to_string(&target) {
                Ok(existing) => canonical_content_hash(&existing) != f.content_hash,
                Err(_) => true,
            };
            if needs_write {
                atomic_write_text(&target, &f.content)?;
                files_written += 1;
            }
            let _ = conn.execute(
                "INSERT INTO mobile_sync_meta (rel_path, base_hash, local_hash, dirty)
                 VALUES (?1, ?2, ?2, 0)
                 ON CONFLICT(rel_path) DO UPDATE SET base_hash = excluded.base_hash, local_hash = excluded.local_hash, dirty = 0",
                params![f.rel_path, f.content_hash],
            );
        }
    }

    // Prune local tracked non-dirty files that no longer exist in the Mac manifest
    let manifest_set: HashSet<&str> = bundle
        .manifest
        .iter()
        .map(|m| m.rel_path.as_str())
        .collect();
    let mut tracked = Vec::new();
    if let Ok(mut stmt) = conn.prepare("SELECT rel_path FROM mobile_sync_meta WHERE dirty = 0") {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for r in rows.flatten() {
                tracked.push(r);
            }
        }
    }
    let mut files_removed = 0usize;
    for rel in tracked {
        if !manifest_set.contains(rel.as_str()) {
            if let Ok(target) = validate_mobile_vault_path(vault, &rel, false) {
                if target.is_file() && fs::remove_file(&target).is_ok() {
                    files_removed += 1;
                }
            }
            let _ = conn.execute("DELETE FROM mobile_sync_meta WHERE rel_path = ?1", params![rel]);
        }
    }

    let t0 = std::time::Instant::now();
    let stats = index_vault_hybrid_if_changed(vault, index_dir, None, None)?;
    let index_ms = t0.elapsed().as_millis() as u64;

    let mut cfg = load_ios_sync_config();
    cfg.last_sync_server_time = bundle.server_time;
    cfg.last_sync_at = Local::now().to_rfc3339();
    if !bundle.hostname.is_empty() {
        cfg.linked_mac_name = bundle.hostname.clone();
    }
    let _ = save_ios_sync_config(&cfg);

    Ok(IosApplyBundleReport {
        files_written,
        files_removed,
        total_indexed: stats.total_notes,
        index_ms,
        server_time: bundle.server_time,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_mobile_path_validation_blocks_traversal_and_secrets() {
        let dir = TempDir::new().unwrap();
        let v = dir.path();
        assert!(validate_mobile_vault_path(v, "../secret.md", false).is_err());
        assert!(validate_mobile_vault_path(v, ".git/config.md", false).is_err());
        assert!(validate_mobile_vault_path(v, "registry/agents.manifest.yaml", false).is_err());
        assert!(validate_mobile_vault_path(v, "04_progress/devices/mac.json", false).is_err());
        assert!(validate_mobile_vault_path(v, "03_skills/demo/SKILL.md", true).is_err());
        assert!(validate_mobile_vault_path(v, "03_skills/demo/SKILL.md", false).is_ok());
        assert!(validate_mobile_vault_path(v, "02_memory/facts/test.md", true).is_ok());
        assert!(validate_mobile_vault_path(v, "06_sources/paper.md", true).is_ok());
    }

    #[test]
    fn test_mobile_save_conflict_reject_and_preserve_both() {
        let dir = TempDir::new().unwrap();
        let vault = dir.path().join("vault");
        let idx = dir.path().join("idx");
        fs::create_dir_all(vault.join("02_memory/facts")).unwrap();
        let p = vault.join("02_memory/facts/demo.md");
        fs::write(&p, "# Demo\nMac version").unwrap();

        // Reject conflict when expected_hash mismatches
        let res = save_mobile_note(
            &vault,
            &idx,
            None,
            None,
            &MobileSaveRequest {
                mode: "put".into(),
                kind: String::new(),
                title: String::new(),
                slug: String::new(),
                body: String::new(),
                tags: vec![],
                rel_path: "02_memory/facts/demo.md".into(),
                content: "# Demo\niPhone offline edit".into(),
                expected_hash: Some("stale_hash".into()),
                on_conflict: Some("reject".into()),
                confidence: None,
                evidence: None,
            },
            "ios",
        )
        .unwrap();
        assert!(!res.ok);
        assert!(res.conflict);
        assert_eq!(fs::read_to_string(&p).unwrap(), "# Demo\nMac version");

        // Preserve both writes a sibling *.sync-conflict-*-ios.md without clobbering Mac file
        let res2 = save_mobile_note(
            &vault,
            &idx,
            None,
            None,
            &MobileSaveRequest {
                mode: "put".into(),
                kind: String::new(),
                title: String::new(),
                slug: String::new(),
                body: String::new(),
                tags: vec![],
                rel_path: "02_memory/facts/demo.md".into(),
                content: "# Demo\niPhone offline edit".into(),
                expected_hash: Some("stale_hash".into()),
                on_conflict: Some("preserve_both".into()),
                confidence: None,
                evidence: None,
            },
            "ios",
        )
        .unwrap();
        assert!(res2.ok);
        assert!(res2.conflict);
        let conflict_rel = res2.conflict_rel_path.expect("expected conflict sibling");
        assert!(conflict_rel.contains(".sync-conflict-"));
        assert!(conflict_rel.ends_with("-ios.md"));
        assert_eq!(fs::read_to_string(&p).unwrap(), "# Demo\nMac version");
        assert_eq!(
            fs::read_to_string(vault.join(&conflict_rel)).unwrap(),
            "# Demo\niPhone offline edit"
        );
    }

    #[test]
    fn test_mobile_bundle_and_offline_ios_apply() {
        let dir = TempDir::new().unwrap();
        let mac_vault = dir.path().join("mac_vault");
        let ios_vault = dir.path().join("ios_vault");
        let ios_idx = dir.path().join("ios_idx");
        fs::create_dir_all(mac_vault.join("06_sources")).unwrap();
        fs::create_dir_all(mac_vault.join("05_journals/cloud/muse")).unwrap();
        fs::create_dir_all(mac_vault.join("03_skills/memorydeck-source-ingest")).unwrap();
        fs::write(
            mac_vault.join("06_sources/attention.md"),
            "---\ntitle: \"Attention Is All You Need\"\ntype: \"source\"\ntags: [paper]\n---\n\n# Attention\nTransformer self-attention mechanism.\n",
        )
        .unwrap();
        fs::write(
            mac_vault.join("05_journals/cloud/muse/2026_12_31_daily-sync.md"),
            "# Daily Sync Journal\nChecked mobile workflow and verified quick capture.\n",
        )
        .unwrap();
        fs::write(
            mac_vault.join("03_skills/memorydeck-source-ingest/SKILL.md"),
            "---\nname: memorydeck-source-ingest\ndescription: \"Ingest raw sources via MemoryDeck MCP.\"\n---\n\n# Source Ingest\nUse memorydeck_write.\n",
        )
        .unwrap();

        let bundle = build_mobile_bundle(&mac_vault, 0);
        assert_eq!(bundle.files.len(), 3);
        let rep = ios_apply_remote_bundle(&ios_vault, &ios_idx, &bundle).unwrap();
        assert_eq!(rep.files_written, 3);
        assert!(rep.total_indexed >= 3);

        // Regression test: Native iOS offline vault has no registry/agents.manifest.yaml yet must still list & read synced skills & journals
        let snap = build_mobile_snapshot(&ios_vault, &ios_idx, None, None, None, &HashSet::new());
        let synced_skill = snap
            .notes
            .iter()
            .find(|n| n.folder == "skill" && n.rel_path == "03_skills/memorydeck-source-ingest/SKILL.md")
            .expect("expected 03_skills playbook in offline iOS snapshot without manifest");
        assert_eq!(synced_skill.title, "memorydeck-source-ingest");
        let synced_journal = snap
            .notes
            .iter()
            .find(|n| n.folder == "journal" && n.rel_path == "05_journals/cloud/muse/2026_12_31_daily-sync.md")
            .expect("expected 05_journals entry in mobile snapshot");
        assert_eq!(synced_journal.title, "Daily Sync Journal");
        assert!(synced_journal.tags.contains(&"muse".to_string()));
        let skill_payload = read_mobile_note(&ios_vault, "03_skills/memorydeck-source-ingest/SKILL.md").unwrap();
        assert!(skill_payload.content.contains("Use memorydeck_write."));

        let search = search_mobile_vault(&ios_vault, &ios_idx, None, None, "transformer", 5, None, None).unwrap();
        assert_eq!(search.hits.len(), 1);
        assert_eq!(search.hits[0].rel_path, "06_sources/attention.md");

        // Deleting from mobile creates backup, removes file, and clears FTS5 hits immediately (sources & journals)
        let backups = dir.path().join("backups");
        assert!(delete_mobile_note_with_backup_root(&ios_vault, &ios_idx, None, None, "MEMORY.md", &backups).is_err());
        let del = delete_mobile_note_with_backup_root(&ios_vault, &ios_idx, None, None, "06_sources/attention.md", &backups).unwrap();
        assert!(del.ok);
        assert!(!ios_vault.join("06_sources/attention.md").exists());
        let del_journal = delete_mobile_note_with_backup_root(
            &ios_vault,
            &ios_idx,
            None,
            None,
            "05_journals/cloud/muse/2026_12_31_daily-sync.md",
            &backups,
        )
        .unwrap();
        assert!(del_journal.ok);
        assert!(!ios_vault.join("05_journals/cloud/muse/2026_12_31_daily-sync.md").exists());
        let search2 = search_mobile_vault(&ios_vault, &ios_idx, None, None, "transformer", 5, None, None).unwrap();
        assert!(search2.hits.is_empty());
    }
}
