use anyhow::{Context, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use walkdir::WalkDir;

use crate::config::{expand_path, resolve_binary_abs, state_dir};
use crate::manifest::McpServerSpec;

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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSearchHit {
    pub rel_path: String,
    pub title: String,
    pub snippet: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpSearchResponse {
    pub engine_used: String,
    pub query: String,
    pub latency_ms: u64,
    pub raw_mcp_output: Option<String>,
    pub hits: Vec<VaultSearchHit>,
}

/// Locate our built-in `memorydeck-mcp` binary for zero-dependency Rust FTS5 fallback.
pub fn resolve_builtin_mcp_binary(repo_path: Option<&Path>) -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("memorydeck-mcp");
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    let state_bin = state_dir().join("bin").join("memorydeck-mcp");
    if state_bin.is_file() {
        return Some(state_bin);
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
    resolve_binary_abs("memorydeck-mcp")
}

pub fn resolve_mcp_command(
    vault_path: &Path,
    repo_path: Option<&Path>,
    spec: &McpServerSpec,
) -> Result<ResolvedMcpSpec> {
    let index_dir = expand_path(&spec.index_dir, Some(vault_path));
    let index_dir_str = index_dir.to_string_lossy().to_string();

    let want_basic_memory = spec.engine != "memorydeck-fts5";
    let uvx_abs = spec
        .uvx_path
        .as_deref()
        .and_then(resolve_binary_abs)
        .or_else(|| resolve_binary_abs("uvx"));

    if want_basic_memory {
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

    // Fallback to built-in Rust SQLite FTS5 MCP binary
    let fts_bin = resolve_builtin_mcp_binary(repo_path)
        .unwrap_or_else(|| state_dir().join("bin").join("memorydeck-mcp"));
    let mut env = BTreeMap::new();
    env.insert(
        "MEMORYDECK_VAULT_PATH".to_string(),
        vault_path.to_string_lossy().to_string(),
    );
    env.insert("MEMORYDECK_INDEX_DIR".to_string(), index_dir_str.clone());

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

/// Ensure `~/.memorydeck/index/` exists outside `~/agent_vault` and initialize BOTH
/// `basic-memory` isolated project config (if uvx is available) AND our local FTS5 SQLite index.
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

    // Always keep the fast local SQLite FTS5 index fresh in ~/.memorydeck/index/memorydeck_fts5.db
    let _ = index_vault_fts5(vault_path, &index_dir);

    // Configure basic-memory isolated config.json strictly inside ~/.memorydeck/index/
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
            json!({
                spec.project_name.clone(): vault_str
            }),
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

        // Ensure .bmignore protects skills, global rules, atomic claims, scripts, and sync conflicts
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

/// Build or refresh a local SQLite FTS5 index strictly inside `index_dir/memorydeck_fts5.db`.
pub fn index_vault_fts5(vault_path: &Path, index_dir: &Path) -> Result<usize> {
    fs::create_dir_all(index_dir)?;
    let db_path = index_dir.join("memorydeck_fts5.db");
    let conn = Connection::open(&db_path)
        .with_context(|| format!("Failed to open FTS5 SQLite DB at {}", db_path.display()))?;

    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE IF NOT EXISTS notes_meta (
             rel_path TEXT PRIMARY KEY,
             title TEXT NOT NULL,
             mtime INTEGER NOT NULL
         );
         CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
             rel_path,
             title,
             body,
             tokenize='porter unicode61'
         );
         DELETE FROM notes_meta;
         DELETE FROM notes_fts;",
    )?;

    let mut count = 0usize;
    let tx = conn.unchecked_transaction()?;
    {
        let mut insert_meta =
            tx.prepare("INSERT OR REPLACE INTO notes_meta (rel_path, title, mtime) VALUES (?1, ?2, ?3)")?;
        let mut insert_fts =
            tx.prepare("INSERT INTO notes_fts (rel_path, title, body) VALUES (?1, ?2, ?3)")?;

        for entry in WalkDir::new(vault_path).into_iter().filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !matches!(name.as_ref(), ".git" | ".obsidian" | ".trash" | ".index" | "node_modules")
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
            let rel_path = match path.strip_prefix(vault_path) {
                Ok(r) => r.to_string_lossy().to_string(),
                Err(_) => continue,
            };
            let body = match fs::read_to_string(path) {
                Ok(b) => b,
                Err(_) => continue,
            };
            let title = body
                .lines()
                .find_map(|l| l.trim().strip_prefix("# ").map(|h| h.trim().to_string()))
                .unwrap_or_else(|| {
                    path.file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&rel_path)
                        .to_string()
                });
            let mtime = fs::metadata(path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);

            insert_meta.execute(params![&rel_path, &title, mtime])?;
            insert_fts.execute(params![&rel_path, &title, &body])?;
            count += 1;
        }
    }
    tx.commit()?;
    Ok(count)
}

/// Query local SQLite FTS5 index with BM25 ranking.
pub fn search_vault_fts5(
    vault_path: &Path,
    index_dir: &Path,
    query: &str,
    limit: usize,
) -> Result<Vec<VaultSearchHit>> {
    let db_path = index_dir.join("memorydeck_fts5.db");
    if !db_path.is_file() {
        index_vault_fts5(vault_path, index_dir)?;
    }
    let conn = Connection::open(&db_path)?;

    // Sanitize user query into safe FTS5 terms (prefix matching with OR for multi-word resilience)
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

    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let fts_query = terms.join(" OR ");

    let mut stmt = conn.prepare(
        "SELECT rel_path, title, snippet(notes_fts, 2, '[', ']', '…', 28) AS snip, bm25(notes_fts) AS rank
         FROM notes_fts
         WHERE notes_fts MATCH ?1
         ORDER BY rank
         LIMIT ?2",
    )?;

    let rows = stmt.query_map(params![fts_query, limit as i64], |row| {
        Ok(VaultSearchHit {
            rel_path: row.get(0)?,
            title: row.get(1)?,
            snippet: row.get(2)?,
            score: row.get::<_, f64>(3).unwrap_or(0.0).abs(),
        })
    })?;

    let mut hits = Vec::new();
    for r in rows {
        if let Ok(hit) = r {
            hits.push(hit);
        }
    }
    Ok(hits)
}

/// Perform a real stdio MCP JSON-RPC session: initialize -> tools/list (and optional tools/call).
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
                Err(_) => anyhow::bail!("MCP server closed stdout before responding to id={target_id}"),
            }
        }
    };

    let deadline = Instant::now() + timeout;

    // 1. initialize
    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "memorydeck", "version": "0.1.0" }
        }
    });
    writeln!(stdin, "{}", init_req)?;
    stdin.flush()?;
    let _init_resp = wait_for_id(1, deadline)?;

    // 2. notifications/initialized
    let init_notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized",
        "params": {}
    });
    writeln!(stdin, "{}", init_notif)?;

    // 3. tools/list
    let list_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/list",
        "params": {}
    });
    writeln!(stdin, "{}", list_req)?;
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

    // 4. Optional tools/call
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
        let call_req = json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": effective_tool,
                "arguments": arguments
            }
        });
        writeln!(stdin, "{}", call_req)?;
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
    let resolved = match ensure_mcp_index_ready(vault_path, repo_path, spec) {
        Ok(r) => r,
        Err(e) => {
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
            };
        }
    };

    let index_outside_vault = !PathBuf::from(&resolved.index_dir).starts_with(vault_path);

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
            message: "MCP handshake and tools/list succeeded over stdio".to_string(),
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

    // Always fetch crisp FTS5 hits for structured UI display
    let _ = index_vault_fts5(vault_path, &index_dir);
    let fts_hits = search_vault_fts5(vault_path, &index_dir, query, 10).unwrap_or_default();

    // Also run a real live MCP stdio `tools/call` against the active engine!
    let (tool_name, tool_args) = if resolved.engine_active == "basic-memory" {
        (
            "bm_search",
            json!({ "query": query, "project": spec.project_name }),
        )
    } else {
        ("vault_search", json!({ "query": query, "limit": 8 }))
    };

    let raw_mcp_output = match run_mcp_stdio_session(
        &resolved,
        Some((tool_name, tool_args)),
        Duration::from_secs(25),
    ) {
        Ok((_, Some(resp))) => {
            // Extract text content from MCP result if present
            resp.get("result")
                .and_then(|r| r.get("content"))
                .and_then(|c| c.as_array())
                .and_then(|arr| arr.first())
                .and_then(|item| item.get("text"))
                .and_then(|t| t.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some(serde_json::to_string_pretty(&resp).unwrap_or_default()))
        }
        Ok((_, None)) => None,
        Err(e) => Some(format!("MCP live call warning (using FTS5 index): {e}")),
    };

    Ok(McpSearchResponse {
        engine_used: resolved.engine_active,
        query: query.to_string(),
        latency_ms: start.elapsed().as_millis() as u64,
        raw_mcp_output,
        hits: fts_hits,
    })
}
