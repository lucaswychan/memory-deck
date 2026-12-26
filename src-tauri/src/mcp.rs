use anyhow::{Context, Result};
use chrono::Local;
use regex::Regex;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use walkdir::WalkDir;

use crate::config::{detect_hostname, expand_path, resolve_binary_abs, state_dir};
use crate::manifest::McpServerSpec;
use crate::vault::parse_frontmatter;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedMcpSpec {
    pub engine_active: String,
    pub server_id: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub index_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OllamaEmbeddingStatus {
    pub ollama_running: bool,
    pub model_ready: bool,
    pub active_model: Option<String>,
    pub preferred_model: String,
    pub installed_models: Vec<String>,
    pub indexed_notes: usize,
    pub indexed_vectors: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpHealthReport {
    pub reachable: bool,
    pub engine_active: String,
    pub command: String,
    pub args: Vec<String>,
    pub index_dir: String,
    pub index_outside_vault: bool,
    pub tool_count: usize,
    pub tools: Vec<String>,
    pub latency_ms: u64,
    pub message: String,
    pub hybrid_status: OllamaEmbeddingStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSearchHit {
    pub rel_path: String,
    pub title: String,
    pub snippet: String,
    pub score: f64,
    pub match_mode: String, // "hybrid" | "fts5" | "semantic"
    pub semantic_sim: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpSearchResponse {
    pub engine_used: String,
    pub search_mode: String,
    pub query: String,
    pub latency_ms: u64,
    pub raw_mcp_output: Option<String>,
    pub hits: Vec<VaultSearchHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HybridIndexStats {
    pub total_notes: usize,
    pub embedded_now: usize,
    pub total_vectors: usize,
    pub active_embedding_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub rel_path: String,
    pub label: String,
    pub category: String, // "root" | "context" | "decision" | "fact" | "lesson" | "skill" | "journal" | "claim"
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub kind: String, // "wikilink" | "supersedes"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnowledgeGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BacklinksReport {
    pub rel_path: String,
    pub outgoing: Vec<String>,
    pub incoming: Vec<String>,
    pub superseded_by: Option<String>,
    pub supersedes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrokenLink {
    pub source_rel: String,
    pub target_raw: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultHealthReport {
    pub broken_links: Vec<BrokenLink>,
    pub orphan_notes: Vec<String>,
    pub invalid_skills: Vec<String>,
    pub stale_claims: Vec<String>,
    pub total_issues: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpEventRecord {
    pub ts: i64,
    pub tool: String,
    pub mode: String,
    pub target: String,
    pub hits: usize,
    pub latency_ms: u64,
    pub chars_returned: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct McpTelemetrySummary {
    pub total_calls: usize,
    pub avg_latency_ms: u64,
    pub total_chars_returned: usize,
    pub recent: Vec<McpEventRecord>,
}

static INDEX_DIRTY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

pub fn mark_index_dirty() {
    INDEX_DIRTY.store(true, std::sync::atomic::Ordering::Relaxed);
}

fn consume_index_dirty() -> bool {
    INDEX_DIRTY.swap(false, std::sync::atomic::Ordering::Relaxed)
}

fn fnv1a_hex(data: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in data.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn vec_to_blob(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn blob_to_vec(blob: &[u8]) -> Vec<f32> {
    blob.chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

fn normalize_l2(v: &[f32]) -> Vec<f32> {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm <= 1e-12 {
        return v.to_vec();
    }
    v.iter().map(|x| x / norm).collect()
}

fn dot_product(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

/// Locate our built-in `memorydeck-mcp` binary for native zero-dependency Rust Hybrid MCP.
pub fn resolve_builtin_mcp_binary(repo_path: Option<&Path>) -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("memorydeck-mcp");
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    let app_bin = PathBuf::from("/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-mcp");
    if app_bin.is_file() {
        return Some(app_bin);
    }
    if let Some(repo) = repo_path {
        for sub in [
            "src-tauri/target/release/memorydeck-mcp",
            "src-tauri/target/debug/memorydeck-mcp",
        ] {
            let candidate = repo.join(sub);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let state_bin = state_dir().join("bin").join("memorydeck-mcp");
    if state_bin.is_file() {
        return Some(state_bin);
    }
    resolve_binary_abs("memorydeck-mcp")
}

pub fn resolve_mcp_command(
    vault_path: &Path,
    repo_path: Option<&Path>,
    spec: &McpServerSpec,
) -> Result<ResolvedMcpSpec> {
    let index_dir = expand_path(&spec.index_dir, Some(vault_path));
    let index_dir_str = index_dir.to_string_lossy().to_string();

    if spec.engine == "basic-memory" {
        let uvx_abs = spec
            .uvx_path
            .as_deref()
            .and_then(resolve_binary_abs)
            .or_else(|| resolve_binary_abs("uvx"));

        if let Some(uvx_bin) = uvx_abs {
            let mut env = spec.extra_env.clone();
            env.insert("BASIC_MEMORY_CONFIG_DIR".to_string(), index_dir_str.clone());
            env.entry("BASIC_MEMORY_ENSURE_FRONTMATTER_ON_SYNC".to_string())
                .or_insert_with(|| "false".to_string());
            env.entry("BASIC_MEMORY_CLOUD_PROMO_OPT_OUT".to_string())
                .or_insert_with(|| "true".to_string());
            env.entry("BASIC_MEMORY_AUTO_UPDATE".to_string())
                .or_insert_with(|| "false".to_string());

            return Ok(ResolvedMcpSpec {
                engine_active: "basic-memory".to_string(),
                server_id: spec.server_id.clone(),
                command: uvx_bin.to_string_lossy().to_string(),
                args: vec![
                    "--from".to_string(),
                    "basic-memory".to_string(),
                    "basic-memory".to_string(),
                    "mcp".to_string(),
                    "--project".to_string(),
                    spec.project_name.clone(),
                ],
                env,
                index_dir: index_dir_str,
            });
        }
    }

    // Primary / native Rust Hybrid FTS5 + Ollama MCP binary
    let fts_bin = resolve_builtin_mcp_binary(repo_path)
        .unwrap_or_else(|| state_dir().join("bin").join("memorydeck-mcp"));
    let mut env = BTreeMap::new();
    env.insert(
        "MEMORYDECK_VAULT_PATH".to_string(),
        vault_path.to_string_lossy().to_string(),
    );
    env.insert("MEMORYDECK_INDEX_DIR".to_string(), index_dir_str.clone());
    env.insert(
        "MEMORYDECK_OLLAMA_URL".to_string(),
        spec.ollama_url.clone(),
    );
    env.insert(
        "MEMORYDECK_EMBED_MODEL".to_string(),
        spec.embedding_model.clone(),
    );

    Ok(ResolvedMcpSpec {
        engine_active: "memorydeck-fts5".to_string(),
        server_id: spec.server_id.clone(),
        command: fts_bin.to_string_lossy().to_string(),
        args: vec![
            "--vault".to_string(),
            vault_path.to_string_lossy().to_string(),
            "--index-dir".to_string(),
            index_dir_str.clone(),
        ],
        env,
        index_dir: index_dir_str,
    })
}

fn open_sqlite_conn(db_path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(db_path)?;
    let _ = conn.busy_timeout(Duration::from_millis(2500));
    Ok(conn)
}

/// Fast O(1) note count from local SQLite metadata table (fallback to metadata-only `.md` walk).
pub fn count_vault_notes_fast(vault_path: &Path, index_dir: &Path) -> usize {
    let db_path = index_dir.join("memorydeck_fts5.db");
    if db_path.is_file() {
        if let Ok(conn) = open_sqlite_conn(&db_path) {
            if let Ok(cnt) = conn.query_row("SELECT COUNT(*) FROM notes_meta", [], |r| r.get::<_, i64>(0)) {
                if cnt > 0 {
                    return cnt as usize;
                }
            }
        }
    }
    WalkDir::new(vault_path)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !matches!(
                n.as_ref(),
                ".git" | ".obsidian" | ".trash" | ".index" | "scripts" | "registry"
            )
        })
        .flatten()
        .filter(|e| {
            e.file_type().is_file()
                && e.path().extension().and_then(|s| s.to_str()) == Some("md")
        })
        .count()
}

#[derive(Clone)]
struct CachedOllamaProbe {
    checked_at: Instant,
    ollama_url: String,
    preferred_model: String,
    ollama_running: bool,
    model_ready: bool,
    active_model: Option<String>,
    installed_models: Vec<String>,
}

fn ollama_probe_cache() -> &'static std::sync::Mutex<Option<CachedOllamaProbe>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<CachedOllamaProbe>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

pub fn invalidate_ollama_cache() {
    if let Ok(mut guard) = ollama_probe_cache().lock() {
        *guard = None;
    }
}

pub fn detect_ollama_status(
    index_dir: &Path,
    ollama_url: &str,
    preferred_model: &str,
) -> OllamaEmbeddingStatus {
    let mut indexed_notes = 0usize;
    let mut indexed_vectors = 0usize;
    let db_path = index_dir.join("memorydeck_fts5.db");
    if db_path.is_file() {
        if let Ok(conn) = open_sqlite_conn(&db_path) {
            indexed_notes = conn
                .query_row("SELECT COUNT(*) FROM notes_meta", [], |r| r.get::<_, i64>(0))
                .unwrap_or(0) as usize;
            indexed_vectors = conn
                .query_row("SELECT COUNT(*) FROM notes_embeddings", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0) as usize;
        }
    }

    // Fast path: reuse recent Ollama loopback probe (15s TTL online, 5s TTL offline)
    if let Ok(guard) = ollama_probe_cache().lock() {
        if let Some(ref cached) = *guard {
            let ttl = if cached.ollama_running {
                Duration::from_secs(15)
            } else {
                Duration::from_secs(5)
            };
            if cached.ollama_url == ollama_url
                && cached.preferred_model == preferred_model
                && cached.checked_at.elapsed() < ttl
            {
                return OllamaEmbeddingStatus {
                    ollama_running: cached.ollama_running,
                    model_ready: cached.model_ready,
                    active_model: cached.active_model.clone(),
                    preferred_model: preferred_model.to_string(),
                    installed_models: cached.installed_models.clone(),
                    indexed_notes,
                    indexed_vectors,
                };
            }
        }
    }

    let url = format!("{}/api/tags", ollama_url.trim_end_matches('/'));
    let resp = match crate::local_http::get_json(&url, &[], Duration::from_millis(180), false) {
        Ok(r) if r.is_success() => r,
        _ => {
            if let Ok(mut guard) = ollama_probe_cache().lock() {
                *guard = Some(CachedOllamaProbe {
                    checked_at: Instant::now(),
                    ollama_url: ollama_url.to_string(),
                    preferred_model: preferred_model.to_string(),
                    ollama_running: false,
                    model_ready: false,
                    active_model: None,
                    installed_models: vec![],
                });
            }
            return OllamaEmbeddingStatus {
                ollama_running: false,
                model_ready: false,
                active_model: None,
                preferred_model: preferred_model.to_string(),
                installed_models: vec![],
                indexed_notes,
                indexed_vectors,
            };
        }
    };

    let body: JsonValue = resp.json().unwrap_or_default();
    let installed_models: Vec<String> = body
        .get("models")
        .and_then(|m| m.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let known_embedders = [
        preferred_model,
        "nomic-embed-text",
        "bge-m3",
        "mxbai-embed-large",
        "all-minilm",
        "snowflake-arctic-embed",
        "qwen3-embedding",
    ];

    let active_model = known_embedders.iter().find_map(|candidate| {
        installed_models
            .iter()
            .find(|m| m.as_str() == *candidate || m.starts_with(&format!("{candidate}:")))
            .cloned()
    });

    if let Ok(mut guard) = ollama_probe_cache().lock() {
        *guard = Some(CachedOllamaProbe {
            checked_at: Instant::now(),
            ollama_url: ollama_url.to_string(),
            preferred_model: preferred_model.to_string(),
            ollama_running: true,
            model_ready: active_model.is_some(),
            active_model: active_model.clone(),
            installed_models: installed_models.clone(),
        });
    }

    OllamaEmbeddingStatus {
        ollama_running: true,
        model_ready: active_model.is_some(),
        active_model,
        preferred_model: preferred_model.to_string(),
        installed_models,
        indexed_notes,
        indexed_vectors,
    }
}

fn ollama_embed_text(ollama_url: &str, model: &str, text: &str) -> Result<Vec<f32>> {
    let base = ollama_url.trim_end_matches('/');
    let truncated: String = text.chars().take(6000).collect();
    let timeout = Duration::from_secs(12);

    // Modern Ollama /api/embed endpoint
    let payload1 = json!({ "model": model, "input": truncated });
    if let Ok(resp) = crate::local_http::post_json(
        &format!("{base}/api/embed"),
        &[],
        Some(&payload1),
        timeout,
        false,
    ) {
        if resp.is_success() {
            if let Ok(v) = resp.json::<JsonValue>() {
                if let Some(arr) = v
                    .get("embeddings")
                    .and_then(|e| e.as_array())
                    .and_then(|a| a.first())
                    .and_then(|e| e.as_array())
                {
                    let vec: Vec<f32> = arr
                        .iter()
                        .filter_map(|x| x.as_f64().map(|f| f as f32))
                        .collect();
                    if !vec.is_empty() {
                        return Ok(normalize_l2(&vec));
                    }
                }
            }
        }
    }

    // Legacy /api/embeddings fallback
    let payload2 = json!({ "model": model, "prompt": truncated });
    let resp2 = crate::local_http::post_json(
        &format!("{base}/api/embeddings"),
        &[],
        Some(&payload2),
        timeout,
        false,
    )?;
    if resp2.is_success() {
        let v: JsonValue = resp2.json()?;
        if let Some(arr) = v.get("embedding").and_then(|e| e.as_array()) {
            let vec: Vec<f32> = arr
                .iter()
                .filter_map(|x| x.as_f64().map(|f| f as f32))
                .collect();
            if !vec.is_empty() {
                return Ok(normalize_l2(&vec));
            }
        }
    }

    anyhow::bail!("Ollama did not return a valid embedding vector for model '{model}'")
}

/// Pull an Ollama embedding model cleanly (1-click upgrade in MemoryDeck UI).
pub fn pull_ollama_model(model: &str) -> Result<String> {
    let ollama = resolve_binary_abs("ollama")
        .context("Ollama CLI not found on this Mac (install from https://ollama.com)")?;
    let out = Command::new(ollama).args(["pull", model]).output()?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        anyhow::bail!("ollama pull {model} failed: {stderr}");
    }
    Ok(format!("Pulled local embedding model '{model}' successfully"))
}

fn ensure_sqlite_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE IF NOT EXISTS notes_meta (
             rel_path TEXT PRIMARY KEY,
             title TEXT NOT NULL,
             mtime INTEGER NOT NULL,
             file_size INTEGER NOT NULL DEFAULT 0,
             content_hash TEXT NOT NULL DEFAULT '',
             note_type TEXT NOT NULL DEFAULT '',
             status TEXT NOT NULL DEFAULT 'active'
         );
         CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
             rel_path,
             title,
             body,
             tokenize='porter unicode61'
         );
         CREATE TABLE IF NOT EXISTS notes_embeddings (
             rel_path TEXT PRIMARY KEY,
             model TEXT NOT NULL,
             content_hash TEXT NOT NULL,
             dims INTEGER NOT NULL,
             vector BLOB NOT NULL
         );
         CREATE TABLE IF NOT EXISTS index_state (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS query_embed_cache (
             query_key TEXT PRIMARY KEY,
             model TEXT NOT NULL,
             vector BLOB NOT NULL,
             used_at INTEGER NOT NULL DEFAULT 0
         );
         CREATE TABLE IF NOT EXISTS mcp_events (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             ts INTEGER NOT NULL,
             tool TEXT NOT NULL,
             mode TEXT NOT NULL,
             target TEXT NOT NULL,
             hits INTEGER NOT NULL DEFAULT 0,
             latency_ms INTEGER NOT NULL DEFAULT 0,
             chars_returned INTEGER NOT NULL DEFAULT 0
         );",
    )?;
    // Upgrade older tables safely if columns are missing
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN note_type TEXT NOT NULL DEFAULT ''", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN status TEXT NOT NULL DEFAULT 'active'", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0", []);
    let _ = conn.execute("ALTER TABLE query_embed_cache ADD COLUMN used_at INTEGER NOT NULL DEFAULT 0", []);
    Ok(())
}

/// Record a lightweight MCP tool telemetry row (capped to last 200 calls; <0.2ms).
pub fn record_mcp_event(
    index_dir: &Path,
    tool: &str,
    mode: &str,
    target: &str,
    hits: usize,
    latency_ms: u64,
    chars_returned: usize,
) {
    let db_path = index_dir.join("memorydeck_fts5.db");
    let _ = fs::create_dir_all(index_dir);
    let Ok(conn) = open_sqlite_conn(&db_path) else {
        return;
    };
    if ensure_sqlite_schema(&conn).is_err() {
        return;
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let safe_target: String = target.chars().take(120).collect();
    let _ = conn.execute(
        "INSERT INTO mcp_events (ts, tool, mode, target, hits, latency_ms, chars_returned)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            ts,
            tool,
            mode,
            safe_target,
            hits as i64,
            latency_ms as i64,
            chars_returned as i64
        ],
    );
    let _ = conn.execute(
        "DELETE FROM mcp_events WHERE id NOT IN (SELECT id FROM mcp_events ORDER BY id DESC LIMIT 200)",
        [],
    );
}

pub fn get_recent_mcp_events(index_dir: &Path, limit: usize) -> McpTelemetrySummary {
    let db_path = index_dir.join("memorydeck_fts5.db");
    if !db_path.is_file() {
        return McpTelemetrySummary::default();
    }
    let Ok(conn) = open_sqlite_conn(&db_path) else {
        return McpTelemetrySummary::default();
    };
    if ensure_sqlite_schema(&conn).is_err() {
        return McpTelemetrySummary::default();
    }
    let (total_calls, avg_lat, total_chars) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(AVG(latency_ms), 0), COALESCE(SUM(chars_returned), 0) FROM mcp_events",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?, r.get::<_, i64>(2)?)),
        )
        .unwrap_or((0, 0.0, 0));

    let mut recent = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT ts, tool, mode, target, hits, latency_ms, chars_returned
         FROM mcp_events ORDER BY id DESC LIMIT ?1",
    ) {
        if let Ok(rows) = stmt.query_map(params![limit.clamp(1, 50) as i64], |r| {
            Ok(McpEventRecord {
                ts: r.get(0)?,
                tool: r.get(1)?,
                mode: r.get(2)?,
                target: r.get(3)?,
                hits: r.get::<_, i64>(4)?.max(0) as usize,
                latency_ms: r.get::<_, i64>(5)?.max(0) as u64,
                chars_returned: r.get::<_, i64>(6)?.max(0) as usize,
            })
        }) {
            for row in rows.flatten() {
                recent.push(row);
            }
        }
    }

    McpTelemetrySummary {
        total_calls: total_calls.max(0) as usize,
        avg_latency_ms: avg_lat.round().max(0.0) as u64,
        total_chars_returned: total_chars.max(0) as usize,
        recent,
    }
}

fn extract_frontmatter_search_tokens(fm: &Option<serde_yaml::Value>) -> String {
    let Some(f) = fm.as_ref() else {
        return String::new();
    };
    let mut parts: Vec<String> = Vec::new();
    if let Some(id) = f.get("id").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
        parts.push(id.trim().to_string());
    }
    if let Some(nt) = f.get("type").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
        parts.push(nt.trim().to_string());
    }
    if let Some(by) = f.get("updated_by").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
        parts.push(by.trim().to_string());
    }
    if let Some(tags) = f.get("tags") {
        if let Some(seq) = tags.as_sequence() {
            for t in seq {
                if let Some(s) = t.as_str() {
                    let clean = s.trim().trim_start_matches('#');
                    if !clean.is_empty() {
                        parts.push(clean.to_string());
                    }
                }
            }
        } else if let Some(s) = tags.as_str() {
            for tok in s.split(',') {
                let clean = tok.trim().trim_start_matches('#');
                if !clean.is_empty() {
                    parts.push(clean.to_string());
                }
            }
        }
    }
    parts.join(" ")
}

/// Build or incrementally diff-refresh the machine-local SQLite FTS5 + Ollama vector hybrid index.
/// Only reads and re-indexes changed/new files (O(1) per single-note edit) and indexes frontmatter tags/IDs.
pub fn index_vault_hybrid(
    vault_path: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    preferred_model: Option<&str>,
) -> Result<HybridIndexStats> {
    fs::create_dir_all(index_dir)?;
    let db_path = index_dir.join("memorydeck_fts5.db");
    let conn = open_sqlite_conn(&db_path)
        .with_context(|| format!("Failed to open FTS5 SQLite DB at {}", db_path.display()))?;
    ensure_sqlite_schema(&conn)?;

    // Bump index_schema_v once so older DBs seamlessly pick up frontmatter tags/IDs + file_size
    let schema_ver: Option<String> = conn
        .query_row(
            "SELECT value FROM index_state WHERE key = 'schema_v'",
            [],
            |r| r.get(0),
        )
        .ok();
    let force_full_fts = schema_ver.as_deref() != Some("2");

    // Existing metadata keyed by rel_path: (mtime, file_size, content_hash, title)
    let mut existing_meta: HashMap<String, (i64, i64, String, String)> = HashMap::new();
    if !force_full_fts {
        let mut stmt =
            conn.prepare("SELECT rel_path, mtime, file_size, content_hash, title FROM notes_meta")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;
        for row in rows.flatten() {
            existing_meta.insert(row.0, (row.1, row.2, row.3, row.4));
        }
    }

    // Collect existing embedding hashes to avoid re-embedding unchanged notes
    let mut existing_vecs: HashMap<String, (String, String)> = HashMap::new();
    {
        let mut stmt =
            conn.prepare("SELECT rel_path, model, content_hash FROM notes_embeddings")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        for row in rows.flatten() {
            existing_vecs.insert(row.0, (row.1, row.2));
        }
    }

    let mut live_paths: std::collections::HashSet<String> = std::collections::HashSet::new();
    // Upserts: (rel_path, title, mtime, file_size, hash, note_type, status, fts_body)
    let mut changed_notes: Vec<(String, String, i64, i64, String, String, String, String)> =
        Vec::new();
    // All markdown paths that may still need embeddings (only read if embedding missing/stale)
    let mut all_md_candidates: Vec<(String, PathBuf, String, String)> = Vec::new();

    for entry in WalkDir::new(vault_path).into_iter().filter_entry(|e| {
        let name = e.file_name().to_string_lossy();
        !matches!(
            name.as_ref(),
            ".git" | ".obsidian" | ".trash" | ".index" | "node_modules"
        )
    }) {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let fname = entry.file_name().to_string_lossy();
        if fname.contains(".sync-conflict-") {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext != "md" && ext != "yaml" && ext != "yml" {
            continue;
        }
        let rel_path = match path.strip_prefix(vault_path) {
            Ok(r) => r.to_string_lossy().to_string(),
            Err(_) => continue,
        };
        live_paths.insert(rel_path.clone());

        let meta_fs = match fs::metadata(path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let mtime = meta_fs
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let file_size = meta_fs.len() as i64;

        // O(1) skip unchanged files without reading disk!
        if let Some((old_mtime, old_size, old_hash, old_title)) = existing_meta.get(&rel_path) {
            if *old_mtime == mtime && *old_size == file_size && !old_hash.is_empty() {
                if ext == "md" {
                    all_md_candidates.push((
                        rel_path,
                        path.to_path_buf(),
                        old_title.clone(),
                        old_hash.clone(),
                    ));
                }
                continue;
            }
        }

        let body = match fs::read_to_string(path) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let (fm, _) = parse_frontmatter(&body);
        let title = fm
            .as_ref()
            .and_then(|f| f.get("title").and_then(|v| v.as_str()))
            .map(|s| s.to_string())
            .or_else(|| {
                body.lines()
                    .find_map(|l| l.trim().strip_prefix("# ").map(|h| h.trim().to_string()))
            })
            .unwrap_or_else(|| {
                path.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&rel_path)
                    .to_string()
            });
        let note_type = fm
            .as_ref()
            .and_then(|f| f.get("type").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();
        let status = fm
            .as_ref()
            .and_then(|f| f.get("status").and_then(|v| v.as_str()))
            .unwrap_or("active")
            .to_string();
        let hash = fnv1a_hex(&body);
        let clean_body = strip_yaml_frontmatter(&body);
        let fm_tokens = extract_frontmatter_search_tokens(&fm);
        let fts_body = if fm_tokens.is_empty() {
            clean_body
        } else {
            format!("{clean_body}\n\n{fm_tokens}")
        };
        if ext == "md" {
            all_md_candidates.push((
                rel_path.clone(),
                path.to_path_buf(),
                title.clone(),
                hash.clone(),
            ));
        }
        changed_notes.push((
            rel_path, title, mtime, file_size, hash, note_type, status, fts_body,
        ));
    }

    // Apply only incremental changes transactionally
    let tx = conn.unchecked_transaction()?;
    if force_full_fts {
        tx.execute("DELETE FROM notes_meta", [])?;
        tx.execute("DELETE FROM notes_fts", [])?;
    } else {
        for old_path in existing_meta.keys() {
            if !live_paths.contains(old_path) {
                let _ = tx.execute("DELETE FROM notes_meta WHERE rel_path = ?1", params![old_path]);
                let _ = tx.execute("DELETE FROM notes_fts WHERE rel_path = ?1", params![old_path]);
            }
        }
    }
    if !changed_notes.is_empty() {
        let mut del_fts = tx.prepare("DELETE FROM notes_fts WHERE rel_path = ?1")?;
        let mut insert_meta = tx.prepare(
            "INSERT OR REPLACE INTO notes_meta (rel_path, title, mtime, file_size, content_hash, note_type, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )?;
        let mut insert_fts =
            tx.prepare("INSERT INTO notes_fts (rel_path, title, body) VALUES (?1, ?2, ?3)")?;
        for (rel, title, mtime, file_size, hash, ntype, status, body) in &changed_notes {
            if !force_full_fts {
                del_fts.execute(params![rel])?;
            }
            insert_meta.execute(params![rel, title, mtime, file_size, hash, ntype, status])?;
            insert_fts.execute(params![rel, title, body])?;
        }
    }
    // Remove embeddings for deleted notes
    for old_path in existing_vecs.keys() {
        if !live_paths.contains(old_path) {
            let _ = tx.execute("DELETE FROM notes_embeddings WHERE rel_path = ?1", params![old_path]);
        }
    }
    if force_full_fts {
        let _ = tx.execute(
            "INSERT OR REPLACE INTO index_state (key, value) VALUES ('schema_v', '2')",
            [],
        );
    }
    tx.commit()?;

    // Incremental local Ollama semantic embedding (only new/changed markdown notes!)
    let mut embedded_now = 0usize;
    let mut active_model = None;
    if let (Some(url), Some(pref)) = (ollama_url, preferred_model) {
        let status = detect_ollama_status(index_dir, url, pref);
        if let Some(model) = status.active_model {
            active_model = Some(model.clone());
            // Lookup pre-read changed bodies to avoid double-reading
            let changed_body_map: HashMap<&str, &str> = changed_notes
                .iter()
                .map(|c| (c.0.as_str(), c.7.as_str()))
                .collect();
            for (rel, full_path, title, hash) in &all_md_candidates {
                let already_fresh = existing_vecs
                    .get(rel)
                    .map(|(m, h)| m == &model && h == hash)
                    .unwrap_or(false);
                if already_fresh {
                    continue;
                }
                let body_owned;
                let body_ref = if let Some(b) = changed_body_map.get(rel.as_str()) {
                    *b
                } else {
                    body_owned = fs::read_to_string(full_path)
                        .map(|raw| strip_yaml_frontmatter(&raw))
                        .unwrap_or_default();
                    body_owned.as_str()
                };
                let embed_input = format!("{title}\nPath: {rel}\n\n{body_ref}");
                if let Ok(vec) = ollama_embed_text(url, &model, &embed_input) {
                    let blob = vec_to_blob(&vec);
                    let _ = conn.execute(
                        "INSERT OR REPLACE INTO notes_embeddings (rel_path, model, content_hash, dims, vector)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![rel, &model, hash, vec.len() as i64, blob],
                    );
                    embedded_now += 1;
                }
            }
        }
    }

    let total_vectors = conn
        .query_row("SELECT COUNT(*) FROM notes_embeddings", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap_or(0) as usize;

    INDEX_DIRTY.store(false, std::sync::atomic::Ordering::Relaxed);

    Ok(HybridIndexStats {
        total_notes: live_paths.len(),
        embedded_now,
        total_vectors,
        active_embedding_model: active_model,
    })
}

/// Fast vault mtime+size fingerprint so repeated MCP queries skip full re-indexing when unchanged.
fn compute_vault_fingerprint(vault_path: &Path) -> String {
    let mut acc: u64 = 0xcbf29ce484222325;
    let mut mix = |s: &str| {
        for b in s.as_bytes() {
            acc ^= *b as u64;
            acc = acc.wrapping_mul(0x100000001b3);
        }
    };
    let mut records: Vec<(String, u64, u128)> = Vec::new();
    for entry in WalkDir::new(vault_path).into_iter().filter_entry(|e| {
        let n = e.file_name().to_string_lossy();
        !matches!(n.as_ref(), ".git" | ".obsidian" | ".trash" | ".index" | "node_modules")
    }) {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext != "md" && ext != "yaml" && ext != "yml" {
            continue;
        }
        if let Ok(meta) = fs::metadata(path) {
            let mtime_ns = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            records.push((path.to_string_lossy().to_string(), meta.len(), mtime_ns));
        }
    }
    records.sort_by(|a, b| a.0.cmp(&b.0));
    for (p, len, mtime_ns) in records {
        mix(&format!("{p}|{len}|{mtime_ns}\n"));
    }
    format!("{acc:016x}")
}

/// Skip re-indexing completely when vault files haven't changed (sub-10ms hot queries!).
pub fn index_vault_hybrid_if_changed(
    vault_path: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    preferred_model: Option<&str>,
) -> Result<HybridIndexStats> {
    let db_path = index_dir.join("memorydeck_fts5.db");
    let fp = compute_vault_fingerprint(vault_path);
    if db_path.is_file() {
        if let Ok(conn) = open_sqlite_conn(&db_path) {
            let _ = ensure_sqlite_schema(&conn);
            let prev: Option<String> = conn
                .query_row(
                    "SELECT value FROM index_state WHERE key = 'vault_fp'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            if prev.as_deref() == Some(fp.as_str()) {
                let total_notes = conn
                    .query_row("SELECT COUNT(*) FROM notes_meta", [], |r| r.get::<_, i64>(0))
                    .unwrap_or(0) as usize;
                let total_vectors = conn
                    .query_row("SELECT COUNT(*) FROM notes_embeddings", [], |r| {
                        r.get::<_, i64>(0)
                    })
                    .unwrap_or(0) as usize;
                let active_model: Option<String> = conn
                    .query_row("SELECT model FROM notes_embeddings LIMIT 1", [], |r| r.get(0))
                    .ok();
                return Ok(HybridIndexStats {
                    total_notes,
                    embedded_now: 0,
                    total_vectors,
                    active_embedding_model: active_model,
                });
            }
        }
    }
    let stats = index_vault_hybrid(vault_path, index_dir, ollama_url, preferred_model)?;
    if let Ok(conn) = open_sqlite_conn(&db_path) {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO index_state (key, value) VALUES ('vault_fp', ?1)",
            params![fp],
        );
    }
    Ok(stats)
}

pub fn index_vault_fts5(vault_path: &Path, index_dir: &Path) -> Result<usize> {
    let stats = index_vault_hybrid(vault_path, index_dir, None, None)?;
    Ok(stats.total_notes)
}

/// Hybrid Reciprocal Rank Fusion (FTS5 BM25 + Local Ollama Cosine Similarity).
pub fn search_vault_hybrid(
    vault_path: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    preferred_model: Option<&str>,
    query: &str,
    limit: usize,
    folder_filter: Option<&str>,
    status_filter: Option<&str>,
) -> Result<(String, Vec<VaultSearchHit>)> {
    let db_path = index_dir.join("memorydeck_fts5.db");
    if !db_path.is_file() {
        let _ = index_vault_hybrid(vault_path, index_dir, ollama_url, preferred_model);
    }
    let conn = open_sqlite_conn(&db_path)?;
    ensure_sqlite_schema(&conn)?;

    // 1. Keyword FTS5 BM25 search
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|w| {
            w.chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect::<String>()
        })
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{w}\"*"))
        .collect();

    let mut fts_ranks: HashMap<String, (usize, String, String, String, i64)> = HashMap::new();
    if !terms.is_empty() {
        let mut rank = 1usize;
        let query_variants: Vec<String> = if terms.len() > 1 {
            vec![terms.join(" AND "), terms.join(" OR ")]
        } else {
            vec![terms[0].clone()]
        };

        let mut stmt = conn.prepare(
            "SELECT f.rel_path, f.title, snippet(notes_fts, 2, '[', ']', '…', 28) AS snip, m.status, COALESCE(m.mtime, 0)
             FROM notes_fts f
             LEFT JOIN notes_meta m ON m.rel_path = f.rel_path
             WHERE notes_fts MATCH ?1
             ORDER BY bm25(notes_fts, 1.0, 5.0, 1.0)
             LIMIT 35",
        )?;

        for fts_query in query_variants {
            let rows = stmt.query_map(params![fts_query], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?
                        .unwrap_or_else(|| "active".to_string()),
                    row.get::<_, i64>(4).unwrap_or(0),
                ))
            })?;
            for row in rows.flatten() {
                let (rel, title, snip, st, mtime) = row;
                if fts_ranks.contains_key(&rel) {
                    continue;
                }
                if let Some(ff) = folder_filter {
                    if !rel.starts_with(ff) {
                        continue;
                    }
                }
                if let Some(sf) = status_filter {
                    if st != sf {
                        continue;
                    }
                }
                fts_ranks.insert(rel, (rank, title, snip, st, mtime));
                rank += 1;
            }
        }
    }

    // 2. Local Ollama Vector Semantic Search (if running & model ready)
    let mut vec_ranks: HashMap<String, (usize, f32, String, i64)> = HashMap::new();
    let mut search_mode = "FTS5 BM25 (keyword)".to_string();

    if let (Some(url), Some(pref)) = (ollama_url, preferred_model) {
        let status = detect_ollama_status(index_dir, url, pref);
        if let Some(model) = status.active_model {
            let now_ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let q_key = format!("{}|{}", model, fnv1a_hex(query.trim()));
            let cached_vec: Option<Vec<f32>> = conn
                .query_row(
                    "SELECT vector FROM query_embed_cache WHERE query_key = ?1",
                    params![&q_key],
                    |r| r.get::<_, Vec<u8>>(0),
                )
                .ok()
                .map(|b| {
                    let _ = conn.execute(
                        "UPDATE query_embed_cache SET used_at = ?1 WHERE query_key = ?2",
                        params![now_ts, &q_key],
                    );
                    blob_to_vec(&b)
                });

            let q_vec_opt = if let Some(v) = cached_vec {
                Some(v)
            } else if let Ok(v) = ollama_embed_text(url, &model, query) {
                let _ = conn.execute(
                    "INSERT OR REPLACE INTO query_embed_cache (query_key, model, vector, used_at) VALUES (?1, ?2, ?3, ?4)",
                    params![&q_key, &model, vec_to_blob(&v), now_ts],
                );
                // Bounded 256-entry LRU cache so repeated prefix typing never bloats SQLite
                let _ = conn.execute(
                    "DELETE FROM query_embed_cache WHERE query_key NOT IN (SELECT query_key FROM query_embed_cache ORDER BY used_at DESC LIMIT 256)",
                    [],
                );
                Some(v)
            } else {
                None
            };

            if let Some(q_vec) = q_vec_opt {
                let mut stmt = conn.prepare(
                    "SELECT e.rel_path, e.vector, m.status, COALESCE(m.mtime, 0)
                     FROM notes_embeddings e
                     LEFT JOIN notes_meta m ON m.rel_path = e.rel_path
                     WHERE e.model = ?1",
                )?;
                let mut scored: Vec<(String, f32, String, i64)> = Vec::new();
                let rows = stmt.query_map(params![&model], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Vec<u8>>(1)?,
                        r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "active".to_string()),
                        r.get::<_, i64>(3).unwrap_or(0),
                    ))
                })?;
                for row in rows.flatten() {
                    let (rel, blob, st, mtime) = row;
                    if let Some(ff) = folder_filter {
                        if !rel.starts_with(ff) {
                            continue;
                        }
                    }
                    if let Some(sf) = status_filter {
                        if st != sf {
                            continue;
                        }
                    }
                    let doc_vec = blob_to_vec(&blob);
                    let sim = dot_product(&q_vec, &doc_vec);
                    if sim >= 0.30 {
                        scored.push((rel, sim, st, mtime));
                    }
                }
                scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
                for (idx, (rel, sim, st, mtime)) in scored.into_iter().take(25).enumerate() {
                    vec_ranks.insert(rel, (idx + 1, sim, st, mtime));
                }
                if !vec_ranks.is_empty() {
                    search_mode = format!("Hybrid RRF (FTS5 + Ollama {model})");
                }
            }
        }
    }

    // 3. Reciprocal Rank Fusion (k = 60) with superseded down-ranking & gentle recency tie-break
    let mut all_paths: std::collections::HashSet<String> = std::collections::HashSet::new();
    for k in fts_ranks.keys() {
        all_paths.insert(k.clone());
    }
    for k in vec_ranks.keys() {
        all_paths.insert(k.clone());
    }

    let k_rrf = 60.0_f64;
    let mut fused: Vec<VaultSearchHit> = Vec::new();
    for rel in all_paths {
        let fts = fts_ranks.get(&rel);
        let vec = vec_ranks.get(&rel);
        let mut rrf = 0.0_f64;
        if let Some((r, _, _, _, _)) = fts {
            rrf += 1.0 / (k_rrf + *r as f64);
        }
        if let Some((r, _, _, _)) = vec {
            rrf += 1.0 / (k_rrf + *r as f64);
        }
        let note_status = fts
            .map(|x| x.3.as_str())
            .or_else(|| vec.map(|x| x.2.as_str()))
            .unwrap_or("active");
        let note_mtime = fts
            .map(|x| x.4)
            .or_else(|| vec.map(|x| x.3))
            .unwrap_or(0);
        // Active truth outranks superseded ADRs unless caller explicitly queried status="superseded"
        if status_filter.is_none() && note_status == "superseded" {
            rrf *= 0.45;
        }
        rrf += (note_mtime.max(0) as f64 / 2_000_000_000.0) * 0.00001;

        let match_mode = match (fts.is_some(), vec.is_some()) {
            (true, true) => "hybrid",
            (true, false) => "fts5",
            _ => "semantic",
        };
        let (title, snippet) = if let Some((_, t, s, _, _)) = fts {
            (t.clone(), clean_snippet_preview(s))
        } else {
            let meta_title: String = conn
                .query_row(
                    "SELECT title FROM notes_meta WHERE rel_path = ?1",
                    params![&rel],
                    |r| r.get(0),
                )
                .unwrap_or_else(|_| rel.clone());
            let raw = fs::read_to_string(vault_path.join(&rel)).unwrap_or_default();
            let clean = strip_yaml_frontmatter(&raw);
            let preview: String = clean
                .lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty() && !l.starts_with("---"))
                .take(3)
                .collect::<Vec<_>>()
                .join(" ");
            (meta_title, clean_snippet_preview(&preview))
        };

        fused.push(VaultSearchHit {
            rel_path: rel,
            title,
            snippet,
            score: (rrf * 1_000_000.0).round() / 1_000_000.0,
            match_mode: match_mode.to_string(),
            semantic_sim: vec.map(|(_, s, _, _)| (*s * 1000.0).round() / 1000.0),
        });
    }

    fused.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.rel_path.cmp(&b.rel_path))
    });
    fused.truncate(limit);

    Ok((search_mode, fused))
}

/// Ensure `~/.memorydeck/index/` exists outside `~/agent_vault` and initialize the active engine.
pub fn ensure_mcp_index_ready(
    vault_path: &Path,
    repo_path: Option<&Path>,
    spec: &McpServerSpec,
) -> Result<ResolvedMcpSpec> {
    let resolved = resolve_mcp_command(vault_path, repo_path, spec)?;
    let index_dir = PathBuf::from(&resolved.index_dir);
    if index_dir.starts_with(vault_path) {
        anyhow::bail!(
            "Safety violation: MCP index dir {} MUST be outside synced vault {}",
            index_dir.display(),
            vault_path.display()
        );
    }
    fs::create_dir_all(&index_dir)?;

    // Keep native Rust Hybrid FTS5 + Ollama vector index up to date incrementally (no wipe on unchanged vault)
    let _ = index_vault_hybrid_if_changed(
        vault_path,
        &index_dir,
        Some(&spec.ollama_url),
        Some(&spec.embedding_model),
    );

    // If user explicitly switched to basic-memory, configure its isolated config.json + .bmignore
    if resolved.engine_active == "basic-memory" {
        let cfg_file = index_dir.join("config.json");
        let mut cfg_json: JsonValue = if cfg_file.is_file() {
            fs::read_to_string(&cfg_file)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_else(|| json!({}))
        } else {
            json!({})
        };

        let obj = cfg_json.as_object_mut().unwrap();
        let vault_str = vault_path.to_string_lossy().to_string();
        obj.insert(
            "projects".to_string(),
            json!({ spec.project_name.clone(): vault_str }),
        );
        obj.insert(
            "default_project".to_string(),
            JsonValue::String(spec.project_name.clone()),
        );
        obj.insert(
            "ensure_frontmatter_on_sync".to_string(),
            JsonValue::Bool(false),
        );
        obj.insert("cloud_promo_opt_out".to_string(), JsonValue::Bool(true));
        obj.insert("auto_update".to_string(), JsonValue::Bool(false));
        obj.insert(
            "log_level".to_string(),
            JsonValue::String("WARNING".to_string()),
        );
        fs::write(&cfg_file, serde_json::to_string_pretty(&cfg_json)?)?;

        let bmignore_path = index_dir.join(".bmignore");
        let existing_ignore = fs::read_to_string(&bmignore_path).unwrap_or_default();
        let marker = "# MemoryDeck protected paths";
        if !existing_ignore.contains(marker) {
            let extra = format!(
                "\n{marker}\n03_skills/\n04_progress/claims/\nAGENTS.md\nregistry/\nscripts/\n*.sync-conflict-*\n"
            );
            fs::write(&bmignore_path, format!("{existing_ignore}{extra}"))?;
        }
    }

    Ok(resolved)
}

/// Structured writer for `02_memory/{decisions,facts,lessons}/` and dedicated reference sources in `06_sources/`.
pub fn write_structured_memory_note(
    vault_path: &Path,
    note_type: &str, // "decision" | "fact" | "lesson" | "source"
    slug: &str,
    title: &str,
    body: &str,
    agent_id: &str,
    tags: &[String],
    supersedes_id: Option<&str>,
) -> Result<String> {
    let (rel_dir, prefix) = match note_type {
        "decision" => ("02_memory/decisions", "ADR"),
        "fact" => ("02_memory/facts", "FACT"),
        "source" => ("06_sources", "SRC"),
        _ => ("02_memory/lessons", "LESSON"),
    };
    let clean_slug: String = slug
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if clean_slug.is_empty() {
        anyhow::bail!("slug cannot be empty");
    }

    let dir = vault_path.join(rel_dir);
    fs::create_dir_all(&dir)?;

    let prefix_lower = format!("{}-", prefix.to_lowercase());
    let slug_without_dup = clean_slug
        .strip_prefix(&prefix_lower)
        .unwrap_or(&clean_slug);
    let id = format!("{prefix}-{slug_without_dup}");
    let filename = format!("{clean_slug}.md");
    let rel_path = format!("{rel_dir}/{filename}");
    let full_path = dir.join(&filename);
    let now = Local::now().to_rfc3339();
    let host = detect_hostname();

    let clean_tags: Vec<String> = tags
        .iter()
        .map(|t| t.trim().trim_start_matches('#').trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    let default_tag = if note_type == "source" { "source" } else { "memory" };
    let tags_yaml = if clean_tags.is_empty() {
        format!("  - \"{default_tag}\"")
    } else {
        clean_tags
            .iter()
            .map(|t| format!("  - {}", serde_json::to_string(t).unwrap_or_else(|_| format!("\"{t}\""))))
            .collect::<Vec<_>>()
            .join("\n")
    };

    let title_yaml = serde_json::to_string(title).unwrap_or_else(|_| format!("\"{}\"", title.replace('"', "\\\"")));
    let clean_heading = title.replace('\r', " ").replace('\n', " ");
    let content = format!(
        "---\nid: \"{id}\"\ntitle: {title_yaml}\ntype: \"{note_type}\"\nstatus: \"active\"\nsuperseded_by: \"\"\nupdated_at: \"{now}\"\nupdated_by: \"{agent_id}\"\nmachine: \"{host}\"\ntags:\n{tags_yaml}\n---\n\n# {clean_heading}\n\n{}\n",
        body.trim()
    );
    // Never silently clobber an existing note: take an automatic timestamped backup first
    if full_path.is_file() {
        let mut session = crate::backup::BackupSession::new(&format!("overwrite_{clean_slug}"));
        let _ = session.backup_target(&full_path);
    }
    fs::write(&full_path, content)?;

    // If superseding an existing note, atomically mark it superseded across both 02_memory/ and 06_sources/
    if let Some(old_ref) = supersedes_id.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let old_ref_lower = old_ref.to_lowercase();
        'outer: for root in [vault_path.join("02_memory"), vault_path.join("06_sources")] {
            if !root.is_dir() {
                continue;
            }
            for entry in WalkDir::new(root).into_iter().flatten() {
                if !entry.file_type().is_file() {
                    continue;
                }
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) != Some("md") || p == full_path {
                    continue;
                }
                if let Ok(raw) = fs::read_to_string(p) {
                    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                    let note_id = raw
                        .lines()
                        .find_map(|l| l.strip_prefix("id:"))
                        .map(|v| v.trim().trim_matches('"').trim_matches('\''))
                        .unwrap_or("");
                    let matches_id = note_id.eq_ignore_ascii_case(old_ref)
                        || note_id.to_lowercase().starts_with(&format!("{old_ref_lower}-"))
                        || stem.eq_ignore_ascii_case(old_ref)
                        || stem.to_lowercase().starts_with(&format!("{old_ref_lower}-"));
                    if matches_id {
                        let updated = raw
                            .replacen("status: \"active\"", "status: \"superseded\"", 1)
                            .replacen("status: 'active'", "status: \"superseded\"", 1)
                            .replacen("status: active", "status: \"superseded\"", 1)
                            .replacen(
                                "superseded_by: \"\"",
                                &format!("superseded_by: \"{id}\""),
                                1,
                            )
                            .replacen(
                                "superseded_by: ''",
                                &format!("superseded_by: \"{id}\""),
                                1,
                            );
                        let _ = fs::write(p, updated);
                        break 'outer;
                    }
                }
            }
        }
    }

    Ok(rel_path)
}

/// Safely append Markdown content to an existing user/context/memory/source note via MCP
/// (rejecting `AGENTS.md`, `registry/`, `03_skills/`, hidden paths, and traversal).
pub fn append_to_vault_note(vault_path: &Path, rel_path: &str, body: &str) -> Result<String> {
    let clean = rel_path.trim().trim_start_matches("./");
    if clean.is_empty() || clean.contains('\0') || clean.contains('\\') || !clean.ends_with(".md") {
        anyhow::bail!("Only existing Markdown (.md) notes can be appended to");
    }
    for c in Path::new(clean).components() {
        match c {
            std::path::Component::Normal(seg) if !seg.to_string_lossy().starts_with('.') => {}
            _ => anyhow::bail!("Illegal vault relative path: {clean}"),
        }
    }
    let allowed = matches!(
        clean,
        "MEMORY.md" | "USER.md" | "04_progress/active_context.md"
    ) || (clean.starts_with("02_memory/") && !clean.starts_with("02_memory/templates/"))
        || clean.starts_with("06_sources/")
        || clean.starts_with("05_journals/")
        || clean.starts_with("01_context/");
    if !allowed {
        anyhow::bail!("Path '{clean}' is not appendable via MCP");
    }
    let full = vault_path.join(clean);
    if !full.is_file() {
        anyhow::bail!("Note '{clean}' does not exist yet");
    }
    let canon_vault = fs::canonicalize(vault_path)?;
    let canon_target = fs::canonicalize(&full)?;
    if !canon_target.starts_with(&canon_vault) {
        anyhow::bail!("Target escapes vault root");
    }

    let existing = fs::read_to_string(&full)?;
    let trimmed_body = body.trim();
    if trimmed_body.is_empty() {
        anyhow::bail!("Append body cannot be empty");
    }
    let now = Local::now().to_rfc3339();
    // Refresh frontmatter updated_at if present
    let updated_existing = if existing.starts_with("---\n") {
        if let Some(end_idx) = existing[4..].find("\n---") {
            let fm = &existing[4..4 + end_idx];
            let rest = &existing[4 + end_idx..];
            let mut changed = false;
            let new_fm = fm
                .lines()
                .map(|l| {
                    if l.starts_with("updated_at:") {
                        changed = true;
                        format!("updated_at: \"{now}\"")
                    } else {
                        l.to_string()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n");
            if changed {
                format!("---\n{new_fm}{rest}")
            } else {
                existing
            }
        } else {
            existing
        }
    } else {
        existing
    };

    let sep = if updated_existing.ends_with("\n\n") {
        ""
    } else if updated_existing.ends_with('\n') {
        "\n"
    } else {
        "\n\n"
    };
    let merged = format!("{updated_existing}{sep}{trimmed_body}\n");
    fs::write(&full, merged)?;
    mark_index_dirty();
    Ok(clean.to_string())
}

/// Extract interactive Knowledge Graph (`[[wikilinks]]` + `superseded_by` edges)
/// plus single-pass Vault Hygiene signals (broken wikilinks & orphan active memory/source notes).
pub fn build_knowledge_graph_with_health(
    vault_path: &Path,
) -> (KnowledgeGraph, Vec<BrokenLink>, Vec<String>) {
    static WIKI_RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let wiki_re = WIKI_RE.get_or_init(|| Regex::new(r"\[\[([^\]|#]+)").unwrap());
    let mut nodes: Vec<GraphNode> = Vec::new();
    let mut rel_by_lookup: HashMap<String, String> = HashMap::new();
    let mut raw_links: Vec<(String, Vec<(String, String)>)> = Vec::new();

    for entry in WalkDir::new(vault_path).into_iter().filter_entry(|e| {
        let n = e.file_name().to_string_lossy();
        !matches!(
            n.as_ref(),
            ".git" | ".obsidian" | ".trash" | ".index" | "scripts" | "registry"
        )
    }) {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let fname = entry.file_name().to_string_lossy();
        if fname.contains(".sync-conflict-") || fname == "LICENSE.md" || fname == "memory_note.md" {
            continue;
        }
        let rel = match path.strip_prefix(vault_path) {
            Ok(r) => r.to_string_lossy().to_string(),
            Err(_) => continue,
        };
        let raw = fs::read_to_string(path).unwrap_or_default();
        let (fm, body) = parse_frontmatter(&raw);

        let category = if !rel.contains('/') {
            "root"
        } else if rel.starts_with("01_context/") {
            "context"
        } else if rel.starts_with("02_memory/decisions/") {
            "decision"
        } else if rel.starts_with("02_memory/facts/") {
            "fact"
        } else if rel.starts_with("02_memory/lessons/") {
            "lesson"
        } else if rel.starts_with("06_sources/") || rel.starts_with("02_memory/sources/") {
            "source"
        } else if rel.starts_with("03_skills/") {
            "skill"
        } else if rel.starts_with("04_progress/claims/") {
            "claim"
        } else if rel.starts_with("04_progress/") {
            "context"
        } else {
            "journal"
        };

        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&rel)
            .to_string();
        let label = fm
            .as_ref()
            .and_then(|f| {
                f.get("name")
                    .or_else(|| f.get("title"))
                    .and_then(|v| v.as_str())
            })
            .map(|s| s.to_string())
            .or_else(|| {
                body.lines()
                    .find_map(|l| l.trim().strip_prefix("# ").map(|h| h.trim().to_string()))
            })
            .unwrap_or_else(|| stem.clone());

        let status = fm
            .as_ref()
            .and_then(|f| f.get("status").and_then(|v| v.as_str()))
            .unwrap_or("active")
            .to_string();

        let id_fm = fm
            .as_ref()
            .and_then(|f| f.get("id").and_then(|v| v.as_str()))
            .map(|s| s.to_string());

        let no_ext = rel.trim_end_matches(".md").to_string();
        rel_by_lookup.insert(rel.to_lowercase(), rel.clone());
        rel_by_lookup.insert(no_ext.to_lowercase(), rel.clone());
        rel_by_lookup.insert(stem.to_lowercase(), rel.clone());
        if let Some(ref fid) = id_fm {
            rel_by_lookup.insert(fid.to_lowercase(), rel.clone());
        }

        let mut links: Vec<(String, String)> = Vec::new();
        // Skip wikilink placeholders inside fenced code blocks or template instructions
        let mut in_fence = false;
        for line in raw.lines() {
            let t = line.trim();
            if t.starts_with("```") || t.starts_with("~~~") {
                in_fence = !in_fence;
                continue;
            }
            if in_fence {
                continue;
            }
            for cap in wiki_re.captures_iter(line) {
                let target = cap[1].trim();
                if target.is_empty()
                    || target.contains('<')
                    || target.contains('>')
                    || target.eq_ignore_ascii_case("wikilink")
                    || target.eq_ignore_ascii_case("wikilinks")
                {
                    continue;
                }
                links.push((target.to_string(), "wikilink".to_string()));
            }
        }
        if let Some(sup) = fm
            .as_ref()
            .and_then(|f| f.get("superseded_by").and_then(|v| v.as_str()))
            .filter(|s| !s.trim().is_empty())
        {
            links.push((sup.trim().to_string(), "supersedes".to_string()));
        }
        raw_links.push((rel.clone(), links));

        nodes.push(GraphNode {
            id: rel.clone(),
            rel_path: rel,
            label,
            category: category.to_string(),
            status,
        });
    }

    let mut edges: Vec<GraphEdge> = Vec::new();
    let mut broken_links: Vec<BrokenLink> = Vec::new();
    let mut seen_broken: std::collections::HashSet<(String, String)> =
        std::collections::HashSet::new();
    let mut seen_edges: std::collections::HashSet<(String, String, String)> =
        std::collections::HashSet::new();
    let mut connected_nodes: std::collections::HashSet<String> = std::collections::HashSet::new();

    for (src, targets) in raw_links {
        let is_skill_doc = src.starts_with("03_skills/");
        for (raw_t, kind) in targets {
            let key = raw_t.trim_end_matches(".md").to_lowercase();
            let resolved = rel_by_lookup.get(&key).or_else(|| {
                let tail = key.rsplit('/').next().unwrap_or(&key);
                rel_by_lookup.get(tail)
            });
            if let Some(dst) = resolved {
                if dst != &src {
                    let tuple = (src.clone(), dst.clone(), kind.clone());
                    if seen_edges.insert(tuple) {
                        connected_nodes.insert(src.clone());
                        connected_nodes.insert(dst.clone());
                        edges.push(GraphEdge {
                            source: src.clone(),
                            target: dst.clone(),
                            kind,
                        });
                    }
                }
            } else if !is_skill_doc && seen_broken.insert((src.clone(), raw_t.clone())) {
                broken_links.push(BrokenLink {
                    source_rel: src.clone(),
                    target_raw: raw_t,
                });
            }
        }
    }

    let mut orphan_notes: Vec<String> = nodes
        .iter()
        .filter(|n| {
            n.status == "active"
                && (n.rel_path.starts_with("02_memory/") || n.rel_path.starts_with("06_sources/"))
                && !connected_nodes.contains(&n.rel_path)
        })
        .map(|n| n.rel_path.clone())
        .collect();
    orphan_notes.sort();
    broken_links.sort_by(|a, b| a.source_rel.cmp(&b.source_rel).then_with(|| a.target_raw.cmp(&b.target_raw)));

    nodes.sort_by(|a, b| a.category.cmp(&b.category).then_with(|| a.rel_path.cmp(&b.rel_path)));
    (KnowledgeGraph { nodes, edges }, broken_links, orphan_notes)
}

pub fn build_knowledge_graph(vault_path: &Path) -> KnowledgeGraph {
    build_knowledge_graph_with_health(vault_path).0
}

pub fn find_backlinks(vault_path: &Path, target_rel: &str) -> BacklinksReport {
    let graph = build_knowledge_graph(vault_path);
    let mut outgoing = Vec::new();
    let mut incoming = Vec::new();
    let mut superseded_by = None;
    let mut supersedes = Vec::new();

    for e in graph.edges {
        if e.source == target_rel {
            if e.kind == "supersedes" {
                superseded_by = Some(e.target);
            } else {
                outgoing.push(e.target);
            }
        } else if e.target == target_rel {
            if e.kind == "supersedes" {
                supersedes.push(e.source);
            } else {
                incoming.push(e.source);
            }
        }
    }

    BacklinksReport {
        rel_path: target_rel.to_string(),
        outgoing,
        incoming,
        superseded_by,
        supersedes,
    }
}

/// Real stdio MCP JSON-RPC session: initialize -> tools/list (and optional tools/call).
fn run_mcp_stdio_session(
    resolved: &ResolvedMcpSpec,
    tool_call: Option<(&str, JsonValue)>,
    timeout: Duration,
) -> Result<(Vec<String>, Option<JsonValue>)> {
    let mut cmd = Command::new(&resolved.command);
    cmd.args(&resolved.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (k, v) in &resolved.env {
        cmd.env(k, v);
    }

    let mut child = cmd.spawn().with_context(|| {
        format!(
            "Failed to spawn MCP server: {} {:?}",
            resolved.command, resolved.args
        )
    })?;

    let mut stdin = child.stdin.take().context("MCP child missing stdin")?;
    let stdout = child.stdout.take().context("MCP child missing stdout")?;

    let (tx, rx) = mpsc::channel::<String>();
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });

    let wait_for_id = |target_id: u64, deadline: Instant| -> Result<JsonValue> {
        loop {
            let now = Instant::now();
            if now >= deadline {
                anyhow::bail!("Timed out waiting for MCP JSON-RPC response id={target_id}");
            }
            let remaining = deadline.saturating_duration_since(now);
            match rx.recv_timeout(remaining) {
                Ok(line) => {
                    let trimmed = line.trim();
                    if !trimmed.starts_with('{') {
                        continue;
                    }
                    if let Ok(val) = serde_json::from_str::<JsonValue>(trimmed) {
                        if val.get("id").and_then(|v| v.as_u64()) == Some(target_id) {
                            return Ok(val);
                        }
                    }
                }
                Err(_) => {
                    anyhow::bail!("MCP server closed stdout before responding to id={target_id}")
                }
            }
        }
    };

    let deadline = Instant::now() + timeout;

    writeln!(
        stdin,
        "{}",
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "memorydeck", "version": "0.2.0" }
            }
        })
    )?;
    stdin.flush()?;
    let _ = wait_for_id(1, deadline)?;

    writeln!(
        stdin,
        "{}",
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized", "params": {} })
    )?;

    writeln!(
        stdin,
        "{}",
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} })
    )?;
    stdin.flush()?;
    let list_resp = wait_for_id(2, deadline)?;

    let tools: Vec<String> = list_resp
        .get("result")
        .and_then(|r| r.get("tools"))
        .and_then(|t| t.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let mut call_result = None;
    if let Some((requested_tool, arguments)) = tool_call {
        let effective_tool = if requested_tool == "bm_search"
            && !tools.iter().any(|t| t == "bm_search")
            && tools.iter().any(|t| t == "search_notes")
        {
            "search_notes"
        } else {
            requested_tool
        };
        writeln!(
            stdin,
            "{}",
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": effective_tool, "arguments": arguments }
            })
        )?;
        stdin.flush()?;
        call_result = Some(wait_for_id(3, deadline)?);
    }

    let _ = child.kill();
    let _ = child.wait();
    Ok((tools, call_result))
}

pub fn probe_mcp_health(
    vault_path: &Path,
    repo_path: Option<&Path>,
    spec: &McpServerSpec,
) -> McpHealthReport {
    let start = Instant::now();
    let index_dir_path = expand_path(&spec.index_dir, Some(vault_path));
    let resolved = match ensure_mcp_index_ready(vault_path, repo_path, spec) {
        Ok(r) => r,
        Err(e) => {
            let hybrid_status =
                detect_ollama_status(&index_dir_path, &spec.ollama_url, &spec.embedding_model);
            return McpHealthReport {
                reachable: false,
                engine_active: spec.engine.clone(),
                command: String::new(),
                args: Vec::new(),
                index_dir: spec.index_dir.clone(),
                index_outside_vault: false,
                tool_count: 0,
                tools: Vec::new(),
                latency_ms: start.elapsed().as_millis() as u64,
                message: format!("MCP index initialization failed: {e}"),
                hybrid_status,
            };
        }
    };

    let idx = PathBuf::from(&resolved.index_dir);
    let index_outside_vault = !idx.starts_with(vault_path);
    let hybrid_status = detect_ollama_status(&idx, &spec.ollama_url, &spec.embedding_model);

    match run_mcp_stdio_session(&resolved, None, Duration::from_secs(20)) {
        Ok((tools, _)) => McpHealthReport {
            reachable: !tools.is_empty(),
            engine_active: resolved.engine_active,
            command: resolved.command,
            args: resolved.args,
            index_dir: resolved.index_dir,
            index_outside_vault,
            tool_count: tools.len(),
            tools,
            latency_ms: start.elapsed().as_millis() as u64,
            message: if hybrid_status.model_ready {
                format!(
                    "Native Hybrid MCP online (FTS5 + Ollama {} · {} vectors)",
                    hybrid_status.active_model.as_deref().unwrap_or("embed"),
                    hybrid_status.indexed_vectors
                )
            } else {
                "Native MCP handshake succeeded over stdio (FTS5 BM25 active)".to_string()
            },
            hybrid_status,
        },
        Err(e) => McpHealthReport {
            reachable: false,
            engine_active: resolved.engine_active,
            command: resolved.command,
            args: resolved.args,
            index_dir: resolved.index_dir,
            index_outside_vault,
            tool_count: 0,
            tools: Vec::new(),
            latency_ms: start.elapsed().as_millis() as u64,
            message: format!("MCP probe failed: {e}"),
            hybrid_status,
        },
    }
}

pub fn live_mcp_search(
    vault_path: &Path,
    repo_path: Option<&Path>,
    spec: &McpServerSpec,
    query: &str,
) -> Result<McpSearchResponse> {
    let start = Instant::now();
    let resolved = ensure_mcp_index_ready(vault_path, repo_path, spec)?;
    let index_dir = PathBuf::from(&resolved.index_dir);

    let (search_mode, hits) = search_vault_hybrid(
        vault_path,
        &index_dir,
        Some(&spec.ollama_url),
        Some(&spec.embedding_model),
        query,
        10,
        None,
        None,
    )
    .unwrap_or_else(|_| ("FTS5 BM25".to_string(), vec![]));

    let (tool_name, tool_args) = if resolved.engine_active == "basic-memory" {
        (
            "bm_search",
            json!({ "query": query, "project": spec.project_name }),
        )
    } else {
        ("memorydeck_find", json!({ "q": query, "k": 5 }))
    };

    let raw_mcp_output = match run_mcp_stdio_session(
        &resolved,
        Some((tool_name, tool_args)),
        Duration::from_secs(20),
    ) {
        Ok((_, Some(resp))) => resp
            .get("result")
            .and_then(|r| r.get("content"))
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|item| item.get("text"))
            .and_then(|t| t.as_str())
            .map(|s| s.to_string())
            .or_else(|| Some(serde_json::to_string_pretty(&resp).unwrap_or_default())),
        Ok((_, None)) => None,
        Err(e) => Some(format!("MCP live call warning: {e}")),
    };

    Ok(McpSearchResponse {
        engine_used: resolved.engine_active,
        search_mode,
        query: query.to_string(),
        latency_ms: start.elapsed().as_millis() as u64,
        raw_mcp_output,
        hits,
    })
}

/// Fast in-process hybrid search for Desktop UI, Command Palette & Tray Popover.
/// Skips full disk WalkDir when the vault watcher reports no changes (sub-3ms SQLite queries!)
/// and skips Ollama network embeddings on 2-character UI prefixes.
pub fn search_vault_fast(
    vault_path: &Path,
    spec: &McpServerSpec,
    query: &str,
) -> Result<McpSearchResponse> {
    let start = Instant::now();
    let index_dir = expand_path(&spec.index_dir, Some(vault_path));
    let db_missing = !index_dir.join("memorydeck_fts5.db").is_file();
    if !index_dir.starts_with(vault_path) && (db_missing || consume_index_dirty()) {
        let _ = fs::create_dir_all(&index_dir);
        let _ = index_vault_hybrid_if_changed(
            vault_path,
            &index_dir,
            Some(&spec.ollama_url),
            Some(&spec.embedding_model),
        );
    }

    let use_semantic = query.trim().chars().count() >= 3;
    let (search_mode, hits) = search_vault_hybrid(
        vault_path,
        &index_dir,
        if use_semantic { Some(&spec.ollama_url) } else { None },
        if use_semantic { Some(&spec.embedding_model) } else { None },
        query,
        10,
        None,
        None,
    )
    .unwrap_or_else(|_| ("FTS5 BM25".to_string(), vec![]));

    Ok(McpSearchResponse {
        engine_used: spec.engine.clone(),
        search_mode,
        query: query.to_string(),
        latency_ms: start.elapsed().as_millis() as u64,
        raw_mcp_output: None,
        hits,
    })
}

fn strip_yaml_frontmatter(raw: &str) -> String {
    let norm = raw.replace("\r\n", "\n");
    if !norm.starts_with("---\n") {
        return norm;
    }
    if let Some(end_rel) = norm[4..].find("\n---") {
        let after_idx = 4 + end_rel + 4;
        let rest = &norm[after_idx..];
        if rest.is_empty() || rest.starts_with('\n') {
            return rest.trim_start_matches('\n').to_string();
        }
    }
    norm
}

fn clean_snippet_preview(raw: &str) -> String {
    let cleaned = raw
        .replace("**", "")
        .replace("__", "")
        .replace("[[", "")
        .replace("]]", "")
        .replace('`', "")
        .replace("### ", "")
        .replace("## ", "")
        .replace("# ", "")
        .replace("> ", "");
    cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(185)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::{bootstrap_fresh_vault, scan_memory_notes, scan_sources};
    use tempfile::tempdir;

    #[test]
    fn test_organized_sources_separate_from_memory() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        let rel = write_structured_memory_note(
            &vault,
            "source",
            "attention-is-all-you-need",
            "Attention Is All You Need",
            "## TL;DR\nIntroduces the Transformer architecture.",
            "codex",
            &["#paper".to_string(), "transformers".to_string()],
            None,
        )
        .unwrap();
        assert_eq!(rel, "06_sources/attention-is-all-you-need.md");
        assert!(vault.join(&rel).is_file());

        let sources = scan_sources(&vault).unwrap();
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].id, "SRC-attention-is-all-you-need");
        assert_eq!(sources[0].tags, vec!["paper", "transformers"]);

        // Sources must NOT bleed into 02_memory/ scan
        let memory = scan_memory_notes(&vault).unwrap();
        assert!(memory.iter().all(|m| !m.rel_path.starts_with("06_sources/")));

        let graph = build_knowledge_graph(&vault);
        let node = graph.nodes.iter().find(|n| n.rel_path == rel).unwrap();
        assert_eq!(node.category, "source");
    }

    #[test]
    fn test_fresh_vault_bootstrap_memory_supersede_graph_and_fts5_search() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let index = dir.path().join("index");

        assert!(bootstrap_fresh_vault(&vault, "test-mac").unwrap());
        // Second call is a no-op
        assert!(!bootstrap_fresh_vault(&vault, "test-mac").unwrap());

        // Write a new decision that supersedes ADR-001-unified-memory-vault
        let rel = write_structured_memory_note(
            &vault,
            "decision",
            "002-rust-hybrid-mcp",
            "Use Native Rust Hybrid MCP",
            "Replaces external Python indexer with [[01_context/system_patterns]] FTS5 + Ollama RRF.",
            "codex",
            &["rust".to_string(), "mcp".to_string()],
            Some("ADR-001-unified-memory-vault"),
        )
        .unwrap();
        assert_eq!(rel, "02_memory/decisions/002-rust-hybrid-mcp.md");

        // Verify atomic supersession
        let old_raw =
            fs::read_to_string(vault.join("02_memory/decisions/ADR-001-unified-memory-vault.md"))
                .unwrap();
        assert!(old_raw.contains("status: \"superseded\""));
        assert!(old_raw.contains("superseded_by: \"ADR-002-rust-hybrid-mcp\""));

        // Verify knowledge graph & backlinks
        let graph = build_knowledge_graph(&vault);
        assert!(graph.nodes.len() >= 5);
        assert!(graph.edges.iter().any(|e| e.kind == "supersedes"));
        assert!(graph.edges.iter().any(|e| e.kind == "wikilink"));

        let bl = find_backlinks(&vault, &rel);
        assert!(bl
            .supersedes
            .iter()
            .any(|s| s.contains("ADR-001-unified-memory-vault")));
        assert!(bl
            .outgoing
            .iter()
            .any(|s| s.contains("01_context/system_patterns.md")));

        // Verify SQLite FTS5 indexing & search
        let stats = index_vault_hybrid(&vault, &index, None, None).unwrap();
        assert!(stats.total_notes >= 5);
        let (mode, hits) = search_vault_hybrid(
            &vault,
            &index,
            None,
            None,
            "Rust Hybrid MCP",
            5,
            None,
            None,
        )
        .unwrap();
        assert!(mode.contains("FTS5"));
        assert!(!hits.is_empty());
        assert_eq!(hits[0].rel_path, rel);

        // Verify YAML frontmatter tags and note IDs are searchable in FTS5
        let (_, tag_hits) = search_vault_hybrid(&vault, &index, None, None, "rust", 5, None, None).unwrap();
        assert!(tag_hits.iter().any(|h| h.rel_path == rel));

        // Verify superseded notes rank strictly below active notes with identical keywords
        let (_, rank_hits) = search_vault_hybrid(
            &vault,
            &index,
            None,
            None,
            "MemoryDeck",
            10,
            Some("02_memory/"),
            None,
        )
        .unwrap();
        if let (Some(active_pos), Some(sup_pos)) = (
            rank_hits.iter().position(|h| h.rel_path == rel),
            rank_hits.iter().position(|h| h.rel_path.contains("ADR-001")),
        ) {
            assert!(active_pos < sup_pos, "Active note must rank above superseded note");
        }
    }

    #[test]
    fn test_vault_health_detects_broken_links_orphans_and_append_safety() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        let rel = write_structured_memory_note(
            &vault,
            "fact",
            "orphan-with-broken-link",
            "Orphan Fact",
            "Mentions [[nonexistent-target]] but has no valid links.",
            "agent",
            &["quantumtag".to_string()],
            None,
        )
        .unwrap();

        let (_, broken, orphans) = build_knowledge_graph_with_health(&vault);
        assert!(broken
            .iter()
            .any(|b| b.source_rel == rel && b.target_raw == "nonexistent-target"));
        assert!(orphans.contains(&rel));

        // Append works safely on active_context.md and blocks protected AGENTS.md
        assert!(append_to_vault_note(&vault, "AGENTS.md", "illegal").is_err());
        assert!(append_to_vault_note(&vault, "../escape.md", "illegal").is_err());
        let appended = append_to_vault_note(
            &vault,
            "04_progress/active_context.md",
            "- Verified O(1) incremental indexing.",
        )
        .unwrap();
        assert_eq!(appended, "04_progress/active_context.md");
        let raw = fs::read_to_string(vault.join("04_progress/active_context.md")).unwrap();
        assert!(raw.contains("Verified O(1) incremental indexing."));
    }
}
