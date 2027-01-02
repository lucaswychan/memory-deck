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
use std::sync::{mpsc, Arc, Mutex, RwLock};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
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
    #[serde(default)]
    pub remote_url: Option<String>,
    #[serde(skip_serializing, default)]
    pub bearer_token: Option<String>,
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
    #[serde(default)]
    pub confidence: String, // "" | "confirmed" | "hypothesis"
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
pub struct BloatedNote {
    pub rel_path: String,
    pub char_count: usize,
    pub reason: String, // "exceeds_6k_embed_window" | "oversized_source_card" | "larger_than_linked_sources" | "root_budget"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HighDriftNote {
    pub rel_path: String,
    pub title: String,
    pub read_count: usize,
    pub age_days: i64,
    pub confidence: String,
    pub reason: String, // "frequently_read_hypothesis" | "hot_and_stale"
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NoteAccessStat {
    pub rel_path: String,
    pub read_count: usize,
    pub find_hit_count: usize,
    pub first_seen_at: i64,
    pub last_read_at: i64,
    pub last_hit_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultHealthReport {
    pub broken_links: Vec<BrokenLink>,
    pub orphan_notes: Vec<String>,
    pub invalid_skills: Vec<String>,
    pub stale_claims: Vec<String>,
    #[serde(default)]
    pub bloated_notes: Vec<BloatedNote>,
    #[serde(default)]
    pub high_drift_notes: Vec<HighDriftNote>,
    #[serde(default)]
    pub cold_memory_pointers: Vec<String>,
    #[serde(default)]
    pub creation_spike_warning: Option<String>,
    pub total_issues: usize,
}

pub const MCP_INSTRUCTIONS: &str = "MemoryDeck shared memory: call memorydeck_find first; memorydeck_read(section|lines) for excerpts; memorydeck_write(confidence,evidence) and memorydeck_claim to persist.";

pub fn mcp_tool_definitions() -> JsonValue {
    json!([
        {
            "name": "memorydeck_find",
            "description": "Search or inspect shared memory. mode: search(default)|list|backlinks|status.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "q": { "type": "string", "description": "Query or path" },
                    "mode": { "type": "string", "enum": ["search", "list", "backlinks", "status"] },
                    "k": { "type": "integer", "description": "Max hits (default 5)" },
                    "folder": { "type": "string" },
                    "status": { "type": "string", "enum": ["active", "superseded"] }
                }
            }
        },
        {
            "name": "memorydeck_read",
            "description": "Read a note by path with optional section or line range (cap 2400 chars).",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "section": { "type": "string", "description": "Heading substring" },
                    "lines": { "type": "string", "description": "Line range e.g. 1-45" },
                    "max_chars": { "type": "integer" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "memorydeck_write",
            "description": "Create (decision|fact|lesson -> 02_memory/, source -> 06_sources/, journal) or append (mode=append, path) a note.",
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": false,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["decision", "fact", "lesson", "source", "journal"] },
                    "mode": { "type": "string", "enum": ["create", "append"] },
                    "path": { "type": "string", "description": "Target path for append" },
                    "slug": { "type": "string" },
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "agent": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "supersedes": { "type": "string" },
                    "confidence": { "type": "string", "enum": ["confirmed", "hypothesis"] },
                    "evidence": { "type": "string" }
                },
                "required": ["body"]
            }
        },
        {
            "name": "memorydeck_claim",
            "description": "Atomic task locks in 04_progress/claims/. op: list|lock|release|rm.",
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "op": { "type": "string", "enum": ["list", "lock", "release", "rm"] },
                    "id": { "type": "string" },
                    "agent": { "type": "string" },
                    "branch": { "type": "string" },
                    "note": { "type": "string" }
                },
                "required": ["op"]
            }
        }
    ])
}

/// Compact JSON payload size of our 4 MCP tool schemas plus initialize instructions.
pub fn builtin_mcp_schema_bytes() -> usize {
    let tools_json = serde_json::to_string(&mcp_tool_definitions()).unwrap_or_default();
    tools_json.len() + MCP_INSTRUCTIONS.len()
}

/// Live measured BPE token estimate for our 4 multiplexed MCP tools (calibrated: 2,462B ≈ 476 tok).
pub fn builtin_mcp_schema_tokens_est() -> usize {
    let bytes = builtin_mcp_schema_bytes();
    (bytes * 100 + 516) / 517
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
    let n = a.len();
    if n != b.len() || n == 0 {
        return 0.0;
    }
    // 4-way unrolled accumulator so LLVM emits ARM NEON / AVX FMA instructions cleanly
    let mut s0 = 0.0_f32;
    let mut s1 = 0.0_f32;
    let mut s2 = 0.0_f32;
    let mut s3 = 0.0_f32;
    let chunks = n / 4;
    let mut i = 0usize;
    for _ in 0..chunks {
        s0 += a[i] * b[i];
        s1 += a[i + 1] * b[i + 1];
        s2 += a[i + 2] * b[i + 2];
        s3 += a[i + 3] * b[i + 3];
        i += 4;
    }
    let mut rem = (s0 + s1) + (s2 + s3);
    while i < n {
        rem += a[i] * b[i];
        i += 1;
    }
    rem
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
    let user_app_bin =
        crate::config::home_dir().join("Applications/MemoryDeck.app/Contents/MacOS/memorydeck-mcp");
    if user_app_bin.is_file() {
        return Some(user_app_bin);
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

    if spec.engine == "remote-http" {
        let creds = crate::cloud_sync::load_cloud_credentials();
        let raw_url = spec
            .remote_url
            .as_deref()
            .filter(|u| !u.trim().is_empty())
            .unwrap_or(creds.url.as_str());
        let norm_url = crate::cloud_sync::normalize_cloud_mcp_url(raw_url)?;
        // Only pair the local Bearer token when manifest remote_url matches locally-saved credentials URL
        let creds_url_norm = crate::cloud_sync::normalize_cloud_mcp_url(&creds.url).ok();
        let token = if !creds.token.trim().is_empty()
            && creds_url_norm.as_deref() == Some(norm_url.as_str())
        {
            Some(creds.token.trim().to_string())
        } else {
            None
        };
        let proxy_bin = resolve_builtin_mcp_binary(repo_path)
            .unwrap_or_else(|| state_dir().join("bin").join("memorydeck-mcp"));

        return Ok(ResolvedMcpSpec {
            engine_active: "remote-http".to_string(),
            server_id: spec.server_id.clone(),
            command: proxy_bin.to_string_lossy().to_string(),
            args: vec!["--remote".to_string(), norm_url.clone()],
            env: BTreeMap::new(),
            index_dir: index_dir_str,
            remote_url: Some(norm_url),
            bearer_token: token,
        });
    }

    if spec.engine == "basic-memory" {
        // Resolve uvx strictly from trusted system paths (never execute arbitrary synced manifest paths)
        let uvx_abs = resolve_binary_abs("uvx");

        if let Some(uvx_bin) = uvx_abs {
            let mut env: BTreeMap<String, String> = spec
                .extra_env
                .iter()
                .filter(|(k, _)| {
                    let ku = k.to_ascii_uppercase();
                    !(ku.starts_with("DYLD_")
                        || ku.starts_with("LD_")
                        || matches!(
                            ku.as_str(),
                            "PATH" | "PYTHONPATH" | "NODE_OPTIONS" | "BASH_ENV" | "ENV" | "ZDOTDIR" | "IFS"
                        ))
                })
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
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
                remote_url: None,
                bearer_token: None,
            });
        }
    }

    // Primary / native Rust Hybrid FTS5 + Ollama MCP binary
    let fts_bin = resolve_builtin_mcp_binary(repo_path)
        .unwrap_or_else(|| state_dir().join("bin").join("memorydeck-mcp"));
    let mut env = BTreeMap::new();
    env.insert(
        "MEMORYDECK_DIR".to_string(),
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
            "--dir".to_string(),
            vault_path.to_string_lossy().to_string(),
            "--index-dir".to_string(),
            index_dir_str.clone(),
        ],
        env,
        index_dir: index_dir_str,
        remote_url: None,
        bearer_token: None,
    })
}

fn open_sqlite_conn(db_path: &Path) -> rusqlite::Result<Connection> {
    if let Some(parent) = db_path.parent() {
        let _ = crate::config::ensure_private_dir(parent);
    }
    let conn = Connection::open(db_path)?;
    crate::config::set_private_file_mode(db_path);
    let _ = conn.busy_timeout(Duration::from_millis(2500));
    let _ = conn.execute_batch(
        "PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16384;
         PRAGMA mmap_size = 67108864;",
    );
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
    let resp = match crate::local_http::get_json(&url, &[], Duration::from_millis(180), true) {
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

fn ollama_embed_text_with_timeout(
    ollama_url: &str,
    model: &str,
    text: &str,
    timeout: Duration,
) -> Result<Vec<f32>> {
    let base = ollama_url.trim_end_matches('/');
    let truncated: String = text.chars().take(6000).collect();

    // Modern Ollama /api/embed endpoint (keep_alive keeps model resident in Metal RAM)
    let payload1 = json!({ "model": model, "input": truncated, "keep_alive": "30m" });
    match crate::local_http::post_json(
        &format!("{base}/api/embed"),
        &[],
        Some(&payload1),
        timeout,
        true,
    ) {
        Ok(resp) if resp.is_success() => {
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
            anyhow::bail!("Ollama /api/embed returned invalid payload for '{model}'")
        }
        Ok(resp) if resp.status == 404 => {
            // Only fall back to legacy /api/embeddings on older Ollama builds where /api/embed is 404
            let payload2 = json!({ "model": model, "prompt": truncated, "keep_alive": "30m" });
            let resp2 = crate::local_http::post_json(
                &format!("{base}/api/embeddings"),
                &[],
                Some(&payload2),
                timeout,
                true,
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
            anyhow::bail!("Ollama /api/embeddings failed for model '{model}'")
        }
        Ok(resp) => anyhow::bail!("Ollama /api/embed returned HTTP {}", resp.status),
        Err(e) => Err(e),
    }
}

fn ollama_embed_text(ollama_url: &str, model: &str, text: &str) -> Result<Vec<f32>> {
    ollama_embed_text_with_timeout(ollama_url, model, text, Duration::from_secs(12))
}

/// Pull an Ollama embedding model cleanly (1-click upgrade in MemoryDeck UI).
pub fn pull_ollama_model(model: &str) -> Result<String> {
    let clean = model.trim();
    if clean.is_empty()
        || clean.len() > 128
        || clean.starts_with('-')
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-'))
    {
        anyhow::bail!("Invalid Ollama model name");
    }
    let ollama = resolve_binary_abs("ollama")
        .context("Ollama CLI not found on this Mac (install from https://ollama.com)")?;
    let out = Command::new(ollama).args(["pull", clean]).output()?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        anyhow::bail!("ollama pull {clean} failed: {stderr}");
    }
    Ok(format!("Pulled local embedding model '{clean}' successfully"))
}

const SQLITE_SCHEMA_VERSION: i64 = 4;

fn ensure_sqlite_schema(conn: &Connection) -> Result<()> {
    let cur_ver: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap_or(0);
    if cur_ver >= SQLITE_SCHEMA_VERSION {
        return Ok(());
    }
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         CREATE TABLE IF NOT EXISTS notes_meta (
             rel_path TEXT PRIMARY KEY,
             title TEXT NOT NULL,
             mtime INTEGER NOT NULL,
             file_size INTEGER NOT NULL DEFAULT 0,
             content_hash TEXT NOT NULL DEFAULT '',
             note_type TEXT NOT NULL DEFAULT '',
             status TEXT NOT NULL DEFAULT 'active',
             confidence TEXT NOT NULL DEFAULT ''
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
         );
         CREATE TABLE IF NOT EXISTS note_access_stats (
             rel_path TEXT PRIMARY KEY,
             read_count INTEGER NOT NULL DEFAULT 0,
             find_hit_count INTEGER NOT NULL DEFAULT 0,
             first_seen_at INTEGER NOT NULL DEFAULT 0,
             last_read_at INTEGER NOT NULL DEFAULT 0,
             last_hit_at INTEGER NOT NULL DEFAULT 0
         );",
    )?;
    // Upgrade older tables safely if columns are missing
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN note_type TEXT NOT NULL DEFAULT ''", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN status TEXT NOT NULL DEFAULT 'active'", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN confidence TEXT NOT NULL DEFAULT ''", []);
    let _ = conn.execute("ALTER TABLE notes_meta ADD COLUMN mtime_ns TEXT NOT NULL DEFAULT ''", []);
    let _ = conn.execute("ALTER TABLE query_embed_cache ADD COLUMN used_at INTEGER NOT NULL DEFAULT 0", []);
    conn.execute_batch(&format!("PRAGMA user_version = {SQLITE_SCHEMA_VERSION};"))?;
    Ok(())
}

/// Record a lightweight MCP tool telemetry row and optional per-note access counters
/// in a single bounded transaction (<0.2ms). Never called by desktop UI keystroke searches.
pub fn record_mcp_event_with_paths(
    index_dir: &Path,
    tool: &str,
    mode: &str,
    target: &str,
    hits: usize,
    latency_ms: u64,
    chars_returned: usize,
    read_path: Option<&str>,
    hit_paths: &[String],
) {
    let db_path = index_dir.join("memorydeck_fts5.db");
    let _ = fs::create_dir_all(index_dir);
    let Ok(mut conn) = open_sqlite_conn(&db_path) else {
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

    let Ok(tx) = conn.transaction() else {
        return;
    };
    let _ = tx.execute(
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
    let _ = tx.execute(
        "DELETE FROM mcp_events WHERE id NOT IN (SELECT id FROM mcp_events ORDER BY id DESC LIMIT 200)",
        [],
    );
    if let Some(rp) = read_path.map(|s| s.trim().trim_start_matches("./")).filter(|s| !s.is_empty()) {
        let _ = tx.execute(
            "INSERT INTO note_access_stats (rel_path, read_count, find_hit_count, first_seen_at, last_read_at, last_hit_at)
             VALUES (?1, 1, 0, ?2, ?2, 0)
             ON CONFLICT(rel_path) DO UPDATE SET
               read_count = read_count + 1,
               first_seen_at = CASE WHEN first_seen_at = 0 THEN ?2 ELSE first_seen_at END,
               last_read_at = ?2",
            params![rp, ts],
        );
    }
    if !hit_paths.is_empty() {
        if let Ok(mut stmt) = tx.prepare(
            "INSERT INTO note_access_stats (rel_path, read_count, find_hit_count, first_seen_at, last_read_at, last_hit_at)
             VALUES (?1, 0, 1, ?2, 0, ?2)
             ON CONFLICT(rel_path) DO UPDATE SET
               find_hit_count = find_hit_count + 1,
               first_seen_at = CASE WHEN first_seen_at = 0 THEN ?2 ELSE first_seen_at END,
               last_hit_at = ?2",
        ) {
            for hp in hit_paths {
                let clean = hp.trim().trim_start_matches("./");
                if !clean.is_empty() {
                    let _ = stmt.execute(params![clean, ts]);
                }
            }
        }
    }
    let _ = tx.commit();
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
    record_mcp_event_with_paths(
        index_dir,
        tool,
        mode,
        target,
        hits,
        latency_ms,
        chars_returned,
        None,
        &[],
    );
}

/// Load persisted per-note agent access counters plus aggregate warmup metrics
/// `(stats_by_path, total_reads, oldest_first_seen_unix)`.
pub fn get_note_access_stats(index_dir: &Path) -> (HashMap<String, NoteAccessStat>, usize, i64) {
    let db_path = index_dir.join("memorydeck_fts5.db");
    if !db_path.is_file() {
        return (HashMap::new(), 0, 0);
    }
    let Ok(conn) = open_sqlite_conn(&db_path) else {
        return (HashMap::new(), 0, 0);
    };
    if ensure_sqlite_schema(&conn).is_err() {
        return (HashMap::new(), 0, 0);
    }
    let mut map = HashMap::new();
    let mut total_reads = 0usize;
    let mut oldest_seen = i64::MAX;
    if let Ok(mut stmt) = conn.prepare(
        "SELECT rel_path, read_count, find_hit_count, first_seen_at, last_read_at, last_hit_at
         FROM note_access_stats",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok(NoteAccessStat {
                rel_path: r.get(0)?,
                read_count: r.get::<_, i64>(1)?.max(0) as usize,
                find_hit_count: r.get::<_, i64>(2)?.max(0) as usize,
                first_seen_at: r.get(3)?,
                last_read_at: r.get(4)?,
                last_hit_at: r.get(5)?,
            })
        }) {
            for stat in rows.flatten() {
                total_reads += stat.read_count;
                if stat.first_seen_at > 0 && stat.first_seen_at < oldest_seen {
                    oldest_seen = stat.first_seen_at;
                }
                map.insert(stat.rel_path.clone(), stat);
            }
        }
    }
    let oldest = if oldest_seen == i64::MAX { 0 } else { oldest_seen };
    (map, total_reads, oldest)
}

/// Find active `02_memory/` note pairs whose existing Ollama embeddings have cosine >= `threshold`.
pub fn find_semantic_duplicate_pairs(
    index_dir: &Path,
    threshold: f32,
) -> Vec<(String, String, f32)> {
    let db_path = index_dir.join("memorydeck_fts5.db");
    if !db_path.is_file() {
        return Vec::new();
    }
    let Ok(conn) = open_sqlite_conn(&db_path) else {
        return Vec::new();
    };
    if ensure_sqlite_schema(&conn).is_err() {
        return Vec::new();
    }
    let active_model: Option<String> = conn
        .query_row("SELECT model FROM notes_embeddings LIMIT 1", [], |r| r.get(0))
        .ok();
    let Some(model) = active_model else {
        return Vec::new();
    };
    let mut docs: Vec<(String, Vec<f32>)> = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT e.rel_path, e.vector
         FROM notes_embeddings e
         LEFT JOIN notes_meta m ON m.rel_path = e.rel_path
         WHERE e.model = ?1
           AND e.rel_path LIKE '02_memory/%'
           AND e.rel_path NOT LIKE '02_memory/templates/%'
           AND COALESCE(m.status, 'active') = 'active'",
    ) {
        if let Ok(rows) = stmt.query_map(params![model], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
        }) {
            for (rel, blob) in rows.flatten() {
                let v = blob_to_vec(&blob);
                if !v.is_empty() {
                    docs.push((rel, v));
                }
            }
        }
    }
    docs.sort_by(|a, b| a.0.cmp(&b.0));
    let mut pairs = Vec::new();
    for i in 0..docs.len() {
        for j in (i + 1)..docs.len() {
            let sim = dot_product(&docs[i].1, &docs[j].1);
            if sim >= threshold {
                pairs.push((
                    docs[i].0.clone(),
                    docs[j].0.clone(),
                    (sim * 1000.0).round() / 1000.0,
                ));
            }
        }
    }
    pairs.sort_by(|a, b| {
        b.2.partial_cmp(&a.2)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });
    pairs.truncate(12);
    pairs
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
    if let Some(conf) = f.get("confidence").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
        parts.push(conf.trim().to_string());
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

    // Bump index_schema_v once so older DBs seamlessly pick up confidence + frontmatter tags/IDs
    let schema_ver: Option<String> = conn
        .query_row(
            "SELECT value FROM index_state WHERE key = 'schema_v'",
            [],
            |r| r.get(0),
        )
        .ok();
    let force_full_fts = schema_ver.as_deref() != Some("4");

    // Existing metadata keyed by rel_path: (mtime_ns, file_size, content_hash, title)
    let mut existing_meta: HashMap<String, (String, i64, String, String)> = HashMap::new();
    if !force_full_fts {
        let mut stmt = conn.prepare(
            "SELECT rel_path, COALESCE(mtime_ns, ''), file_size, content_hash, title FROM notes_meta",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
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
    // Upserts: (rel_path, title, mtime_secs, mtime_ns, file_size, hash, note_type, status, confidence, fts_body)
    let mut changed_notes: Vec<(String, String, i64, String, i64, String, String, String, String, String)> =
        Vec::new();
    // All markdown paths that may still need embeddings (only read if embedding missing/stale)
    let mut all_md_candidates: Vec<(String, PathBuf, String, String)> = Vec::new();

    for entry in WalkDir::new(vault_path).into_iter().filter_entry(|e| {
        if e.depth() == 0 {
            return true;
        }
        let name = e.file_name().to_string_lossy();
        !name.starts_with('.')
            && !matches!(
                name.as_ref(),
                "node_modules" | "registry" | "scripts"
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
        if fname.starts_with('.') || fname.contains(".sync-conflict-") {
            continue;
        }
        // Restrict index strictly to readable non-hidden Markdown notes (matching memorydeck_read scope)
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext != "md" {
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
        let dur_since_epoch = meta_fs
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .unwrap_or_default();
        let mtime = dur_since_epoch.as_secs() as i64;
        let mtime_ns = dur_since_epoch.as_nanos().to_string();
        let file_size = meta_fs.len() as i64;

        // O(1) skip unchanged files without reading disk (nanosecond precision prevents same-second staleness)
        if let Some((old_mtime_ns, old_size, old_hash, old_title)) = existing_meta.get(&rel_path) {
            if !old_mtime_ns.is_empty()
                && *old_mtime_ns == mtime_ns
                && *old_size == file_size
                && !old_hash.is_empty()
            {
                all_md_candidates.push((
                    rel_path,
                    path.to_path_buf(),
                    old_title.clone(),
                    old_hash.clone(),
                ));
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
        let confidence = normalize_confidence(
            fm.as_ref()
                .and_then(|f| f.get("confidence").and_then(|v| v.as_str())),
        )
        .unwrap_or_default()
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
            rel_path, title, mtime, mtime_ns, file_size, hash, note_type, status, confidence,
            fts_body,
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
            "INSERT OR REPLACE INTO notes_meta (rel_path, title, mtime, mtime_ns, file_size, content_hash, note_type, status, confidence)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )?;
        let mut insert_fts =
            tx.prepare("INSERT INTO notes_fts (rel_path, title, body) VALUES (?1, ?2, ?3)")?;
        for (rel, title, mtime, mtime_ns, file_size, hash, ntype, status, confidence, body) in
            &changed_notes
        {
            if !force_full_fts {
                del_fts.execute(params![rel])?;
            }
            insert_meta.execute(params![
                rel, title, mtime, mtime_ns, file_size, hash, ntype, status, confidence
            ])?;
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
            "INSERT OR REPLACE INTO index_state (key, value) VALUES ('schema_v', '4')",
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
                .map(|c| (c.0.as_str(), c.9.as_str()))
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

struct ExactBodyHit {
    rank: usize,
    title: String,
    snippet: String,
    status: String,
    mtime: i64,
    confidence: String,
    exact_in_body: bool,
}

fn normalize_numeric_separators_lower(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    for (i, &ch) in chars.iter().enumerate() {
        if (ch == ',' || ch == '_')
            && i > 0
            && i + 1 < chars.len()
            && chars[i - 1].is_ascii_digit()
            && chars[i + 1].is_ascii_digit()
        {
            continue;
        }
        for lc in ch.to_lowercase() {
            out.push(lc);
        }
    }
    out
}

fn find_ascii_ci(haystack: &[u8], needle_lower: &[u8]) -> Option<usize> {
    let nlen = needle_lower.len();
    if nlen == 0 || nlen > haystack.len() {
        return None;
    }
    let first = needle_lower[0];
    let limit = haystack.len() - nlen;
    let mut i = 0;
    while i <= limit {
        if haystack[i].to_ascii_lowercase() == first {
            let mut matched = true;
            for j in 1..nlen {
                if haystack[i + j].to_ascii_lowercase() != needle_lower[j] {
                    matched = false;
                    break;
                }
            }
            if matched {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn find_numeric_folded_ascii_ci(haystack: &str, needle_num_lower: &str) -> Option<(usize, usize)> {
    let ned = needle_num_lower.as_bytes();
    if ned.is_empty() || !needle_num_lower.is_ascii() {
        return None;
    }
    let hay = haystack.as_bytes();
    let first = ned[0];
    for i in 0..hay.len() {
        if hay[i].to_ascii_lowercase() != first {
            continue;
        }
        let mut hi = i;
        let mut ni = 0;
        while ni < ned.len() && hi < hay.len() {
            if hay[hi].to_ascii_lowercase() == ned[ni] {
                hi += 1;
                ni += 1;
            } else if (hay[hi] == b',' || hay[hi] == b'_')
                && ni > 0
                && hi > 0
                && hi + 1 < hay.len()
                && hay[hi - 1].is_ascii_digit()
                && hay[hi + 1].is_ascii_digit()
            {
                hi += 1;
            } else {
                break;
            }
        }
        if ni == ned.len() && haystack.is_char_boundary(i) && haystack.is_char_boundary(hi) {
            return Some((i, hi));
        }
    }
    None
}

fn find_unicode_folded(haystack: &str, needle_lower: &str, fold_numeric: bool) -> Option<(usize, usize)> {
    if needle_lower.is_empty() {
        return None;
    }
    let chars: Vec<(usize, char)> = haystack.char_indices().collect();
    let mut norm = String::with_capacity(haystack.len());
    let mut orig_start: Vec<usize> = Vec::with_capacity(haystack.len());
    let mut orig_end: Vec<usize> = Vec::with_capacity(haystack.len());

    for (idx, &(byte_pos, ch)) in chars.iter().enumerate() {
        if fold_numeric
            && (ch == ',' || ch == '_')
            && idx > 0
            && idx + 1 < chars.len()
            && chars[idx - 1].1.is_ascii_digit()
            && chars[idx + 1].1.is_ascii_digit()
        {
            continue;
        }
        let ch_end = byte_pos + ch.len_utf8();
        for lc in ch.to_lowercase() {
            norm.push(lc);
            for _ in 0..lc.len_utf8() {
                orig_start.push(byte_pos);
                orig_end.push(ch_end);
            }
        }
    }

    let pos = norm.find(needle_lower)?;
    let end = pos + needle_lower.len();
    if end == 0 || end > orig_end.len() {
        return None;
    }
    Some((orig_start[pos], orig_end[end - 1]))
}

fn find_keyword_span(
    haystack: &str,
    needle_lower: &str,
    needle_num_norm: Option<&str>,
) -> Option<(usize, usize)> {
    if needle_lower.is_empty() {
        return None;
    }
    if needle_lower.is_ascii() {
        if let Some(pos) = find_ascii_ci(haystack.as_bytes(), needle_lower.as_bytes()) {
            let end = pos + needle_lower.len();
            if haystack.is_char_boundary(pos) && haystack.is_char_boundary(end) {
                return Some((pos, end));
            }
        }
    } else if let Some(span) = find_unicode_folded(haystack, needle_lower, false) {
        return Some(span);
    }

    if let Some(num_needle) = needle_num_norm {
        if num_needle.is_ascii() {
            if let Some(span) = find_numeric_folded_ascii_ci(haystack, num_needle) {
                return Some(span);
            }
        } else if let Some(span) = find_unicode_folded(haystack, num_needle, true) {
            return Some(span);
        }
    }
    None
}

fn count_keyword_hits(
    haystack: &str,
    needle_lower: &str,
    needle_num_norm: Option<&str>,
    cap: usize,
) -> usize {
    let mut count = 0usize;
    let mut offset = 0usize;
    while count < cap && offset < haystack.len() {
        match find_keyword_span(&haystack[offset..], needle_lower, needle_num_norm) {
            Some((s, e)) => {
                count += 1;
                offset += e.max(s + 1);
                while offset < haystack.len() && !haystack.is_char_boundary(offset) {
                    offset += 1;
                }
            }
            None => break,
        }
    }
    count
}

fn floor_char_idx(s: &str, mut idx: usize) -> usize {
    if idx >= s.len() {
        return s.len();
    }
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char_idx(s: &str, mut idx: usize) -> usize {
    if idx >= s.len() {
        return s.len();
    }
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn build_exact_snippet(body: &str, match_start: usize, match_end: usize) -> String {
    let start = floor_char_idx(body, match_start);
    let end = ceil_char_idx(body, match_end.max(start));
    let mut win_start = floor_char_idx(body, start.saturating_sub(75));
    let mut win_end = ceil_char_idx(body, (end + 95).min(body.len()));

    if win_start > 0 {
        if let Some(ws) = body[win_start..start].find(char::is_whitespace) {
            let candidate = win_start + ws + 1;
            if candidate < start && body.is_char_boundary(candidate) {
                win_start = candidate;
            }
        }
    }
    if win_end < body.len() {
        if let Some(ws) = body[end..win_end].rfind(char::is_whitespace) {
            let candidate = end + ws;
            if candidate > end && body.is_char_boundary(candidate) {
                win_end = candidate;
            }
        }
    }

    let before_raw = &body[win_start..start];
    let matched_raw = &body[start..end];
    let after_raw = &body[end..win_end];

    let space_before = before_raw.chars().last().is_some_and(char::is_whitespace);
    let space_after = after_raw.chars().next().is_some_and(char::is_whitespace);

    let before_clean = clean_snippet_preview(before_raw);
    let matched_clean = clean_snippet_preview(matched_raw);
    let after_clean = clean_snippet_preview(after_raw);

    let mut out = String::with_capacity(before_clean.len() + matched_clean.len() + after_clean.len() + 12);
    if win_start > 0 {
        out.push('…');
    }
    if !before_clean.is_empty() {
        out.push_str(&before_clean);
        if space_before {
            out.push(' ');
        }
    }
    out.push('[');
    out.push_str(&matched_clean);
    out.push(']');
    if !after_clean.is_empty() {
        if space_after {
            out.push(' ');
        }
        out.push_str(&after_clean);
    }
    if win_end < body.len() {
        out.push('…');
    }
    out
}

fn fallback_body_preview(body: &str) -> String {
    let preview: String = body
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with("---"))
        .take(3)
        .collect::<Vec<_>>()
        .join(" ");
    clean_snippet_preview(&preview)
}

/// Fast exact, mid-word substring, punctuation, and numeric-separator-insensitive (`32000` <-> `32,000`)
/// search directly over `notes_fts` in SQLite with zero extra disk reads.
fn exact_body_search_sqlite(
    conn: &Connection,
    query: &str,
    folder_filter: Option<&str>,
    status_filter: Option<&str>,
) -> HashMap<String, ExactBodyHit> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return HashMap::new();
    }

    let q_lower = trimmed.to_lowercase();
    let q_has_digit = trimmed.chars().any(|c| c.is_ascii_digit());
    let q_num_norm = if q_has_digit {
        let nn = normalize_numeric_separators_lower(trimmed);
        if !nn.is_empty() {
            Some(nn)
        } else {
            None
        }
    } else {
        None
    };

    let raw_tokens: Vec<&str> = trimmed.split_whitespace().collect();
    let multi_tokens: Vec<(String, Option<String>, bool)> = if raw_tokens.len() >= 2 {
        raw_tokens
            .iter()
            .map(|t| {
                let low = t.to_lowercase();
                let has_d = t.chars().any(|c| c.is_ascii_digit());
                let nn = if has_d {
                    let s = normalize_numeric_separators_lower(t);
                    if !s.is_empty() { Some(s) } else { None }
                } else {
                    None
                };
                let is_special = has_d || t.chars().any(|c| !c.is_alphanumeric());
                (low, nn, is_special)
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut stmt = match conn.prepare_cached(
        "SELECT f.rel_path, f.title, f.body, COALESCE(m.status, 'active'), COALESCE(m.mtime, 0), COALESCE(m.confidence, '')
         FROM notes_fts f
         LEFT JOIN notes_meta m ON m.rel_path = f.rel_path",
    ) {
        Ok(s) => s,
        Err(_) => return HashMap::new(),
    };

    let rows = match stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, i64>(4).unwrap_or(0),
            row.get::<_, String>(5)?,
        ))
    }) {
        Ok(r) => r,
        Err(_) => return HashMap::new(),
    };

    // (tier, hit_count, mtime, rel_path, title, snippet, status, confidence, exact_in_body)
    let mut candidates: Vec<(u8, usize, i64, String, String, String, String, String, bool)> =
        Vec::new();

    for (rel, title, body, st, mtime, conf) in rows.flatten() {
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

        let title_span = find_keyword_span(&title, &q_lower, q_num_norm.as_deref());
        let body_span = find_keyword_span(&body, &q_lower, q_num_norm.as_deref());
        let path_span = if title_span.is_none() && body_span.is_none() {
            find_keyword_span(&rel, &q_lower, q_num_norm.as_deref())
        } else {
            None
        };

        if title_span.is_some() || body_span.is_some() || path_span.is_some() {
            let tier = if title_span.is_some() {
                1u8
            } else if body_span.is_some() {
                2u8
            } else {
                3u8
            };
            let hits = if body_span.is_some() {
                count_keyword_hits(&body, &q_lower, q_num_norm.as_deref(), 8)
            } else {
                1
            };
            let snippet = if let Some((ms, me)) = body_span {
                build_exact_snippet(&body, ms, me)
            } else {
                fallback_body_preview(&body)
            };
            candidates.push((
                tier,
                hits,
                mtime,
                rel,
                title,
                snippet,
                st,
                conf,
                body_span.is_some(),
            ));
            continue;
        }

        if !multi_tokens.is_empty() {
            let mut all_present = true;
            let mut best_body_span: Option<(usize, usize)> = None;
            let mut best_is_special = false;
            for (t_low, t_nn, is_special) in &multi_tokens {
                let in_body = find_keyword_span(&body, t_low, t_nn.as_deref());
                let in_meta = if in_body.is_none() {
                    find_keyword_span(&title, t_low, t_nn.as_deref())
                        .or_else(|| find_keyword_span(&rel, t_low, t_nn.as_deref()))
                } else {
                    None
                };
                if in_body.is_none() && in_meta.is_none() {
                    all_present = false;
                    break;
                }
                if let Some(span) = in_body {
                    if best_body_span.is_none() || (*is_special && !best_is_special) {
                        best_body_span = Some(span);
                        best_is_special = *is_special;
                    }
                }
            }
            if all_present {
                let snippet = if let Some((ms, me)) = best_body_span {
                    build_exact_snippet(&body, ms, me)
                } else {
                    fallback_body_preview(&body)
                };
                candidates.push((
                    4u8,
                    multi_tokens.len(),
                    mtime,
                    rel,
                    title,
                    snippet,
                    st,
                    conf,
                    best_body_span.is_some(),
                ));
            }
        }
    }

    candidates.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.3.cmp(&b.3))
    });

    let mut out = HashMap::new();
    for (idx, (_, _, mtime, rel, title, snippet, status, confidence, exact_in_body)) in
        candidates.into_iter().take(35).enumerate()
    {
        out.insert(
            rel,
            ExactBodyHit {
                rank: idx + 1,
                title,
                snippet,
                status,
                mtime,
                confidence,
                exact_in_body,
            },
        );
    }
    out
}

/// Hybrid Reciprocal Rank Fusion (FTS5 BM25 + Exact/Numeric Body Scan + Local Ollama Cosine Similarity).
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

    let mut fts_ranks: HashMap<String, (usize, String, String, String, i64, String)> = HashMap::new();
    if !terms.is_empty() {
        let mut rank = 1usize;
        let query_variants: Vec<String> = if terms.len() > 1 {
            vec![terms.join(" AND "), terms.join(" OR ")]
        } else {
            vec![terms[0].clone()]
        };

        let mut stmt = conn.prepare(
            "SELECT f.rel_path, f.title, snippet(notes_fts, 2, '[', ']', '…', 28) AS snip, m.status, COALESCE(m.mtime, 0), COALESCE(m.confidence, '')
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
                    row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                ))
            })?;
            for row in rows.flatten() {
                let (rel, title, snip, st, mtime, conf) = row;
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
                fts_ranks.insert(rel, (rank, title, snip, st, mtime, conf));
                rank += 1;
            }
        }
    }

    // 1b. Exact substring, punctuation, and numeric-normalized (`32000` <-> `32,000`) body scan
    let exact_ranks = exact_body_search_sqlite(&conn, query, folder_filter, status_filter);
    let query_has_special = query
        .chars()
        .any(|c| c.is_ascii_digit() || (!c.is_alphanumeric() && !c.is_whitespace()));

    // 2. Local Ollama Vector Semantic Search (if running & model ready)
    let mut vec_ranks: HashMap<String, (usize, f32, String, i64, String)> = HashMap::new();
    let mut search_mode = if fts_ranks.is_empty() && !exact_ranks.is_empty() {
        "FTS5 + Exact Match (keyword)".to_string()
    } else {
        "FTS5 BM25 (keyword)".to_string()
    };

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
                    "SELECT e.rel_path, e.vector, m.status, COALESCE(m.mtime, 0), COALESCE(m.confidence, '')
                     FROM notes_embeddings e
                     LEFT JOIN notes_meta m ON m.rel_path = e.rel_path
                     WHERE e.model = ?1",
                )?;
                let mut scored: Vec<(String, f32, String, i64, String)> = Vec::new();
                let rows = stmt.query_map(params![&model], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Vec<u8>>(1)?,
                        r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "active".to_string()),
                        r.get::<_, i64>(3).unwrap_or(0),
                        r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    ))
                })?;
                for row in rows.flatten() {
                    let (rel, blob, st, mtime, conf) = row;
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
                        scored.push((rel, sim, st, mtime, conf));
                    }
                }
                scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
                for (idx, (rel, sim, st, mtime, conf)) in scored.into_iter().take(25).enumerate() {
                    vec_ranks.insert(rel, (idx + 1, sim, st, mtime, conf));
                }
                if !vec_ranks.is_empty() {
                    search_mode = format!("Hybrid RRF (FTS5 + Ollama {model})");
                }
            }
        }
    }

    // 3. Reciprocal Rank Fusion (k = 60) with exact/numeric body matches, superseded down-ranking, epistemic tie-break & recency
    let mut all_paths: std::collections::HashSet<String> = std::collections::HashSet::new();
    for k in fts_ranks.keys() {
        all_paths.insert(k.clone());
    }
    for k in exact_ranks.keys() {
        all_paths.insert(k.clone());
    }
    for k in vec_ranks.keys() {
        all_paths.insert(k.clone());
    }

    let k_rrf = 60.0_f64;
    let mut fused: Vec<VaultSearchHit> = Vec::new();
    for rel in all_paths {
        let fts = fts_ranks.get(&rel);
        let exact = exact_ranks.get(&rel);
        let vec = vec_ranks.get(&rel);
        let mut rrf = 0.0_f64;
        if let Some((r, _, _, _, _, _)) = fts {
            rrf += 1.0 / (k_rrf + *r as f64);
        }
        if let Some(ex) = exact {
            if fts.is_some() {
                rrf += 0.25 / (k_rrf + ex.rank as f64);
            } else {
                rrf += 1.15 / (k_rrf + ex.rank as f64);
            }
        }
        if let Some((r, _, _, _, _)) = vec {
            rrf += 1.0 / (k_rrf + *r as f64);
        }
        let note_status = fts
            .map(|x| x.3.as_str())
            .or_else(|| exact.map(|x| x.status.as_str()))
            .or_else(|| vec.map(|x| x.2.as_str()))
            .unwrap_or("active");
        let note_mtime = fts
            .map(|x| x.4)
            .or_else(|| exact.map(|x| x.mtime))
            .or_else(|| vec.map(|x| x.3))
            .unwrap_or(0);
        let note_conf = fts
            .map(|x| x.5.as_str())
            .or_else(|| exact.map(|x| x.confidence.as_str()))
            .or_else(|| vec.map(|x| x.4.as_str()))
            .unwrap_or("");
        // Active truth outranks superseded ADRs unless caller explicitly queried status="superseded"
        if status_filter.is_none() && note_status == "superseded" {
            rrf *= 0.45;
        } else if note_conf == "confirmed" {
            rrf *= 1.03;
        } else if note_conf == "hypothesis" {
            rrf *= 0.92;
        }
        rrf += (note_mtime.max(0) as f64 / 2_000_000_000.0) * 0.00001;

        let match_mode = match (fts.is_some(), exact.is_some(), vec.is_some()) {
            (true, _, true) | (_, true, true) => "hybrid",
            (true, _, false) => "fts5",
            (false, true, false) => "exact",
            _ => "semantic",
        };
        let (title, snippet) = if let Some((_, t, s, _, _, _)) = fts {
            let prefer_exact = exact
                .filter(|ex| ex.exact_in_body && (query_has_special || !s.contains('[')));
            if let Some(ex) = prefer_exact {
                (t.clone(), ex.snippet.clone())
            } else {
                (t.clone(), clean_snippet_preview(s))
            }
        } else if let Some(ex) = exact {
            (ex.title.clone(), ex.snippet.clone())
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
            semantic_sim: vec.map(|(_, s, _, _, _)| (*s * 1000.0).round() / 1000.0),
            confidence: note_conf.to_string(),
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

/// Ensure `~/.memorydeck/index/` exists outside `~/agent_memory` and initialize the active engine.
pub fn ensure_mcp_index_ready(
    vault_path: &Path,
    repo_path: Option<&Path>,
    spec: &McpServerSpec,
) -> Result<ResolvedMcpSpec> {
    let resolved = resolve_mcp_command(vault_path, repo_path, spec)?;
    let index_dir = PathBuf::from(&resolved.index_dir);
    if index_dir.starts_with(vault_path) {
        anyhow::bail!(
            "Safety violation: MCP index dir {} MUST be outside synced memory folder {}",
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
pub fn normalize_confidence(raw: Option<&str>) -> Option<&'static str> {
    match raw.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("confirmed") => Some("confirmed"),
        Some("hypothesis") => Some("hypothesis"),
        _ => None,
    }
}

pub fn sanitize_evidence(raw: Option<&str>) -> Option<String> {
    let cleaned: String = raw?
        .replace(['\r', '\n'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(280)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Write a structured note into `02_memory/{decisions,facts,lessons}/` or `06_sources/` with optional
/// epistemic verification metadata (`confidence`, `evidence`) and atomic `supersedes` linking.
#[allow(clippy::too_many_arguments)]
pub fn write_structured_memory_note_with_meta(
    vault_path: &Path,
    note_type: &str, // "decision" | "fact" | "lesson" | "source"
    slug: &str,
    title: &str,
    body: &str,
    agent_id: &str,
    tags: &[String],
    supersedes_id: Option<&str>,
    confidence: Option<&str>,
    evidence: Option<&str>,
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

    let clean_title: String = title
        .replace(['\r', '\n'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let title_yaml = serde_json::to_string(&clean_title)
        .unwrap_or_else(|_| format!("\"{}\"", clean_title.replace('"', "\\\"")));
    let mut epistemic_yaml = String::new();
    if let Some(conf) = normalize_confidence(confidence) {
        epistemic_yaml.push_str(&format!("\nconfidence: \"{conf}\""));
    }
    if let Some(ev) = sanitize_evidence(evidence) {
        let ev_yaml = serde_json::to_string(&ev).unwrap_or_else(|_| format!("\"{}\"", ev.replace('"', "\\\"")));
        epistemic_yaml.push_str(&format!("\nevidence: {ev_yaml}"));
    }

    let clean_agent: String = agent_id
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let clean_host: String = host
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let agent_yaml = serde_json::to_string(&clean_agent).unwrap_or_else(|_| "\"agent\"".to_string());
    let host_yaml = serde_json::to_string(&clean_host).unwrap_or_else(|_| "\"mac\"".to_string());
    let content = format!(
        "---\nid: \"{id}\"\ntitle: {title_yaml}\ntype: \"{note_type}\"\nstatus: \"active\"\nsuperseded_by: \"\"{epistemic_yaml}\nupdated_at: \"{now}\"\nupdated_by: {agent_yaml}\nmachine: {host_yaml}\ntags:\n{tags_yaml}\n---\n\n# {clean_title}\n\n{}\n",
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

    mark_index_dirty();
    Ok(rel_path)
}

#[allow(clippy::too_many_arguments)]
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
    write_structured_memory_note_with_meta(
        vault_path,
        note_type,
        slug,
        title,
        body,
        agent_id,
        tags,
        supersedes_id,
        None,
        None,
    )
}

/// Safely append Markdown content to an existing user/context/memory/source note via MCP
/// and optionally update `confidence` / `evidence` frontmatter (promoting hypotheses to confirmed).
pub fn append_to_vault_note_with_meta(
    vault_path: &Path,
    rel_path: &str,
    body: &str,
    confidence: Option<&str>,
    evidence: Option<&str>,
) -> Result<String> {
    let clean = rel_path.trim().trim_start_matches("./");
    if clean.is_empty() || clean.contains('\0') || clean.contains('\\') || !clean.ends_with(".md") {
        anyhow::bail!("Only existing Markdown (.md) notes can be appended to");
    }
    for c in Path::new(clean).components() {
        match c {
            std::path::Component::Normal(seg) if !seg.to_string_lossy().starts_with('.') => {}
            _ => anyhow::bail!("Illegal memory relative path: {clean}"),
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
        anyhow::bail!("Target escapes memory root");
    }

    let existing = fs::read_to_string(&full)?;
    let trimmed_body = body.trim();
    let conf_opt = normalize_confidence(confidence);
    let ev_opt = sanitize_evidence(evidence);
    if trimmed_body.is_empty() && conf_opt.is_none() && ev_opt.is_none() {
        anyhow::bail!("Append body cannot be empty");
    }
    let now = Local::now().to_rfc3339();
    // Refresh frontmatter updated_at + optional confidence/evidence if frontmatter exists
    let updated_existing = if existing.starts_with("---\n") {
        if let Some(end_idx) = existing[4..].find("\n---") {
            let fm = &existing[4..4 + end_idx];
            let rest = &existing[4 + end_idx..];
            let mut saw_updated = false;
            let mut saw_conf = false;
            let mut saw_ev = false;
            let mut lines: Vec<String> = fm
                .lines()
                .map(|l| {
                    if l.starts_with("updated_at:") {
                        saw_updated = true;
                        format!("updated_at: \"{now}\"")
                    } else if l.starts_with("confidence:") {
                        if let Some(c) = conf_opt {
                            saw_conf = true;
                            format!("confidence: \"{c}\"")
                        } else {
                            l.to_string()
                        }
                    } else if l.starts_with("evidence:") {
                        if let Some(ref ev) = ev_opt {
                            saw_ev = true;
                            let ev_yaml = serde_json::to_string(ev)
                                .unwrap_or_else(|_| format!("\"{}\"", ev.replace('"', "\\\"")));
                            format!("evidence: {ev_yaml}")
                        } else {
                            l.to_string()
                        }
                    } else {
                        l.to_string()
                    }
                })
                .collect();
            if let Some(c) = conf_opt {
                if !saw_conf {
                    lines.push(format!("confidence: \"{c}\""));
                }
            }
            if let Some(ref ev) = ev_opt {
                if !saw_ev {
                    let ev_yaml = serde_json::to_string(ev)
                        .unwrap_or_else(|_| format!("\"{}\"", ev.replace('"', "\\\"")));
                    lines.push(format!("evidence: {ev_yaml}"));
                }
            }
            if saw_updated || conf_opt.is_some() || ev_opt.is_some() {
                format!("---\n{}{rest}", lines.join("\n"))
            } else {
                existing
            }
        } else {
            existing
        }
    } else {
        existing
    };

    let merged = if trimmed_body.is_empty() {
        updated_existing
    } else {
        let sep = if updated_existing.ends_with("\n\n") {
            ""
        } else if updated_existing.ends_with('\n') {
            "\n"
        } else {
            "\n\n"
        };
        format!("{updated_existing}{sep}{trimmed_body}\n")
    };
    fs::write(&full, merged)?;
    mark_index_dirty();
    Ok(clean.to_string())
}

pub fn append_to_vault_note(vault_path: &Path, rel_path: &str, body: &str) -> Result<String> {
    append_to_vault_note_with_meta(vault_path, rel_path, body, None, None)
}

/// Evaluate Borges Bloat Guard, Mt. Moon High-Drift telemetry, and Companion-safe Cold `MEMORY.md` pointers.
pub fn evaluate_extended_health(
    vault_path: &Path,
    index_dir: &Path,
    graph: &KnowledgeGraph,
    memory_notes: &[crate::vault::MemoryNote],
    sources: &[crate::vault::MemoryNote],
    budgets: &crate::vault::BudgetMetrics,
) -> (
    Vec<BloatedNote>,
    Vec<HighDriftNote>,
    Vec<String>,
    Option<String>,
    HashMap<String, NoteAccessStat>,
) {
    let (stats_map, total_reads, oldest_seen) = get_note_access_stats(index_dir);
    let now_ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let source_chars: HashMap<&str, usize> = sources
        .iter()
        .map(|s| (s.rel_path.as_str(), s.char_count))
        .collect();

    // Outgoing source links by rel_path
    let mut out_sources: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut memory_md_targets: Vec<String> = Vec::new();
    for e in &graph.edges {
        if e.target.starts_with("06_sources/") {
            out_sources
                .entry(e.source.as_str())
                .or_default()
                .push(e.target.as_str());
        }
        if e.source == "MEMORY.md" {
            memory_md_targets.push(e.target.clone());
        }
    }

    // 1. Borges Bloat Guard
    let mut bloated: Vec<BloatedNote> = Vec::new();
    let mut recent_mem_count = 0usize;
    for n in memory_notes {
        if n.status != "active" {
            continue;
        }
        // Track creation/update bursts over last 60 minutes (Sonnet 3.7 hoarding guard)
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&n.updated_at) {
            if now_ts - dt.timestamp() <= 3600 && now_ts - dt.timestamp() >= -300 {
                recent_mem_count += 1;
            }
        }
        if n.char_count > 6000 {
            bloated.push(BloatedNote {
                rel_path: n.rel_path.clone(),
                char_count: n.char_count,
                reason: "exceeds_6k_embed_window".to_string(),
            });
        } else if n.char_count > 4000 {
            if let Some(linked) = out_sources.get(n.rel_path.as_str()) {
                let sum_src: usize = linked
                    .iter()
                    .filter_map(|p| source_chars.get(p).copied())
                    .sum();
                if sum_src > 0 && (n.char_count as f64) > (sum_src as f64) * 1.2 {
                    bloated.push(BloatedNote {
                        rel_path: n.rel_path.clone(),
                        char_count: n.char_count,
                        reason: "larger_than_linked_sources".to_string(),
                    });
                }
            }
        }
    }
    for s in sources {
        if s.status == "active" && s.char_count > 12_000 {
            bloated.push(BloatedNote {
                rel_path: s.rel_path.clone(),
                char_count: s.char_count,
                reason: "oversized_source_card".to_string(),
            });
        }
    }
    if budgets.memory_md_chars > 4000 {
        bloated.push(BloatedNote {
            rel_path: "MEMORY.md".to_string(),
            char_count: budgets.memory_md_chars,
            reason: "root_budget".to_string(),
        });
    }
    bloated.sort_by(|a, b| b.char_count.cmp(&a.char_count).then_with(|| a.rel_path.cmp(&b.rel_path)));

    let creation_spike_warning = if recent_mem_count >= 12 {
        Some(format!(
            "{recent_mem_count} memory notes were written in the last hour — consider consolidating duplicates"
        ))
    } else {
        None
    };

    // 2. Mt. Moon High-Drift Notes (frequently read yet unverified or stale >= 21 days)
    let mut high_drift: Vec<HighDriftNote> = Vec::new();
    for n in memory_notes {
        if n.status != "active" {
            continue;
        }
        let read_count = stats_map
            .get(&n.rel_path)
            .map(|s| s.read_count)
            .unwrap_or(0);
        if read_count == 0 {
            continue;
        }
        let file_mtime = fs::metadata(vault_path.join(&n.rel_path))
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(now_ts);
        let age_days = ((now_ts - file_mtime).max(0)) / 86_400;

        if n.confidence == "hypothesis" && read_count >= 2 {
            high_drift.push(HighDriftNote {
                rel_path: n.rel_path.clone(),
                title: n.title.clone(),
                read_count,
                age_days,
                confidence: n.confidence.clone(),
                reason: "frequently_read_hypothesis".to_string(),
            });
        } else if read_count >= 3 && age_days >= 21 {
            high_drift.push(HighDriftNote {
                rel_path: n.rel_path.clone(),
                title: n.title.clone(),
                read_count,
                age_days,
                confidence: n.confidence.clone(),
                reason: "hot_and_stale".to_string(),
            });
        }
    }
    // Also check active_context.md if hot & stale
    if let Some(st) = stats_map.get("04_progress/active_context.md") {
        let p = vault_path.join("04_progress/active_context.md");
        if st.read_count >= 3 && p.is_file() {
            let mtime = fs::metadata(&p)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(now_ts);
            let age_days = ((now_ts - mtime).max(0)) / 86_400;
            if age_days >= 21 {
                high_drift.push(HighDriftNote {
                    rel_path: "04_progress/active_context.md".to_string(),
                    title: "Active Context".to_string(),
                    read_count: st.read_count,
                    age_days,
                    confidence: String::new(),
                    reason: "hot_and_stale".to_string(),
                });
            }
        }
    }
    high_drift.sort_by(|a, b| b.read_count.cmp(&a.read_count).then_with(|| b.age_days.cmp(&a.age_days)));

    // 3. Cold MEMORY.md pointers (strictly guarded against Companion Mac cold start!)
    let mut cold_pointers: Vec<String> = Vec::new();
    let telemetry_warm = total_reads >= 25
        && oldest_seen > 0
        && (now_ts - oldest_seen) >= 14 * 86_400;
    let memory_under_pressure = budgets.hermes_memory_chars > 1760 || budgets.memory_md_chars > 2600;
    if telemetry_warm && memory_under_pressure {
        memory_md_targets.sort();
        memory_md_targets.dedup();
        for target in memory_md_targets {
            let used = stats_map
                .get(&target)
                .map(|s| s.read_count > 0 || s.find_hit_count > 0)
                .unwrap_or(false);
            if !used {
                cold_pointers.push(target);
            }
        }
    }

    (bloated, high_drift, cold_pointers, creation_spike_warning, stats_map)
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

pub fn backlinks_from_graph(graph: &KnowledgeGraph, target_rel: &str) -> BacklinksReport {
    let mut outgoing = Vec::new();
    let mut incoming = Vec::new();
    let mut superseded_by = None;
    let mut supersedes = Vec::new();

    for e in &graph.edges {
        if e.source == target_rel {
            if e.kind == "supersedes" {
                superseded_by = Some(e.target.clone());
            } else {
                outgoing.push(e.target.clone());
            }
        } else if e.target == target_rel {
            if e.kind == "supersedes" {
                supersedes.push(e.source.clone());
            } else {
                incoming.push(e.source.clone());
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

pub fn find_backlinks(vault_path: &Path, target_rel: &str) -> BacklinksReport {
    let graph = build_knowledge_graph(vault_path);
    backlinks_from_graph(&graph, target_rel)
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

    if resolved.engine_active == "remote-http" {
        let remote_url = resolved.remote_url.as_deref().unwrap_or("");
        let token = resolved.bearer_token.as_deref().unwrap_or("");
        let probe = crate::cloud_sync::probe_cloud_mcp(remote_url, token);
        return McpHealthReport {
            reachable: probe.reachable,
            engine_active: resolved.engine_active,
            command: remote_url.to_string(),
            args: Vec::new(),
            index_dir: resolved.index_dir,
            index_outside_vault,
            tool_count: probe.tools.len(),
            tools: probe.tools,
            latency_ms: probe.latency_ms,
            message: probe.message,
            hybrid_status,
        };
    }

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
    static STARTUP_INDEX_SYNCED: AtomicBool = AtomicBool::new(false);
    let start = Instant::now();
    let index_dir = expand_path(&spec.index_dir, Some(vault_path));
    let db_missing = !index_dir.join("memorydeck_fts5.db").is_file();
    let first_sync = !STARTUP_INDEX_SYNCED.swap(true, Ordering::AcqRel);
    if !index_dir.starts_with(vault_path) && (db_missing || first_sync || consume_index_dirty()) {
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

// =============================================================================
// HIGH-THROUGHPUT IN-MEMORY HOT MCP ENGINE (Sub-millisecond search/read/status)
// =============================================================================

#[derive(Debug, Clone)]
struct HotNoteVecEntry {
    rel_path: String,
    title: String,
    status: String,
    mtime: i64,
    confidence: String,
    snippet: String,
    offset: usize,
}

#[derive(Debug, Clone)]
struct HotListEntry {
    rel_path: String,
    note_type: String,
    status: String,
    confidence: String,
    title: String,
    superseded_by: String,
    updated_at_ms: i64,
    body_hash: String,
}

#[derive(Debug, Clone)]
struct HotVaultSnapshot {
    vault_fp: String,
    loaded_at: Instant,
    active_model: Option<String>,
    dim: usize,
    flat_vectors: Vec<f32>,
    vec_meta: Vec<HotNoteVecEntry>,
    status_text: String,
    list_entries: Vec<HotListEntry>,
    graph: KnowledgeGraph,
    /// `(mtime_ns, len) -> (snippet, body_hash)` reused across rebuilds so unchanged files skip disk reads
    file_digest_cache: HashMap<String, (u128, u64, String, String)>,
}

struct SqliteSnapshotRows {
    total_notes: usize,
    total_vectors: usize,
    raw_vecs: Vec<(String, Vec<u8>, String, String, i64, String)>,
}

enum AsyncDbJob {
    Telemetry {
        tool: String,
        mode: String,
        target: String,
        hits: usize,
        latency_ms: u64,
        chars_returned: usize,
        read_path: Option<String>,
        hit_paths: Vec<String>,
    },
    PersistQueryEmbed {
        query_key: String,
        model: String,
        vec: Vec<f32>,
    },
}

struct CachedReadFile {
    mtime_ns: u128,
    len: u64,
    content: Arc<String>,
}

/// Persistent long-lived MCP query engine eliminating per-request disk WalkDir, SQLite reopens,
/// BLOB vector deserialization, semantic preview disk reads, and synchronous telemetry commits.
pub struct HotMcpEngine {
    vault_path: PathBuf,
    index_dir: PathBuf,
    ollama_url: String,
    embed_model: String,
    read_conn: Mutex<Option<Connection>>,
    snapshot: RwLock<Arc<HotVaultSnapshot>>,
    query_vec_cache: RwLock<HashMap<String, Vec<f32>>>,
    file_read_cache: RwLock<HashMap<String, CachedReadFile>>,
    async_tx: mpsc::SyncSender<AsyncDbJob>,
    watcher_active: AtomicBool,
}

impl HotMcpEngine {
    pub fn new(
        vault_path: PathBuf,
        index_dir: PathBuf,
        ollama_url: String,
        embed_model: String,
    ) -> Arc<Self> {
        let _ = fs::create_dir_all(&index_dir);
        let db_path = index_dir.join("memorydeck_fts5.db");
        let _ = index_vault_hybrid_if_changed(
            &vault_path,
            &index_dir,
            Some(&ollama_url),
            Some(&embed_model),
        );

        let open_or_recover_db = |path: &Path| -> Option<Connection> {
            match open_sqlite_conn(path).and_then(|c| ensure_sqlite_schema(&c).map(|_| c).map_err(|_| rusqlite::Error::InvalidQuery)) {
                Ok(c) => Some(c),
                Err(_) => {
                    // Auto-recover corrupt/truncated local FTS5 cache DB cleanly without losing Markdown files
                    let _ = fs::remove_file(path);
                    let _ = fs::remove_file(path.with_extension("db-wal"));
                    let _ = fs::remove_file(path.with_extension("db-shm"));
                    open_sqlite_conn(path).ok().and_then(|c| {
                        ensure_sqlite_schema(&c).ok()?;
                        Some(c)
                    })
                }
            }
        };

        let conn_opt = open_or_recover_db(&db_path);
        let ol_initial = detect_ollama_status(&index_dir, &ollama_url, &embed_model);
        let initial_rows = Self::fetch_sqlite_rows(conn_opt.as_ref(), ol_initial.active_model.as_deref());

        let mut initial_q_cache: HashMap<String, Vec<f32>> = HashMap::new();
        if let Some(ref conn) = conn_opt {
            if let Ok(mut stmt) = conn.prepare(
                "SELECT query_key, vector FROM query_embed_cache ORDER BY used_at DESC LIMIT 256",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
                }) {
                    for (k, blob) in rows.flatten() {
                        let v = blob_to_vec(&blob);
                        if !v.is_empty() {
                            initial_q_cache.insert(k, v);
                        }
                    }
                }
            }
        }

        let initial_snap = Self::build_snapshot_from_rows(
            &vault_path,
            ol_initial.active_model,
            initial_rows,
            None,
        );

        let (async_tx, async_rx) = mpsc::sync_channel::<AsyncDbJob>(512);
        let writer_db_path = db_path.clone();
        let _ = thread::Builder::new()
            .name("memorydeck-mcp-telemetry".to_string())
            .spawn(move || {
                let mut conn_slot: Option<Connection> = open_sqlite_conn(&writer_db_path)
                    .ok()
                    .map(|c| {
                        let _ = ensure_sqlite_schema(&c);
                        c
                    });
                while let Ok(job) = async_rx.recv() {
                    if conn_slot.is_none() {
                        conn_slot = open_sqlite_conn(&writer_db_path).ok().map(|c| {
                            let _ = ensure_sqlite_schema(&c);
                            c
                        });
                    }
                    let Some(ref mut conn) = conn_slot else {
                        continue;
                    };
                    let ts = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(0);
                    match job {
                        AsyncDbJob::Telemetry {
                            tool,
                            mode,
                            target,
                            hits,
                            latency_ms,
                            chars_returned,
                            read_path,
                            hit_paths,
                        } => {
                            let safe_target: String = target.chars().take(120).collect();
                            if let Ok(tx) = conn.transaction() {
                                let _ = tx.execute(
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
                                let _ = tx.execute(
                                    "DELETE FROM mcp_events WHERE id NOT IN (SELECT id FROM mcp_events ORDER BY id DESC LIMIT 200)",
                                    [],
                                );
                                if let Some(rp) = read_path
                                    .as_deref()
                                    .map(|s| s.trim().trim_start_matches("./"))
                                    .filter(|s| !s.is_empty())
                                {
                                    let _ = tx.execute(
                                        "INSERT INTO note_access_stats (rel_path, read_count, find_hit_count, first_seen_at, last_read_at, last_hit_at)
                                         VALUES (?1, 1, 0, ?2, ?2, 0)
                                         ON CONFLICT(rel_path) DO UPDATE SET
                                           read_count = read_count + 1,
                                           first_seen_at = CASE WHEN first_seen_at = 0 THEN ?2 ELSE first_seen_at END,
                                           last_read_at = ?2",
                                        params![rp, ts],
                                    );
                                }
                                if !hit_paths.is_empty() {
                                    if let Ok(mut stmt) = tx.prepare(
                                        "INSERT INTO note_access_stats (rel_path, read_count, find_hit_count, first_seen_at, last_read_at, last_hit_at)
                                         VALUES (?1, 0, 1, ?2, 0, ?2)
                                         ON CONFLICT(rel_path) DO UPDATE SET
                                           find_hit_count = find_hit_count + 1,
                                           first_seen_at = CASE WHEN first_seen_at = 0 THEN ?2 ELSE first_seen_at END,
                                           last_hit_at = ?2",
                                    ) {
                                        for hp in &hit_paths {
                                            let clean = hp.trim().trim_start_matches("./");
                                            if !clean.is_empty() {
                                                let _ = stmt.execute(params![clean, ts]);
                                            }
                                        }
                                    }
                                }
                                let _ = tx.commit();
                            }
                        }
                        AsyncDbJob::PersistQueryEmbed {
                            query_key,
                            model,
                            vec,
                        } => {
                            let _ = conn.execute(
                                "INSERT OR REPLACE INTO query_embed_cache (query_key, model, vector, used_at) VALUES (?1, ?2, ?3, ?4)",
                                params![query_key, model, vec_to_blob(&vec), ts],
                            );
                            let _ = conn.execute(
                                "DELETE FROM query_embed_cache WHERE query_key NOT IN (SELECT query_key FROM query_embed_cache ORDER BY used_at DESC LIMIT 256)",
                                [],
                            );
                        }
                    }
                }
            });

        Arc::new(Self {
            vault_path,
            index_dir,
            ollama_url,
            embed_model,
            read_conn: Mutex::new(conn_opt),
            snapshot: RwLock::new(Arc::new(initial_snap)),
            query_vec_cache: RwLock::new(initial_q_cache),
            file_read_cache: RwLock::new(HashMap::new()),
            async_tx,
            watcher_active: AtomicBool::new(false),
        })
    }

    /// Start background 1-second vault fingerprint watcher + one-shot Ollama Metal warmup.
    pub fn start_background_watcher(self: &Arc<Self>) {
        if self.watcher_active.swap(true, Ordering::AcqRel) {
            return;
        }
        // Warm local Ollama embedding model once asynchronously so first semantic query avoids cold-load stall
        let warm_url = self.ollama_url.clone();
        let warm_pref = self.embed_model.clone();
        let warm_idx = self.index_dir.clone();
        let _ = thread::Builder::new()
            .name("memorydeck-ollama-warm".to_string())
            .spawn(move || {
                let st = detect_ollama_status(&warm_idx, &warm_url, &warm_pref);
                if let Some(model) = st.active_model {
                    let _ = ollama_embed_text(&warm_url, &model, "memorydeck warmup");
                }
            });

        let eng = Arc::clone(self);
        let _ = thread::Builder::new()
            .name("memorydeck-hot-watcher".to_string())
            .spawn(move || loop {
                thread::sleep(Duration::from_secs(1));
                let cur_fp = compute_vault_fingerprint(&eng.vault_path);
                let prev_fp = eng
                    .snapshot
                    .read()
                    .ok()
                    .map(|s| s.vault_fp.clone())
                    .unwrap_or_default();
                if cur_fp != prev_fp {
                    eng.refresh_now();
                }
            });
    }

    /// Fetch counts and raw embedding rows under `read_conn` lock so the mutex is released
    /// BEFORE any disk I/O, Ollama HTTP probes, or knowledge graph computation.
    fn fetch_sqlite_rows(
        conn_opt: Option<&Connection>,
        active_model: Option<&str>,
    ) -> SqliteSnapshotRows {
        let mut total_notes = 0usize;
        let mut total_vectors = 0usize;
        let mut raw_vecs = Vec::new();
        if let Some(conn) = conn_opt {
            total_notes = conn
                .query_row("SELECT COUNT(*) FROM notes_meta", [], |r| r.get::<_, i64>(0))
                .unwrap_or(0) as usize;
            total_vectors = conn
                .query_row("SELECT COUNT(*) FROM notes_embeddings", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0) as usize;
            if let Some(model) = active_model {
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT e.rel_path, e.vector, COALESCE(m.title, e.rel_path), COALESCE(m.status, 'active'), COALESCE(m.mtime, 0), COALESCE(m.confidence, '')
                     FROM notes_embeddings e
                     LEFT JOIN notes_meta m ON m.rel_path = e.rel_path
                     WHERE e.model = ?1",
                ) {
                    if let Ok(rows) = stmt.query_map(params![model], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, Vec<u8>>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4).unwrap_or(0),
                            r.get::<_, String>(5)?,
                        ))
                    }) {
                        raw_vecs.extend(rows.flatten());
                    }
                }
            }
        }
        SqliteSnapshotRows {
            total_notes,
            total_vectors,
            raw_vecs,
        }
    }

    fn build_snapshot_from_rows(
        vault_path: &Path,
        active_model: Option<String>,
        rows: SqliteSnapshotRows,
        prev_digests: Option<&HashMap<String, (u128, u64, String, String)>>,
    ) -> HotVaultSnapshot {
        let vault_fp = compute_vault_fingerprint(vault_path);
        let mut file_digest_cache: HashMap<String, (u128, u64, String, String)> = HashMap::new();

        let mut get_or_extract = |rel: &str, title: &str| -> (String, String, i64) {
            let full = vault_path.join(rel);
            let meta = fs::metadata(&full).ok();
            let dur = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .unwrap_or_default();
            let mtime_ns = dur.as_nanos();
            let updated_at_ms = dur.as_millis() as i64;
            let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);

            if let Some((pm, pl, snip, hash)) = file_digest_cache.get(rel) {
                if *pm == mtime_ns && *pl == len {
                    return (snip.clone(), hash.clone(), updated_at_ms);
                }
            }
            if let Some(prev) = prev_digests {
                if let Some((pm, pl, snip, hash)) = prev.get(rel) {
                    if *pm == mtime_ns && *pl == len {
                        file_digest_cache
                            .insert(rel.to_string(), (mtime_ns, len, snip.clone(), hash.clone()));
                        return (snip.clone(), hash.clone(), updated_at_ms);
                    }
                }
            }
            let raw = fs::read_to_string(&full).unwrap_or_default();
            let (_, body_raw) = parse_frontmatter(&raw);
            let preview: String = body_raw
                .lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty() && !l.starts_with("---"))
                .take(3)
                .collect::<Vec<_>>()
                .join(" ");
            let snippet = clean_snippet_preview(&preview);
            let norm_body = crate::cloud_sync::normalize_note_body_for_sync(&body_raw, title);
            let body_hash = crate::mobile_vault::canonical_content_hash(&norm_body);
            file_digest_cache.insert(
                rel.to_string(),
                (mtime_ns, len, snippet.clone(), body_hash.clone()),
            );
            (snippet, body_hash, updated_at_ms)
        };

        let mut dim = 0usize;
        let mut flat_vectors: Vec<f32> = Vec::new();
        let mut vec_meta: Vec<HotNoteVecEntry> = Vec::with_capacity(rows.raw_vecs.len());
        for (rel, blob, title, status, mtime, confidence) in rows.raw_vecs {
            let v = blob_to_vec(&blob);
            if v.is_empty() {
                continue;
            }
            if dim == 0 {
                dim = v.len();
            }
            if v.len() != dim {
                continue;
            }
            let (snippet, _, _) = get_or_extract(&rel, &title);
            let offset = flat_vectors.len();
            flat_vectors.extend_from_slice(&v);
            vec_meta.push(HotNoteVecEntry {
                rel_path: rel,
                title,
                status,
                mtime,
                confidence,
                snippet,
                offset,
            });
        }

        // Precompute status string & cache KnowledgeGraph for O(1) backlinks
        let b = crate::manifest::load_manifest(vault_path)
            .ok()
            .map(|m| crate::vault::compute_budget_metrics(vault_path, &m));
        let (graph, broken, orphans) = build_knowledge_graph_with_health(vault_path);
        let budget_str = b
            .map(|bm| {
                format!(
                    "AGENTS:{}L/~{}t MEM:{}/{} USR:{}/{}",
                    bm.agents_md_lines,
                    bm.agents_md_tokens_est,
                    bm.hermes_memory_chars,
                    bm.hermes_memory_limit,
                    bm.hermes_user_chars,
                    bm.hermes_user_limit
                )
            })
            .unwrap_or_default();
        let status_text = format!(
            "notes:{} vec:{}/{} model:{} broken:{} orphans:{} | {}",
            rows.total_notes,
            rows.total_vectors,
            rows.total_notes,
            active_model.as_deref().unwrap_or("fts5-only"),
            broken.len(),
            orphans.len(),
            budget_str
        );

        let mut combined = crate::vault::scan_memory_notes(vault_path).unwrap_or_default();
        combined.extend(crate::vault::scan_sources(vault_path).unwrap_or_default());
        combined.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
        let list_entries: Vec<HotListEntry> = combined
            .into_iter()
            .map(|n| {
                let (_, body_hash, updated_at_ms) = get_or_extract(&n.rel_path, &n.title);
                HotListEntry {
                    rel_path: n.rel_path,
                    note_type: n.note_type,
                    status: n.status,
                    confidence: n.confidence,
                    title: n.title,
                    superseded_by: n.superseded_by,
                    updated_at_ms,
                    body_hash,
                }
            })
            .collect();

        HotVaultSnapshot {
            vault_fp,
            loaded_at: Instant::now(),
            active_model,
            dim,
            flat_vectors,
            vec_meta,
            status_text,
            list_entries,
            graph,
            file_digest_cache,
        }
    }

    /// Synchronously reindex changed files and swap in a fresh immutable in-memory snapshot.
    /// Holds `read_conn` ONLY for fast SQLite row extraction — releases mutex before any disk/HTTP work.
    pub fn refresh_now(&self) {
        let _ = index_vault_hybrid_if_changed(
            &self.vault_path,
            &self.index_dir,
            Some(&self.ollama_url),
            Some(&self.embed_model),
        );
        let ol = detect_ollama_status(&self.index_dir, &self.ollama_url, &self.embed_model);
        let db_path = self.index_dir.join("memorydeck_fts5.db");
        let rows = if let Ok(mut guard) = self.read_conn.lock() {
            if guard.is_none() {
                *guard = open_sqlite_conn(&db_path).ok().map(|c| {
                    let _ = ensure_sqlite_schema(&c);
                    c
                });
            }
            Self::fetch_sqlite_rows(guard.as_ref(), ol.active_model.as_deref())
        } else {
            SqliteSnapshotRows {
                total_notes: ol.indexed_notes,
                total_vectors: ol.indexed_vectors,
                raw_vecs: Vec::new(),
            }
        };
        let prev_snap = self.snapshot.read().ok().map(|s| Arc::clone(&s));
        let new_snap = Self::build_snapshot_from_rows(
            &self.vault_path,
            ol.active_model,
            rows,
            prev_snap.as_ref().map(|s| &s.file_digest_cache),
        );
        if let Ok(mut s) = self.snapshot.write() {
            *s = Arc::new(new_snap);
        }
    }

    pub fn backlinks_hot(&self, target_rel: &str) -> BacklinksReport {
        self.maybe_refresh_if_no_watcher();
        let clean = target_rel.trim().trim_start_matches("./");
        if let Ok(snap) = self.snapshot.read() {
            return backlinks_from_graph(&snap.graph, clean);
        }
        find_backlinks(&self.vault_path, clean)
    }

    fn maybe_refresh_if_no_watcher(&self) {
        if self.watcher_active.load(Ordering::Acquire) {
            return;
        }
        let stale = self
            .snapshot
            .read()
            .ok()
            .map(|s| s.loaded_at.elapsed() >= Duration::from_secs(2))
            .unwrap_or(true);
        if stale {
            let cur_fp = compute_vault_fingerprint(&self.vault_path);
            let prev_fp = self
                .snapshot
                .read()
                .ok()
                .map(|s| s.vault_fp.clone())
                .unwrap_or_default();
            if cur_fp != prev_fp {
                self.refresh_now();
            }
        }
    }

    pub fn status_hot(&self) -> String {
        self.maybe_refresh_if_no_watcher();
        self.snapshot
            .read()
            .map(|s| s.status_text.clone())
            .unwrap_or_else(|_| "notes:0".to_string())
    }

    pub fn list_hot(&self, folder_filter: Option<&str>, status_filter: Option<&str>) -> String {
        self.maybe_refresh_if_no_watcher();
        let Ok(snap) = self.snapshot.read() else {
            return "0 notes".to_string();
        };
        let lines: Vec<String> = snap
            .list_entries
            .iter()
            .filter(|n| status_filter.map(|s| n.status == s).unwrap_or(true))
            .filter(|n| folder_filter.map(|f| n.rel_path.starts_with(f)).unwrap_or(true))
            .map(|n| {
                let sup = if n.superseded_by.is_empty() {
                    String::new()
                } else {
                    format!(" -> {}", n.superseded_by)
                };
                let conf_tag = match n.confidence.as_str() {
                    "confirmed" => "|✓",
                    "hypothesis" => "|?",
                    _ => "",
                };
                format!(
                    "{} [{}|{}{}] {}{}",
                    n.rel_path, n.note_type, n.status, conf_tag, n.title, sup
                )
            })
            .collect();
        if lines.is_empty() {
            "0 notes".to_string()
        } else {
            lines.join("\n")
        }
    }

    pub fn manifest_hot(&self, folder_filter: Option<&str>, status_filter: Option<&str>) -> String {
        self.maybe_refresh_if_no_watcher();
        let Ok(snap) = self.snapshot.read() else {
            return "[]".to_string();
        };
        let items: Vec<JsonValue> = snap
            .list_entries
            .iter()
            .filter(|n| status_filter.map(|s| n.status == s).unwrap_or(true))
            .filter(|n| folder_filter.map(|f| n.rel_path.starts_with(f)).unwrap_or(true))
            .map(|n| {
                json!({
                    "relPath": n.rel_path,
                    "kind": n.note_type,
                    "status": n.status,
                    "title": n.title,
                    "updatedAtMs": n.updated_at_ms,
                    "bodyHash": n.body_hash,
                })
            })
            .collect();
        serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string())
    }

    /// Sub-millisecond cached Markdown read with strict symlink-escape validation and live mtime freshness check.
    pub fn read_hot(
        &self,
        raw_rel_path: &str,
        section: Option<&str>,
        lines_range: Option<&str>,
        max_chars: usize,
    ) -> Result<String> {
        let rel_path = raw_rel_path.trim().trim_start_matches("./");
        let full = crate::vault::safe_vault_join(&self.vault_path, rel_path)?;
        let meta = fs::metadata(&full)
            .with_context(|| format!("Failed to read {}", full.display()))?;
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let len = meta.len();

        let content_arc: Arc<String> = if len > 256 * 1024 {
            Arc::new(
                fs::read_to_string(&full)
                    .with_context(|| format!("Failed to read {}", full.display()))?,
            )
        } else if let Ok(cache) = self.file_read_cache.read() {
            if let Some(hit) = cache.get(rel_path) {
                if hit.mtime_ns == mtime_ns && hit.len == len {
                    Arc::clone(&hit.content)
                } else {
                    drop(cache);
                    self.load_and_cache_file(rel_path, &full, mtime_ns, len)?
                }
            } else {
                drop(cache);
                self.load_and_cache_file(rel_path, &full, mtime_ns, len)?
            }
        } else {
            Arc::new(
                fs::read_to_string(&full)
                    .with_context(|| format!("Failed to read {}", full.display()))?,
            )
        };

        Ok(crate::vault::slice_vault_markdown(
            &content_arc,
            rel_path,
            section,
            lines_range,
            max_chars,
        ))
    }

    fn load_and_cache_file(
        &self,
        rel_path: &str,
        full: &Path,
        mtime_ns: u128,
        len: u64,
    ) -> Result<Arc<String>> {
        let raw = fs::read_to_string(full)
            .with_context(|| format!("Failed to read {}", full.display()))?;
        let arc = Arc::new(raw);
        if let Ok(mut cache) = self.file_read_cache.write() {
            if cache.len() >= 256 && !cache.contains_key(rel_path) {
                if let Some(first_k) = cache.keys().next().cloned() {
                    cache.remove(&first_k);
                }
            }
            cache.insert(
                rel_path.to_string(),
                CachedReadFile {
                    mtime_ns,
                    len,
                    content: Arc::clone(&arc),
                },
            );
        }
        Ok(arc)
    }

    /// Sub-millisecond Hybrid RRF search over persistent WAL FTS5 + contiguous in-RAM flat f32 matrix.
    pub fn search_hot(
        &self,
        query: &str,
        limit: usize,
        folder_filter: Option<&str>,
        status_filter: Option<&str>,
    ) -> Result<(String, Vec<VaultSearchHit>)> {
        self.maybe_refresh_if_no_watcher();
        let snap = self
            .snapshot
            .read()
            .map(|s| Arc::clone(&s))
            .map_err(|_| anyhow::anyhow!("HotMcpEngine snapshot lock poisoned"))?;

        // 1. Keyword FTS5 BM25 on persistent warm SQLite connection (zero open/schema overhead)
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

        let mut fts_ranks: HashMap<String, (usize, String, String, String, i64, String)> =
            HashMap::new();
        let mut exact_ranks: HashMap<String, ExactBodyHit> = HashMap::new();
        let query_has_special = query
            .chars()
            .any(|c| c.is_ascii_digit() || (!c.is_alphanumeric() && !c.is_whitespace()));

        {
            let db_path = self.index_dir.join("memorydeck_fts5.db");
            if let Ok(mut guard) = self.read_conn.lock() {
                if guard.is_none() {
                    *guard = open_sqlite_conn(&db_path).ok().map(|c| {
                        let _ = ensure_sqlite_schema(&c);
                        c
                    });
                }
                if let Some(ref conn) = *guard {
                    if !terms.is_empty() {
                        let query_variants: Vec<String> = if terms.len() > 1 {
                            vec![terms.join(" AND "), terms.join(" OR ")]
                        } else {
                            vec![terms[0].clone()]
                        };
                        if let Ok(mut stmt) = conn.prepare_cached(
                            "SELECT f.rel_path, f.title, snippet(notes_fts, 2, '[', ']', '…', 28) AS snip, m.status, COALESCE(m.mtime, 0), COALESCE(m.confidence, '')
                             FROM notes_fts f
                             LEFT JOIN notes_meta m ON m.rel_path = f.rel_path
                             WHERE notes_fts MATCH ?1
                             ORDER BY bm25(notes_fts, 1.0, 5.0, 1.0)
                             LIMIT 35",
                        ) {
                            let mut rank = 1usize;
                            for fts_query in query_variants {
                                if let Ok(rows) = stmt.query_map(params![fts_query], |row| {
                                    Ok((
                                        row.get::<_, String>(0)?,
                                        row.get::<_, String>(1)?,
                                        row.get::<_, String>(2)?,
                                        row.get::<_, Option<String>>(3)?
                                            .unwrap_or_else(|| "active".to_string()),
                                        row.get::<_, i64>(4).unwrap_or(0),
                                        row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                                    ))
                                }) {
                                    for (rel, title, snip, st, mtime, conf) in rows.flatten() {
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
                                        fts_ranks.insert(rel, (rank, title, snip, st, mtime, conf));
                                        rank += 1;
                                    }
                                }
                            }
                        }
                    }
                    exact_ranks = exact_body_search_sqlite(conn, query, folder_filter, status_filter);
                }
            }
        }

        // 2. Contiguous in-memory vector dot product (zero SQLite BLOB reads, zero Vec allocations, zero disk preview reads)
        let mut vec_ranks: HashMap<String, (usize, f32, usize)> = HashMap::new();
        let mut search_mode = if fts_ranks.is_empty() && !exact_ranks.is_empty() {
            "FTS5 + Exact Match (keyword)".to_string()
        } else {
            "FTS5 BM25 (keyword)".to_string()
        };

        if snap.dim > 0 && !snap.vec_meta.is_empty() {
            if let Some(ref model) = snap.active_model {
                let q_key = format!("{}|{}", model, fnv1a_hex(query.trim()));
                let cached_q = self
                    .query_vec_cache
                    .read()
                    .ok()
                    .and_then(|c| c.get(&q_key).cloned());
                let q_vec_opt = if cached_q.is_some() {
                    cached_q
                } else if let Ok(v) = ollama_embed_text_with_timeout(
                    &self.ollama_url,
                    model,
                    query,
                    Duration::from_millis(2500),
                ) {
                    if let Ok(mut c) = self.query_vec_cache.write() {
                        if c.len() >= 512 && !c.contains_key(&q_key) {
                            if let Some(first_k) = c.keys().next().cloned() {
                                c.remove(&first_k);
                            }
                        }
                        c.insert(q_key.clone(), v.clone());
                    }
                    let _ = self.async_tx.try_send(AsyncDbJob::PersistQueryEmbed {
                        query_key: q_key,
                        model: model.clone(),
                        vec: v.clone(),
                    });
                    Some(v)
                } else {
                    None
                };

                if let Some(ref q_vec) = q_vec_opt {
                    if q_vec.len() == snap.dim {
                        let mut scored: Vec<(usize, f32)> = Vec::with_capacity(snap.vec_meta.len());
                        for (idx, meta) in snap.vec_meta.iter().enumerate() {
                            if let Some(ff) = folder_filter {
                                if !meta.rel_path.starts_with(ff) {
                                    continue;
                                }
                            }
                            if let Some(sf) = status_filter {
                                if meta.status != sf {
                                    continue;
                                }
                            }
                            let slice = &snap.flat_vectors[meta.offset..meta.offset + snap.dim];
                            let sim = dot_product(q_vec, slice);
                            if sim >= 0.30 {
                                scored.push((idx, sim));
                            }
                        }
                        scored.sort_by(|a, b| {
                            b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal)
                        });
                        for (rank_idx, (meta_idx, sim)) in scored.into_iter().take(25).enumerate() {
                            let rel = snap.vec_meta[meta_idx].rel_path.clone();
                            vec_ranks.insert(rel, (rank_idx + 1, sim, meta_idx));
                        }
                        if !vec_ranks.is_empty() {
                            search_mode = format!("Hybrid RRF (FTS5 + Ollama {model})");
                        }
                    }
                }
            }
        }

        // 3. Reciprocal Rank Fusion (k = 60) with zero disk I/O
        let mut all_paths: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for k in fts_ranks.keys() {
            all_paths.insert(k.as_str());
        }
        for k in exact_ranks.keys() {
            all_paths.insert(k.as_str());
        }
        for k in vec_ranks.keys() {
            all_paths.insert(k.as_str());
        }

        let k_rrf = 60.0_f64;
        let mut fused: Vec<VaultSearchHit> = Vec::with_capacity(all_paths.len());
        for rel in all_paths {
            let fts = fts_ranks.get(rel);
            let exact = exact_ranks.get(rel);
            let vec = vec_ranks.get(rel);
            let vec_meta_ref = vec.map(|&(_, _, idx)| &snap.vec_meta[idx]);

            let mut rrf = 0.0_f64;
            if let Some((r, _, _, _, _, _)) = fts {
                rrf += 1.0 / (k_rrf + *r as f64);
            }
            if let Some(ex) = exact {
                if fts.is_some() {
                    rrf += 0.25 / (k_rrf + ex.rank as f64);
                } else {
                    rrf += 1.15 / (k_rrf + ex.rank as f64);
                }
            }
            if let Some((r, _, _)) = vec {
                rrf += 1.0 / (k_rrf + *r as f64);
            }
            let note_status = fts
                .map(|x| x.3.as_str())
                .or_else(|| exact.map(|x| x.status.as_str()))
                .or_else(|| vec_meta_ref.map(|m| m.status.as_str()))
                .unwrap_or("active");
            let note_mtime = fts
                .map(|x| x.4)
                .or_else(|| exact.map(|x| x.mtime))
                .or_else(|| vec_meta_ref.map(|m| m.mtime))
                .unwrap_or(0);
            let note_conf = fts
                .map(|x| x.5.as_str())
                .or_else(|| exact.map(|x| x.confidence.as_str()))
                .or_else(|| vec_meta_ref.map(|m| m.confidence.as_str()))
                .unwrap_or("");

            if status_filter.is_none() && note_status == "superseded" {
                rrf *= 0.45;
            } else if note_conf == "confirmed" {
                rrf *= 1.03;
            } else if note_conf == "hypothesis" {
                rrf *= 0.92;
            }
            rrf += (note_mtime.max(0) as f64 / 2_000_000_000.0) * 0.00001;

            let match_mode = match (fts.is_some(), exact.is_some(), vec.is_some()) {
                (true, _, true) | (_, true, true) => "hybrid",
                (true, _, false) => "fts5",
                (false, true, false) => "exact",
                _ => "semantic",
            };
            let (title, snippet) = if let Some((_, t, s, _, _, _)) = fts {
                let prefer_exact = exact
                    .filter(|ex| ex.exact_in_body && (query_has_special || !s.contains('[')));
                if let Some(ex) = prefer_exact {
                    (t.clone(), ex.snippet.clone())
                } else {
                    (t.clone(), clean_snippet_preview(s))
                }
            } else if let Some(ex) = exact {
                (ex.title.clone(), ex.snippet.clone())
            } else if let Some(m) = vec_meta_ref {
                (m.title.clone(), m.snippet.clone())
            } else {
                (rel.to_string(), String::new())
            };

            fused.push(VaultSearchHit {
                rel_path: rel.to_string(),
                title,
                snippet,
                score: (rrf * 1_000_000.0).round() / 1_000_000.0,
                match_mode: match_mode.to_string(),
                semantic_sim: vec.map(|(_, s, _)| (*s * 1000.0).round() / 1000.0),
                confidence: note_conf.to_string(),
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

    /// Non-blocking async telemetry dispatch (<1 microsecond on request thread).
    #[allow(clippy::too_many_arguments)]
    pub fn record_telemetry_async(
        &self,
        tool: &str,
        mode: &str,
        target: &str,
        hits: usize,
        latency_ms: u64,
        chars_returned: usize,
        read_path: Option<String>,
        hit_paths: Vec<String>,
    ) {
        let _ = self.async_tx.try_send(AsyncDbJob::Telemetry {
            tool: tool.to_string(),
            mode: mode.to_string(),
            target: target.to_string(),
            hits,
            latency_ms,
            chars_returned,
            read_path,
            hit_paths,
        });
    }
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

        // Write a new decision that supersedes ADR-001-unified-agent-memory
        let rel = write_structured_memory_note(
            &vault,
            "decision",
            "002-rust-hybrid-mcp",
            "Use Native Rust Hybrid MCP",
            "Replaces external Python indexer with [[01_context/system_patterns]] FTS5 + Ollama RRF.",
            "codex",
            &["rust".to_string(), "mcp".to_string()],
            Some("ADR-001-unified-agent-memory"),
        )
        .unwrap();
        assert_eq!(rel, "02_memory/decisions/002-rust-hybrid-mcp.md");

        // Verify atomic supersession
        let old_raw =
            fs::read_to_string(vault.join("02_memory/decisions/ADR-001-unified-agent-memory.md"))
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
            .any(|s| s.contains("ADR-001-unified-agent-memory")));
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

    #[test]
    fn prop_yaml_frontmatter_roundtrip_arbitrary_evidence() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let hostile_inputs = [
            "commit abc123: verified \"quoted\" & 'single' \\backslash\\",
            "line1\n---\nstatus: \"superseded\"\nline2\r\nline3",
            "Unicode: 驗證成功 αβγ — [[06_sources/paper-a]]",
            &"x".repeat(520),
        ];
        for (i, raw_ev) in hostile_inputs.iter().enumerate() {
            let title = format!("Title #{i}: \"colon\" & 'quote'\nnewline");
            let rel = write_structured_memory_note_with_meta(
                &vault,
                "lesson",
                &format!("fuzz-{i}"),
                &title,
                "Body content.",
                "tester",
                &["fuzz".into()],
                None,
                Some("confirmed"),
                Some(raw_ev),
            )
            .unwrap();
            let raw = fs::read_to_string(vault.join(&rel)).unwrap();
            let (fm_opt, _body, err) = crate::vault::parse_frontmatter_detailed(&raw);
            assert!(err.is_none(), "YAML parse failed for case {i}: {err:?}\n{raw}");
            let fm = fm_opt.expect("frontmatter missing");
            assert_eq!(fm.get("confidence").and_then(|v| v.as_str()), Some("confirmed"));
            let expected_ev = sanitize_evidence(Some(raw_ev)).unwrap();
            assert_eq!(
                fm.get("evidence").and_then(|v| v.as_str()),
                Some(expected_ev.as_str())
            );
            assert!(expected_ev.chars().count() <= 280);
            assert!(!expected_ev.contains('\n') && !expected_ev.contains('\r'));
        }

        // Legacy/unspecified notes must omit confidence & evidence lines completely
        let plain_rel = write_structured_memory_note_with_meta(
            &vault,
            "fact",
            "plain-note",
            "Plain Fact",
            "Simple body.",
            "tester",
            &[],
            None,
            None,
            None,
        )
        .unwrap();
        let plain_raw = fs::read_to_string(vault.join(&plain_rel)).unwrap();
        assert!(!plain_raw.contains("confidence:"));
        assert!(!plain_raw.contains("evidence:"));
    }

    #[test]
    fn prop_note_edit_preserves_access_stats() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let index = dir.path().join("index");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        let rel = write_structured_memory_note_with_meta(
            &vault,
            "fact",
            "durable-counter",
            "Durable Counter Fact",
            "Initial content.",
            "tester",
            &["telemetry".into()],
            None,
            Some("hypothesis"),
            None,
        )
        .unwrap();

        index_vault_hybrid(&vault, &index, None, None).unwrap();
        for _ in 0..4 {
            record_mcp_event_with_paths(
                &index,
                "memorydeck_read",
                "read",
                &rel,
                0,
                1,
                120,
                Some(&rel),
                &[],
            );
        }
        for _ in 0..3 {
            record_mcp_event_with_paths(
                &index,
                "memorydeck_find",
                "fts5",
                "durable",
                1,
                1,
                90,
                None,
                &[rel.clone()],
            );
        }

        // Edit the note and force BOTH incremental AND full rebuilds
        append_to_vault_note_with_meta(
            &vault,
            &rel,
            "Verified with unit test.",
            Some("confirmed"),
            Some("cargo test prop_note_edit_preserves_access_stats"),
        )
        .unwrap();
        index_vault_hybrid(&vault, &index, None, None).unwrap();

        // Simulate forced full FTS rebuild by clearing schema_v
        let conn = open_sqlite_conn(&index.join("memorydeck_fts5.db")).unwrap();
        conn.execute("DELETE FROM index_state WHERE key = 'schema_v'", [])
            .unwrap();
        drop(conn);
        index_vault_hybrid(&vault, &index, None, None).unwrap();

        let (stats, total_reads, _) = get_note_access_stats(&index);
        let st = stats.get(&rel).expect("access stats must survive reindex");
        assert_eq!(st.read_count, 4);
        assert_eq!(st.find_hit_count, 3);
        assert_eq!(total_reads, 4);
    }

    #[test]
    fn test_section_read_never_hides_superseded_or_hypothesis() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        let hyp_rel = write_structured_memory_note_with_meta(
            &vault,
            "lesson",
            "untested-rule",
            "Untested Rule",
            "## Rule\nRetry with jitter.",
            "tester",
            &["retry".into()],
            None,
            Some("hypothesis"),
            None,
        )
        .unwrap();
        let sliced_hyp = crate::vault::read_vault_section_or_lines(
            &vault,
            &hyp_rel,
            Some("Rule"),
            None,
            2400,
        )
        .unwrap();
        assert!(
            sliced_hyp.starts_with("[meta: confidence=hypothesis]\n"),
            "Expected hypothesis banner, got: {sliced_hyp}"
        );
        assert!(sliced_hyp.contains("Retry with jitter."));

        // Supersede ADR-001 and verify sliced read exposes status=superseded + superseded_by
        let _new_rel = write_structured_memory_note_with_meta(
            &vault,
            "decision",
            "adr-002-new",
            "New ADR",
            "## Decision\nUse v2.",
            "tester",
            &[],
            Some("ADR-001"),
            Some("confirmed"),
            Some("benchmarked"),
        )
        .unwrap();
        let sliced_sup = crate::vault::read_vault_section_or_lines(
            &vault,
            "02_memory/decisions/ADR-001-unified-agent-memory.md",
            Some("ADR-001"),
            None,
            2400,
        )
        .unwrap();
        assert!(
            sliced_sup.contains("status=superseded") && sliced_sup.contains("superseded_by=ADR-002-new"),
            "Superseded banner missing on sliced read: {sliced_sup}"
        );
    }

    #[test]
    fn test_mcp_schema_token_ceiling_invariant() {
        let tools = mcp_tool_definitions();
        let arr = tools.as_array().expect("tool definitions must be array");
        assert_eq!(arr.len(), 4, "Must stay strictly at 4 multiplexed MCP tools");
        let bytes = builtin_mcp_schema_bytes();
        let tokens = builtin_mcp_schema_tokens_est();
        assert!(
            bytes <= 2480,
            "MCP schema + instructions grew beyond ceiling: {bytes} bytes ({tokens} tok)"
        );
        assert!(
            tokens <= 480,
            "MCP schema token overhead exceeded 480 tok/turn: {tokens}"
        );
    }

    #[test]
    fn test_companion_mac_warmup_and_borges_bloat_invariants() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let index = dir.path().join("index");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        // Write a >6,000 char note (Borges/Ollama truncation cliff) and a hot hypothesis
        let huge_rel = write_structured_memory_note_with_meta(
            &vault,
            "fact",
            "huge-note",
            "Huge Note",
            &"word ".repeat(1400),
            "tester",
            &[],
            None,
            None,
            None,
        )
        .unwrap();
        let hot_hyp = write_structured_memory_note_with_meta(
            &vault,
            "lesson",
            "hot-hyp",
            "Hot Hypothesis",
            "Needs verification.",
            "tester",
            &[],
            None,
            Some("hypothesis"),
            None,
        )
        .unwrap();

        // Push MEMORY.md above 1,760 chars while referencing an unread note
        let padded_mem = format!(
            "# Shared Agent Memory\n\n## Hermes Compact Summary\n\n{}\n\n- [[01_context/system_patterns]]\n",
            "a ".repeat(950)
        );
        fs::write(vault.join("MEMORY.md"), padded_mem).unwrap();

        // Only 2 reads total (below Companion Mac 25-read warmup threshold)
        for _ in 0..2 {
            record_mcp_event_with_paths(
                &index,
                "memorydeck_read",
                "read",
                &hot_hyp,
                0,
                1,
                80,
                Some(&hot_hyp),
                &[],
            );
        }

        let manifest = crate::manifest::load_manifest(&vault).unwrap();
        let budgets = crate::vault::compute_budget_metrics(&vault, &manifest);
        let (graph, _, _) = build_knowledge_graph_with_health(&vault);
        let mem_notes = crate::vault::scan_memory_notes(&vault).unwrap();
        let sources = crate::vault::scan_sources(&vault).unwrap();

        let (bloated, high_drift, cold_fresh, _, _) =
            evaluate_extended_health(&vault, &index, &graph, &mem_notes, &sources, &budgets);
        assert!(bloated
            .iter()
            .any(|b| b.rel_path == huge_rel && b.reason == "exceeds_6k_embed_window"));
        assert!(high_drift
            .iter()
            .any(|h| h.rel_path == hot_hyp && h.reason == "frequently_read_hypothesis"));
        assert!(
            cold_fresh.is_empty(),
            "Companion Mac cold start must NOT flag cold MEMORY.md pointers before warmup"
        );

        // Now warm up telemetry (>= 25 reads AND >= 14 days old)
        let old_ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64
            - 20 * 86_400;
        let conn = open_sqlite_conn(&index.join("memorydeck_fts5.db")).unwrap();
        conn.execute(
            "UPDATE note_access_stats SET read_count = 30, first_seen_at = ?1 WHERE rel_path = ?2",
            params![old_ts, &hot_hyp],
        )
        .unwrap();
        drop(conn);

        let (_, _, cold_warm, _, _) =
            evaluate_extended_health(&vault, &index, &graph, &mem_notes, &sources, &budgets);
        assert!(
            cold_warm.iter().any(|p| p == "01_context/system_patterns.md"),
            "Warm telemetry should surface unvisited MEMORY.md pointers: {cold_warm:?}"
        );
    }

    #[test]
    fn test_bootstrapped_agents_md_under_300_tokens() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();
        let agents_md = fs::read_to_string(vault.join("AGENTS.md")).unwrap();
        let toks = crate::vault::estimate_tokens(&agents_md);
        assert!(toks <= 300, "Bootstrapped AGENTS.md exceeded 300 tokens: {toks}");
    }

    #[test]
    fn test_hot_mcp_engine_cache_freshness_manifest_and_unrolled_dot() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let index = dir.path().join("index");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        write_structured_memory_note_with_meta(
            &vault,
            "fact",
            "quantum-latency",
            "Quantum Latency Optimization",
            "Contiguous flat vectors eliminate per-note allocations during hybrid search.",
            "codex",
            &["perf".to_string()],
            None,
            Some("confirmed"),
            Some("benchmarked"),
        )
        .unwrap();

        let engine = HotMcpEngine::new(
            vault.clone(),
            index.clone(),
            "http://127.0.0.1:1".to_string(),
            "nomic-embed-text".to_string(),
        );

        let st = engine.status_hot();
        assert!(st.contains("notes:"), "status should include notes count: {st}");

        let list = engine.list_hot(Some("02_memory/"), Some("active"));
        assert!(list.contains("quantum-latency.md"), "list should contain note: {list}");

        let manifest_raw = engine.manifest_hot(Some("02_memory/"), Some("active"));
        let manifest_val: JsonValue = serde_json::from_str(&manifest_raw).unwrap();
        let arr = manifest_val.as_array().unwrap();
        assert!(arr.iter().any(|x| {
            x["relPath"] == "02_memory/facts/quantum-latency.md"
                && x["bodyHash"].as_str().map(|s| s.len() == 64).unwrap_or(false)
        }));

        let (_, hits) = engine
            .search_hot("contiguous flat vectors", 5, None, None)
            .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].rel_path, "02_memory/facts/quantum-latency.md");

        let read1 = engine
            .read_hot("02_memory/facts/quantum-latency.md", None, Some("1-30"), 2400)
            .unwrap();
        assert!(read1.contains("Contiguous flat vectors"));

        // External disk edit must immediately bust the mtime+size read cache without waiting for watcher
        std::thread::sleep(Duration::from_millis(15));
        append_to_vault_note(
            &vault,
            "02_memory/facts/quantum-latency.md",
            "Updated externally with keep-alive pooling.",
        )
        .unwrap();
        let read2 = engine
            .read_hot("02_memory/facts/quantum-latency.md", None, None, 2400)
            .unwrap();
        assert!(read2.contains("Updated externally with keep-alive pooling."));

        // Verify 4-way unrolled dot_product matches scalar across all remainder classes (0..9 + 768)
        for len in [0usize, 1, 2, 3, 4, 5, 7, 8, 9, 768] {
            let a: Vec<f32> = (0..len).map(|i| ((i as f32) * 0.13).sin()).collect();
            let b: Vec<f32> = (0..len).map(|i| ((i as f32) * 0.29).cos()).collect();
            let expected: f32 = a.iter().zip(b.iter()).map(|(x, y)| x * y).sum();
            let got = dot_product(&a, &b);
            assert!(
                (got - expected).abs() < 1e-4,
                "dot_product mismatch for len={len}: got {got} expected {expected}"
            );
        }
    }

    #[test]
    fn test_body_keyword_formatted_number_substring_and_unicode_search() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let index = dir.path().join("index");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        // 1. Journal note with formatted currency `HK$32,000` (exact regression case!)
        let journal_dir = vault.join("05_journals/cloud/muse");
        fs::create_dir_all(&journal_dir).unwrap();
        let journal_rel = "05_journals/cloud/muse/2026_12_29_offer-update.md";
        fs::write(
            vault.join(journal_rel),
            "---\ntitle: \"Muse Memory Update\"\nstatus: \"active\"\n---\n\n# Career\nLucas accepted the IBM AI Engineer offer on 2026-12-31 at HK$32,000 per month, with 10 percent bonus.\n",
        )
        .unwrap();

        // 2. Fact note with unformatted `32000`, mid-word identifier, version string, and CJK text
        let fact_rel = write_structured_memory_note(
            &vault,
            "fact",
            "release-notes-and-tokens",
            "Release Notes & OAuth",
            "Shipped release v1.0.12 with oauth_pkce_s256 flow, Cmd+F in-note find, raw budget 32000, list: 32, 000, and anti-hallucination marker 從缺.",
            "codex",
            &["release".to_string()],
            None,
        )
        .unwrap();

        // 3. Separate note that only has `"32, 000"` (comma + space) must NOT false-match `"32000"`
        let noise_rel = write_structured_memory_note(
            &vault,
            "fact",
            "comma-space-list",
            "Comma Space Numbers",
            "Sequence values are 32, 000, 14 in CSV format.",
            "codex",
            &["csv".to_string()],
            None,
        )
        .unwrap();

        index_vault_hybrid(&vault, &index, None, None).unwrap();

        // Property 1: Searching `32000` finds BOTH `HK$32,000` journal AND `32000` fact, never `32, 000` noise
        let (_, hits_num) = search_vault_hybrid(&vault, &index, None, None, "32000", 10, None, None).unwrap();
        let j_hit = hits_num
            .iter()
            .find(|h| h.rel_path == journal_rel)
            .expect("searching 32000 must find note containing HK$32,000");
        assert!(
            j_hit.snippet.contains("[32,000]"),
            "snippet should highlight matched formatted number: {}",
            j_hit.snippet
        );
        assert!(
            hits_num.iter().any(|h| h.rel_path == fact_rel),
            "searching 32000 must also find note containing literal 32000"
        );
        assert!(
            !hits_num.iter().any(|h| h.rel_path == noise_rel),
            "searching 32000 must NOT false-match comma+space '32, 000'"
        );

        // Property 2: Searching `32,000` finds BOTH `HK$32,000` and literal `32000`
        let (_, hits_comma) = search_vault_hybrid(&vault, &index, None, None, "32,000", 10, None, None).unwrap();
        assert!(hits_comma.iter().any(|h| h.rel_path == journal_rel));
        assert!(hits_comma.iter().any(|h| h.rel_path == fact_rel));

        // Property 3: Mid-word substring (`pkce` inside `oauth_pkce_s256`) and punctuation (`1.0.12`, `Cmd+F`)
        for q in ["pkce", "1.0.12", "Cmd+F", "從缺"] {
            let (_, hits) = search_vault_hybrid(&vault, &index, None, None, q, 10, None, None).unwrap();
            assert!(
                hits.iter().any(|h| h.rel_path == fact_rel),
                "searching '{q}' must find {fact_rel}, got: {:?}",
                hits.iter().map(|h| &h.rel_path).collect::<Vec<_>>()
            );
        }

        // Property 4: Multi-word mixed query (`IBM 32000`) matches non-adjacent terms in journal
        let (_, hits_mixed) = search_vault_hybrid(&vault, &index, None, None, "IBM 32000", 10, None, None).unwrap();
        assert_eq!(
            hits_mixed.first().map(|h| h.rel_path.as_str()),
            Some(journal_rel),
            "IBM 32000 should rank the IBM HK$32,000 journal #1"
        );

        // Property 5: HotMcpEngine::search_hot returns identical exact/numeric coverage for MCP & HTTP agents
        let engine = HotMcpEngine::new(
            vault.clone(),
            index.clone(),
            "http://127.0.0.1:1".to_string(),
            "nomic-embed-text".to_string(),
        );
        let (_, hot_hits) = engine.search_hot("32000", 10, None, None).unwrap();
        assert!(
            hot_hits.iter().any(|h| h.rel_path == journal_rel && h.snippet.contains("[32,000]")),
            "HotMcpEngine::search_hot('32000') must find HK$32,000 journal"
        );
        let (_, hot_sub) = engine.search_hot("1.0.12", 10, None, None).unwrap();
        assert!(hot_sub.iter().any(|h| h.rel_path == fact_rel));
    }
}
