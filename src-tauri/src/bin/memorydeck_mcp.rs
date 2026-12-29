//! MemoryDeck Ultra-Lean Native Rust Hybrid MCP Server (`memorydeck-mcp` v1.0.0)
//! Supports BOTH:
//!   - Local stdio JSON-RPC 2.0 (default) for Codex, Claude Code, Antigravity, Gemini CLI, Hermes, Cursor, Pi, Zed
//!   - Streamable HTTP (`--http --port 7842 [--token SECRET]`) for Gemini web/mobile app (`gemini.google.com` Custom Apps) & remote HTTPS tunnels (Tailscale Funnel / Cloudflare Tunnel)
//! Token-optimized 4-tool multiplexed surface (~476 tok/turn total tax) + compact outputs + query embed cache.

use chrono::Local;
use memorydeck_lib::{
    config::{default_index_dir, detect_hostname, home_dir},
    manifest::load_manifest,
    mcp::{
        append_to_vault_note_with_meta, build_knowledge_graph_with_health, detect_ollama_status,
        find_backlinks, index_vault_hybrid_if_changed, mcp_tool_definitions,
        record_mcp_event_with_paths, search_vault_hybrid, write_structured_memory_note_with_meta,
        MCP_INSTRUCTIONS,
    },
    mobile_vault::{
        build_mobile_bundle, build_mobile_snapshot, delete_mobile_note, read_mobile_note,
        save_mobile_note, search_mobile_vault, MobileSaveRequest,
    },
    oauth::{base64_decode, ct_eq_secret, parse_form_urlencoded, OAuthStore},
    vault::{
        compute_budget_metrics, create_claim, read_vault_section_or_lines, release_claim,
        scan_claims, scan_memory_notes, scan_sources, write_vault_file,
    },
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::env;
use std::io::{self, BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MOBILE_PWA_HTML: &str = include_str!("../../assets/mobile.html");
const MOBILE_ICON_PNG: &[u8] = include_bytes!("../../icons/128x128@2x.png");
const MAX_HTTP_LINE_BYTES: usize = 8 * 1024;
const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
const MAX_CONCURRENT_HTTP_WORKERS: usize = 64;
const MAX_MOBILE_AUTH_BODY: usize = 64 * 1024;
const MAX_MOBILE_NOTE_BODY: usize = 512 * 1024;
const MAX_MCP_BODY: usize = 4 * 1024 * 1024;

struct IpAttemptWindow {
    window_start: u64,
    failures: u32,
    strikes: u32,
    locked_until: u64,
}

struct AuthRateLimiter {
    inner: Mutex<RateLimiterInner>,
}

struct RateLimiterInner {
    per_ip: HashMap<String, IpAttemptWindow>,
    global_window_start: u64,
    global_failures: u32,
}

impl AuthRateLimiter {
    fn new() -> Self {
        Self {
            inner: Mutex::new(RateLimiterInner {
                per_ip: HashMap::new(),
                global_window_start: 0,
                global_failures: 0,
            }),
        }
    }

    fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    /// Returns `Some(retry_after_secs)` if blocked, or `None` if allowed.
    fn check(&self, ip: &str) -> Option<u64> {
        let now = Self::now_secs();
        let Ok(mut st) = self.inner.lock() else {
            return None;
        };
        if now.saturating_sub(st.global_window_start) >= 60 {
            st.global_window_start = now;
            st.global_failures = 0;
        }
        if st.global_failures >= 25 {
            return Some(60u64.saturating_sub(now.saturating_sub(st.global_window_start)).max(5));
        }
        if let Some(entry) = st.per_ip.get(ip) {
            if entry.locked_until > now {
                return Some(entry.locked_until - now);
            }
        }
        None
    }

    fn record_failure(&self, ip: &str) -> Option<u64> {
        let now = Self::now_secs();
        let Ok(mut st) = self.inner.lock() else {
            return None;
        };
        if now.saturating_sub(st.global_window_start) >= 60 {
            st.global_window_start = now;
            st.global_failures = 0;
        }
        st.global_failures += 1;

        if st.per_ip.len() >= 1024 && !st.per_ip.contains_key(ip) {
            if let Some(oldest_k) = st
                .per_ip
                .iter()
                .min_by_key(|(_, v)| v.window_start)
                .map(|(k, _)| k.clone())
            {
                st.per_ip.remove(&oldest_k);
            }
        }

        let entry = st.per_ip.entry(ip.to_string()).or_insert(IpAttemptWindow {
            window_start: now,
            failures: 0,
            strikes: 0,
            locked_until: 0,
        });
        if now.saturating_sub(entry.window_start) >= 60 {
            entry.window_start = now;
            entry.failures = 0;
        }
        entry.failures += 1;
        if entry.failures >= 5 {
            entry.strikes = entry.strikes.saturating_add(1);
            let cooldown = match entry.strikes {
                1 => 30,
                2 => 120,
                _ => 600,
            };
            entry.locked_until = now + cooldown;
            entry.failures = 0;
            return Some(cooldown);
        }
        None
    }

    fn record_success(&self, ip: &str) {
        if let Ok(mut st) = self.inner.lock() {
            st.per_ip.remove(ip);
        }
    }
}

fn extract_cookie<'a>(cookie_header: &'a str, name: &str) -> Option<&'a str> {
    for part in cookie_header.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            if k.trim() == name {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val);
                }
            }
        }
    }
    None
}

fn is_allowed_mobile_cors_origin(origin: &str, is_local_peer: bool) -> bool {
    if matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    if is_local_peer
        && matches!(
            origin,
            "http://localhost:1420" | "http://127.0.0.1:1420"
        )
    {
        return true;
    }
    false
}

fn is_valid_host_authority(host: &str) -> bool {
    if host.is_empty() || host.len() > 255 {
        return false;
    }
    host.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']')
    })
}

fn host_without_port(authority: &str) -> &str {
    if let Some(rest) = authority.strip_prefix('[') {
        if let Some((ip6, _)) = rest.split_once(']') {
            return ip6;
        }
        return authority;
    }
    authority.split(':').next().unwrap_or(authority)
}

fn is_exact_loopback_host(authority: &str) -> bool {
    let h = host_without_port(authority.trim()).to_ascii_lowercase();
    matches!(h.as_str(), "127.0.0.1" | "localhost" | "::1")
}

fn redacted_log_path(norm_path: &str) -> &str {
    if norm_path.starts_with("/mcp/") {
        "/mcp/<redacted>"
    } else {
        norm_path
    }
}

fn read_line_limited<R: BufRead>(reader: &mut R, max_bytes: usize) -> Result<String, ()> {
    let mut buf = Vec::new();
    let mut total = 0usize;
    loop {
        let avail = reader.fill_buf().map_err(|_| ())?;
        if avail.is_empty() {
            break;
        }
        if let Some(nl) = avail.iter().position(|&b| b == b'\n') {
            let take = nl + 1;
            if total.saturating_add(take) > max_bytes {
                return Err(());
            }
            buf.extend_from_slice(&avail[..take]);
            reader.consume(take);
            break;
        }
        let n = avail.len();
        if total.saturating_add(n) > max_bytes {
            return Err(());
        }
        buf.extend_from_slice(avail);
        total += n;
        reader.consume(n);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BodyError {
    TooLarge,
    Invalid,
}

struct CliOpts {
    vault: PathBuf,
    index_dir: PathBuf,
    ollama_url: String,
    embed_model: String,
    http_mode: bool,
    port: u16,
    auth_token: Option<String>,
    remote_url: Option<String>,
}

fn parse_args() -> CliOpts {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut opts = CliOpts {
        vault: env::var("MEMORYDECK_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home_dir().join("agent_memory")),
        index_dir: env::var("MEMORYDECK_INDEX_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| default_index_dir()),
        ollama_url: env::var("MEMORYDECK_OLLAMA_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:11434".to_string()),
        embed_model: env::var("MEMORYDECK_EMBED_MODEL")
            .unwrap_or_else(|_| "nomic-embed-text".to_string()),
        http_mode: false,
        port: 7842,
        auth_token: env::var("MEMORYDECK_HTTP_TOKEN").ok(),
        remote_url: env::var("MEMORYDECK_REMOTE_URL").ok(),
    };

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--dir" if i + 1 < args.len() => {
                opts.vault = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--index-dir" if i + 1 < args.len() => {
                opts.index_dir = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--http" => {
                opts.http_mode = true;
                i += 1;
            }
            "--port" if i + 1 < args.len() => {
                opts.port = args[i + 1].parse().unwrap_or(7842);
                i += 2;
            }
            "--token" if i + 1 < args.len() => {
                opts.auth_token = Some(args[i + 1].clone());
                i += 2;
            }
            "--token-file" if i + 1 < args.len() => {
                if let Ok(raw) = std::fs::read_to_string(&args[i + 1]) {
                    let trimmed = raw.trim().to_string();
                    if !trimmed.is_empty() {
                        opts.auth_token = Some(trimmed);
                    }
                }
                i += 2;
            }
            "--remote" if i + 1 < args.len() => {
                opts.remote_url = Some(args[i + 1].clone());
                i += 2;
            }
            _ => i += 1,
        }
    }
    if opts.http_mode && opts.auth_token.as_deref().map(str::trim).unwrap_or("").is_empty() {
        let token_path = memorydeck_lib::config::state_dir().join("http_mcp_token");
        if let Ok(raw) = std::fs::read_to_string(&token_path) {
            let trimmed = raw.trim().to_string();
            if !trimmed.is_empty() {
                opts.auth_token = Some(trimmed);
            }
        }
    }
    opts
}

/// Built-in stdio-to-Streamable-HTTP bridge for stdio-only MCP clients (Claude Desktop, Pi, Zed).
/// Reads Bearer token securely from `~/.memorydeck/cloud_mcp.json` (0600) or `MEMORYDECK_CLOUD_TOKEN`.
fn run_remote_stdio_proxy(raw_url: &str, token_override: Option<&str>) {
    let creds = memorydeck_lib::cloud_sync::load_cloud_credentials();
    let endpoint = match memorydeck_lib::cloud_sync::normalize_cloud_mcp_url(raw_url) {
        Ok(u) => u,
        Err(e) => {
            eprintln!("Refusing invalid Cloud MCP URL: {e}");
            std::process::exit(1);
        }
    };
    let token = token_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| env::var("MEMORYDECK_CLOUD_TOKEN").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or(creds.token);

    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let mut session_id: Option<String> = None;

    for line in stdin.lock().lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req_val: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let has_id = req_val.get("id").is_some() && !req_val["id"].is_null();

        match memorydeck_lib::cloud_sync::post_cloud_mcp_raw(
            &endpoint,
            &token,
            trimmed,
            session_id.as_deref(),
            30,
        ) {
            Ok(res) => {
                if let Some(sid) = res.session_id {
                    session_id = Some(sid);
                }
                if !has_id {
                    continue;
                }
                let body_trim = res.body.trim();
                if res.status >= 200 && res.status < 300 && !body_trim.is_empty() {
                    if let Ok(v) = serde_json::from_str::<Value>(body_trim) {
                        let _ = writeln!(stdout, "{}", v);
                        let _ = stdout.flush();
                        continue;
                    }
                    // Extract JSON-RPC payload from SSE frame if needed
                    for l in body_trim.lines().rev() {
                        if let Some(rest) = l.trim().strip_prefix("data:") {
                            if let Ok(v) = serde_json::from_str::<Value>(rest.trim()) {
                                let _ = writeln!(stdout, "{}", v);
                                let _ = stdout.flush();
                                break;
                            }
                        }
                    }
                } else {
                    let err_resp = json!({
                        "jsonrpc": "2.0",
                        "id": req_val.get("id").cloned().unwrap_or(Value::Null),
                        "error": {
                            "code": -32000,
                            "message": format!("Remote Cloud MCP HTTP {}: {}", res.status, body_trim.chars().take(200).collect::<String>())
                        }
                    });
                    let _ = writeln!(stdout, "{}", err_resp);
                    let _ = stdout.flush();
                }
            }
            Err(e) => {
                if has_id {
                    let err_resp = json!({
                        "jsonrpc": "2.0",
                        "id": req_val.get("id").cloned().unwrap_or(Value::Null),
                        "error": {
                            "code": -32000,
                            "message": format!("Remote Cloud MCP connection failed: {e}")
                        }
                    });
                    let _ = writeln!(stdout, "{}", err_resp);
                    let _ = stdout.flush();
                }
            }
        }
    }
}

fn tool_definitions() -> Value {
    mcp_tool_definitions()
}

fn format_compact_hits(mode: &str, hits: &[memorydeck_lib::mcp::VaultSearchHit]) -> String {
    if hits.is_empty() {
        return format!("{mode} | 0 hits");
    }
    let mut out = format!("{mode} | {} hits\n", hits.len());
    for (idx, h) in hits.iter().enumerate() {
        let base_tag = match (h.match_mode.as_str(), h.semantic_sim) {
            ("hybrid", Some(s)) => format!("h:{:.2}", s),
            ("semantic", Some(s)) => format!("s:{:.2}", s),
            _ => "k".to_string(),
        };
        let tag = match h.confidence.as_str() {
            "confirmed" => format!("{base_tag}|✓"),
            "hypothesis" => format!("{base_tag}|?"),
            _ => base_tag,
        };
        let snip: String = h
            .snippet
            .replace('\n', " ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(125)
            .collect();
        out.push_str(&format!(
            "{}. {} [{}] {} — {}\n",
            idx + 1,
            h.rel_path,
            tag,
            h.title,
            snip
        ));
    }
    out.trim_end().to_string()
}

fn validate_mcp_readable_markdown_path(rel_path: &str) -> Result<(), String> {
    let clean = rel_path.trim().trim_start_matches("./");
    if clean.is_empty() || !clean.ends_with(".md") || clean.contains('\0') || clean.contains('\\') {
        return Err("Only Markdown (.md) notes inside shared memory can be read via MCP".to_string());
    }
    for seg in clean.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
            return Err(format!("Blocked hidden or invalid path segment in '{rel_path}'"));
        }
    }
    Ok(())
}

fn handle_jsonrpc(req: &Value, opts: &CliOpts, allow_write: bool) -> Option<Value> {
    let id_val = req.get("id")?.clone();
    let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let vault_path = &opts.vault;
    let index_dir = &opts.index_dir;
    let ollama_url = &opts.ollama_url;
    let embed_model = &opts.embed_model;

    let response = match method {
        "initialize" => {
            let req_ver = req
                .get("params")
                .and_then(|p| p.get("protocolVersion"))
                .and_then(|v| v.as_str())
                .unwrap_or("2024-11-05");
            let negotiated = match req_ver {
                "2025-06-18" | "2025-03-26" | "2024-11-05" => req_ver,
                _ if opts.http_mode => "2025-03-26",
                _ => "2024-11-05",
            };
            json!({
                "jsonrpc": "2.0",
                "id": id_val,
                "result": {
                    "protocolVersion": negotiated,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "memorydeck-mcp", "version": "1.0.0" },
                    "instructions": MCP_INSTRUCTIONS
                }
            })
        }
        "ping" => json!({ "jsonrpc": "2.0", "id": id_val, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": { "tools": tool_definitions() }
        }),
        "tools/call" => {
            let call_t0 = std::time::Instant::now();
            let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
            let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let mut tel_mode = String::new();
            let mut tel_target = String::new();
            let mut tel_hits = 0usize;
            let mut tel_read_path: Option<String> = None;
            let mut tel_hit_paths: Vec<String> = Vec::new();

            let text_result: Result<String, String> = match name {
                "memorydeck_find" => {
                    let mode = args
                        .get("mode")
                        .and_then(|v| v.as_str())
                        .unwrap_or("search");
                    match mode {
                        "list" => {
                            let st_f = args.get("status").and_then(|v| v.as_str());
                            let folder_f = args.get("folder").and_then(|v| v.as_str());
                            let mut combined = scan_memory_notes(vault_path).unwrap_or_default();
                            combined.extend(scan_sources(vault_path).unwrap_or_default());
                            combined.sort_by(|a, b| {
                                b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id))
                            });
                            let lines: Vec<String> = combined
                                .into_iter()
                                .filter(|n| st_f.map(|s| n.status == s).unwrap_or(true))
                                .filter(|n| {
                                    folder_f
                                        .map(|f| n.rel_path.starts_with(f))
                                        .unwrap_or(true)
                                })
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
                                Ok("0 notes".to_string())
                            } else {
                                Ok(lines.join("\n"))
                            }
                        }
                        "backlinks" => {
                            let rel = args
                                .get("q")
                                .or_else(|| args.get("rel_path"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let bl = find_backlinks(vault_path, rel);
                            let mut lines = vec![format!("path: {}", bl.rel_path)];
                            if !bl.incoming.is_empty() {
                                lines.push(format!("in: {}", bl.incoming.join(", ")));
                            }
                            if !bl.outgoing.is_empty() {
                                lines.push(format!("out: {}", bl.outgoing.join(", ")));
                            }
                            if let Some(sb) = bl.superseded_by {
                                lines.push(format!("superseded_by: {sb}"));
                            }
                            if !bl.supersedes.is_empty() {
                                lines.push(format!("supersedes: {}", bl.supersedes.join(", ")));
                            }
                            Ok(lines.join("\n"))
                        }
                        "status" => {
                            tel_mode = "status".to_string();
                            let stats = index_vault_hybrid_if_changed(
                                vault_path,
                                index_dir,
                                Some(ollama_url),
                                Some(embed_model),
                            );
                            let ol = detect_ollama_status(index_dir, ollama_url, embed_model);
                            let b = load_manifest(vault_path)
                                .ok()
                                .map(|m| compute_budget_metrics(vault_path, &m));
                            let (_, broken, orphans) = build_knowledge_graph_with_health(vault_path);
                            stats
                                .map(|s| {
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
                                    format!(
                                        "notes:{} vec:{}/{} model:{} broken:{} orphans:{} | {}",
                                        s.total_notes,
                                        s.total_vectors,
                                        ol.indexed_notes,
                                        ol.active_model.as_deref().unwrap_or("fts5-only"),
                                        broken.len(),
                                        orphans.len(),
                                        budget_str
                                    )
                                })
                                .map_err(|e| e.to_string())
                        }
                        _ => {
                            let q = args
                                .get("q")
                                .or_else(|| args.get("query"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            tel_target = q.to_string();
                            let k = args
                                .get("k")
                                .or_else(|| args.get("limit"))
                                .and_then(|v| v.as_u64())
                                .unwrap_or(5) as usize;
                            let folder = args.get("folder").and_then(|v| v.as_str());
                            let status = args.get("status").and_then(|v| v.as_str());
                            let _ = index_vault_hybrid_if_changed(
                                vault_path,
                                index_dir,
                                Some(ollama_url),
                                Some(embed_model),
                            );
                            search_vault_hybrid(
                                vault_path,
                                index_dir,
                                Some(ollama_url),
                                Some(embed_model),
                                q,
                                k,
                                folder,
                                status,
                            )
                            .map(|(m, hits)| {
                                tel_mode = if m.contains("Hybrid") {
                                    "hybrid".to_string()
                                } else {
                                    "fts5".to_string()
                                };
                                tel_hits = hits.len();
                                tel_hit_paths = hits.iter().map(|h| h.rel_path.clone()).collect();
                                format_compact_hits(&m, &hits)
                            })
                            .map_err(|e| e.to_string())
                        }
                    }
                }
                "memorydeck_read" => {
                    let rel = args
                        .get("path")
                        .or_else(|| args.get("rel_path"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    tel_mode = "read".to_string();
                    tel_target = rel.to_string();
                    let section = args.get("section").and_then(|v| v.as_str());
                    let lines = args.get("lines").and_then(|v| v.as_str());
                    let max_chars = args
                        .get("max_chars")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(2400) as usize;
                    let res = validate_mcp_readable_markdown_path(rel).and_then(|_| {
                        read_vault_section_or_lines(vault_path, rel, section, lines, max_chars)
                            .map_err(|e| e.to_string())
                    });
                    if res.is_ok() && !rel.trim().is_empty() {
                        tel_read_path = Some(rel.to_string());
                    }
                    res
                }
                "memorydeck_write" => {
                    if !allow_write {
                        Err("Insufficient scope: memory:write or mcp scope required".to_string())
                    } else {
                    let write_mode = args.get("mode").and_then(|v| v.as_str()).unwrap_or("create");
                    let body = args
                        .get("body")
                        .or_else(|| args.get("content"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let confidence = args.get("confidence").and_then(|v| v.as_str());
                    let evidence = args.get("evidence").and_then(|v| v.as_str());
                    if write_mode == "append" {
                        let rel_target = args
                            .get("path")
                            .or_else(|| args.get("rel_path"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        tel_mode = "append".to_string();
                        tel_target = rel_target.to_string();
                        append_to_vault_note_with_meta(
                            vault_path,
                            rel_target,
                            body,
                            confidence,
                            evidence,
                        )
                            .map(|rel| {
                                let _ = index_vault_hybrid_if_changed(
                                    vault_path,
                                    index_dir,
                                    Some(ollama_url),
                                    Some(embed_model),
                                );
                                format!("ok appended {rel}")
                            })
                            .map_err(|e| e.to_string())
                    } else {
                        let kind = args
                            .get("kind")
                            .or_else(|| args.get("type"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("fact");
                        let slug = args
                            .get("slug")
                            .or_else(|| args.get("topic"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("note");
                        let agent = args
                            .get("agent")
                            .or_else(|| args.get("agent_id"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("agent");
                        tel_mode = kind.to_string();
                        tel_target = slug.to_string();

                        if kind == "journal" {
                            let clean_slug: String = slug
                                .chars()
                                .map(|c| {
                                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                                        c
                                    } else {
                                        '_'
                                    }
                                })
                                .take(80)
                                .collect();
                            let clean_agent: String = agent
                                .chars()
                                .map(|c| {
                                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                                        c
                                    } else {
                                        '_'
                                    }
                                })
                                .take(40)
                                .collect();
                            let clean_agent = if clean_agent.is_empty() {
                                "agent".to_string()
                            } else {
                                clean_agent
                            };
                            let host = detect_hostname();
                            let date = Local::now().format("%Y_%m_%d").to_string();
                            let rel = format!("05_journals/{host}/{clean_agent}/{date}_{clean_slug}.md");
                            write_vault_file(vault_path, &rel, body)
                                .map(|_| format!("ok {rel}"))
                                .map_err(|e| e.to_string())
                        } else {
                            let title = args
                                .get("title")
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.is_empty())
                                .unwrap_or(slug);
                            let tags: Vec<String> = args
                                .get("tags")
                                .and_then(|v| v.as_array())
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                        .collect()
                                })
                                .unwrap_or_default();
                            let supersedes = args.get("supersedes").and_then(|v| v.as_str());
                            write_structured_memory_note_with_meta(
                                vault_path, kind, slug, title, body, agent, &tags, supersedes,
                                confidence, evidence,
                            )
                            .map(|rel| {
                                let _ = index_vault_hybrid_if_changed(
                                    vault_path,
                                    index_dir,
                                    Some(ollama_url),
                                    Some(embed_model),
                                );
                                match supersedes {
                                    Some(s) if !s.is_empty() => format!("ok {rel} (superseded {s})"),
                                    _ => format!("ok {rel}"),
                                }
                            })
                            .map_err(|e| e.to_string())
                        }
                    }
                    }
                }
                "memorydeck_claim" => {
                    let op = args
                        .get("op")
                        .and_then(|v| v.as_str())
                        .unwrap_or("list");
                    let tid = args
                        .get("id")
                        .or_else(|| args.get("task_id"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    tel_mode = op.to_string();
                    tel_target = tid.to_string();
                    if op != "list" && !allow_write {
                        Err("Insufficient scope: memory:write or mcp scope required".to_string())
                    } else {
                    match op {
                        "list" => scan_claims(vault_path)
                            .map(|claims| {
                                if claims.is_empty() {
                                    "0 claims".to_string()
                                } else {
                                    claims
                                        .into_iter()
                                        .map(|c| {
                                            format!(
                                                "{} [{}] {}@{} {}",
                                                c.task_id,
                                                c.status,
                                                c.claimed_by_agent,
                                                c.claimed_on_machine,
                                                c.branch
                                            )
                                        })
                                        .collect::<Vec<_>>()
                                        .join("\n")
                                }
                            })
                            .map_err(|e| e.to_string()),
                        "lock" => {
                            let agent = args
                                .get("agent")
                                .or_else(|| args.get("agent_id"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("agent");
                            let branch = args
                                .get("branch")
                                .and_then(|v| v.as_str())
                                .unwrap_or("main");
                            let note = args
                                .get("note")
                                .or_else(|| args.get("notes"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let existing = scan_claims(vault_path).unwrap_or_default();
                            if let Some(conflict) = existing
                                .iter()
                                .find(|c| c.task_id == tid && c.status == "in_progress")
                            {
                                Err(format!(
                                    "locked by {}@{}",
                                    conflict.claimed_by_agent, conflict.claimed_on_machine
                                ))
                            } else {
                                let host = detect_hostname();
                                create_claim(vault_path, tid, agent, &host, branch, note)
                                    .map(|c| format!("locked {}", c.rel_path))
                                    .map_err(|e| e.to_string())
                            }
                        }
                        "release" => release_claim(vault_path, tid, false)
                            .map(|_| format!("released {tid}"))
                            .map_err(|e| e.to_string()),
                        "rm" => release_claim(vault_path, tid, true)
                            .map(|_| format!("removed {tid}"))
                            .map_err(|e| e.to_string()),
                        other => Err(format!("unknown op '{other}'")),
                    }
                    }
                }
                other => Err(format!("unknown tool '{other}'")),
            };

            let elapsed_ms = call_t0.elapsed().as_millis() as u64;
            let chars_ret = match &text_result {
                Ok(t) => t.chars().count(),
                Err(e) => e.chars().count(),
            };
            record_mcp_event_with_paths(
                index_dir,
                name,
                if tel_mode.is_empty() { "call" } else { &tel_mode },
                &tel_target,
                tel_hits,
                elapsed_ms,
                chars_ret,
                tel_read_path.as_deref(),
                &tel_hit_paths,
            );

            match text_result {
                Ok(txt) => json!({
                    "jsonrpc": "2.0",
                    "id": id_val,
                    "result": { "content": [{ "type": "text", "text": txt }] }
                }),
                Err(err_msg) => json!({
                    "jsonrpc": "2.0",
                    "id": id_val,
                    "result": {
                        "isError": true,
                        "content": [{ "type": "text", "text": err_msg }]
                    }
                }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "error": { "code": -32601, "message": format!("Method not found: {method}") }
        }),
    };

    Some(response)
}

fn read_http_body<R: BufRead>(
    reader: &mut R,
    content_length: usize,
    is_chunked: bool,
    max_bytes: usize,
) -> Result<Vec<u8>, BodyError> {
    if is_chunked {
        let mut out = Vec::new();
        loop {
            let size_line = read_line_limited(reader, 256).map_err(|_| BodyError::Invalid)?;
            if size_line.is_empty() {
                return Err(BodyError::Invalid);
            }
            let hex_part = size_line.split(';').next().unwrap_or("").trim();
            let chunk_size = usize::from_str_radix(hex_part, 16).map_err(|_| BodyError::Invalid)?;
            if chunk_size == 0 {
                let mut trailers = 0usize;
                loop {
                    let trailer = read_line_limited(reader, 1024).unwrap_or_default();
                    if trailer.is_empty() || trailer == "\r\n" || trailer == "\n" {
                        break;
                    }
                    trailers += 1;
                    if trailers > 32 {
                        return Err(BodyError::Invalid);
                    }
                }
                break;
            }
            if out.len().saturating_add(chunk_size) > max_bytes {
                return Err(BodyError::TooLarge);
            }
            let mut chunk = vec![0u8; chunk_size];
            reader.read_exact(&mut chunk).map_err(|_| BodyError::Invalid)?;
            out.extend_from_slice(&chunk);
            let _ = read_line_limited(reader, 128);
        }
        Ok(out)
    } else {
        if content_length > max_bytes {
            return Err(BodyError::TooLarge);
        }
        let mut body_buf = vec![0u8; content_length];
        reader.read_exact(&mut body_buf).map_err(|_| BodyError::Invalid)?;
        Ok(body_buf)
    }
}

struct ActiveWorkerGuard(std::sync::Arc<AtomicUsize>);
impl Drop for ActiveWorkerGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Lightweight Streamable HTTP MCP transport (`POST /mcp`) with built-in OAuth 2.1 + PKCE + DCR
/// for Gemini Web/Mobile Custom Apps behind Cloudflare Tunnel or Tailscale Funnel.
fn run_streamable_http(mut opts: CliOpts) {
    // Fail closed: never serve --http without a Bearer passcode (auto-generate 0600 token file if absent)
    if opts.auth_token.as_deref().map(str::trim).unwrap_or("").is_empty() {
        let token_path = memorydeck_lib::config::state_dir().join("http_mcp_token");
        let generated = memorydeck_lib::oauth::random_hex(24);
        if let Some(parent) = token_path.parent() {
            let _ = memorydeck_lib::config::ensure_private_dir(parent);
        }
        let _ = memorydeck_lib::mobile_vault::atomic_write_text(&token_path, &format!("{generated}\n"));
        memorydeck_lib::config::set_private_file_mode(&token_path);
        opts.auth_token = Some(generated);
        eprintln!(
            "Generated private HTTP MCP passcode at {} (mode 0600).",
            token_path.display()
        );
    }
    let addr = format!("127.0.0.1:{}", opts.port);
    let listener = TcpListener::bind(&addr).expect("Failed to bind Streamable HTTP MCP port");
    let oauth_path = opts
        .index_dir
        .parent()
        .unwrap_or(&opts.index_dir)
        .join("oauth_tokens.json");
    let oauth_store = std::sync::Arc::new(OAuthStore::load(
        &oauth_path,
        opts.auth_token.clone().unwrap_or_default(),
    ));
    let rate_limiter = std::sync::Arc::new(AuthRateLimiter::new());
    let active_workers = std::sync::Arc::new(AtomicUsize::new(0));
    let shared_opts = std::sync::Arc::new(opts);
    let shared_oauth_path = std::sync::Arc::new(oauth_path);
    eprintln!(
        "MemoryDeck Streamable HTTP MCP + OAuth 2.1 + Mobile /app listening on http://{addr} (folder: {})",
        shared_opts.vault.display()
    );
    if shared_opts.auth_token.is_some() {
        eprintln!("OAuth 2.1 (PKCE + DCR) + Mobile Passcode Session protection enabled.");
    }

    for mut stream in listener.incoming().flatten() {
        let prev = active_workers.fetch_add(1, Ordering::AcqRel);
        if prev >= MAX_CONCURRENT_HTTP_WORKERS {
            active_workers.fetch_sub(1, Ordering::AcqRel);
            let _ = stream.write_all(
                b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 19\r\nConnection: close\r\n\r\n{\"error\":\"busy\"}   ",
            );
            let _ = stream.flush();
            continue;
        }
        let worker_guard = ActiveWorkerGuard(std::sync::Arc::clone(&active_workers));
        let opts_ref = std::sync::Arc::clone(&shared_opts);
        let oauth_ref = std::sync::Arc::clone(&oauth_store);
        let oauth_path_ref = std::sync::Arc::clone(&shared_oauth_path);
        let limiter_ref = std::sync::Arc::clone(&rate_limiter);
        std::thread::spawn(move || {
            let _guard = worker_guard;
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(15)));
            let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(30)));
            let peer_ip = stream
                .peer_addr()
                .map(|a| a.ip().to_string())
                .unwrap_or_else(|_| "unknown".to_string());
            let peer_is_loopback = peer_ip == "127.0.0.1" || peer_ip == "::1";
            let mut reader = BufReader::new(&stream);
            let req_line = match read_line_limited(&mut reader, MAX_HTTP_LINE_BYTES) {
                Ok(l) if !l.is_empty() => l,
                _ => return,
            };
            let parts: Vec<&str> = req_line.split_whitespace().collect();
            let method = parts.first().copied().unwrap_or("");
            let raw_target = parts.get(1).copied().unwrap_or("/");
            let (raw_path, query_str) = raw_target.split_once('?').unwrap_or((raw_target, ""));
            let trimmed_path = raw_path.trim_end_matches('/');
            let norm_path = if trimmed_path.is_empty() { "/" } else { trimmed_path };
            let log_path = redacted_log_path(norm_path);
            eprintln!("[HTTP-IN] {method} {log_path}");

            let mut content_length: usize = 0;
            let mut seen_content_length = false;
            let mut invalid_framing = false;
            let mut is_chunked = false;
            let mut expect_continue = false;
            let mut auth_header = String::new();
            let mut cookie_header = String::new();
            let mut origin_header = String::new();
            let mut sec_fetch_site = String::new();
            let mut cf_connecting_ip = String::new();
            let mut x_forwarded_for = String::new();
            let mut content_type_req = String::new();
            let mut host_header = String::new();
            let mut fwd_host = String::new();
            let mut fwd_proto = String::new();
            let mut header_bytes = 0usize;
            loop {
                let hline = match read_line_limited(&mut reader, MAX_HTTP_LINE_BYTES) {
                    Ok(l) => l,
                    Err(_) => {
                        let mut w = &stream;
                        let _ = w.write_all(b"HTTP/1.1 431 Request Header Fields Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        return;
                    }
                };
                header_bytes = header_bytes.saturating_add(hline.len());
                if header_bytes > MAX_HTTP_HEADER_BYTES {
                    let mut w = &stream;
                    let _ = w.write_all(b"HTTP/1.1 431 Request Header Fields Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    return;
                }
                if hline == "\r\n" || hline == "\n" || hline.is_empty() {
                    break;
                }
                if let Some((k, v)) = hline.split_once(':') {
                    let kl = k.trim().to_lowercase();
                    let val = v.trim();
                    match kl.as_str() {
                        "content-length" => match val.parse::<usize>() {
                            Ok(n) => {
                                if seen_content_length && content_length != n {
                                    invalid_framing = true;
                                }
                                content_length = n;
                                seen_content_length = true;
                            }
                            Err(_) => invalid_framing = true,
                        },
                        "transfer-encoding" => {
                            if val.to_lowercase().contains("chunked") {
                                is_chunked = true;
                            } else {
                                invalid_framing = true;
                            }
                        }
                        "expect" if val.to_lowercase().contains("100-continue") => {
                            expect_continue = true;
                        }
                        "authorization" => auth_header = val.to_string(),
                        "cookie" => cookie_header = val.to_string(),
                        "origin" => origin_header = val.to_string(),
                        "sec-fetch-site" => sec_fetch_site = val.to_lowercase(),
                        "cf-connecting-ip" => cf_connecting_ip = val.to_string(),
                        "x-forwarded-for" => x_forwarded_for = val.to_string(),
                        "content-type" => content_type_req = val.to_lowercase(),
                        "host" => host_header = val.to_string(),
                        "x-forwarded-host" => fwd_host = val.to_string(),
                        "x-forwarded-proto" => fwd_proto = val.to_string(),
                        _ => {}
                    }
                }
            }

            let has_proxy_headers = !cf_connecting_ip.is_empty()
                || !x_forwarded_for.is_empty()
                || !fwd_host.is_empty()
                || !fwd_proto.is_empty();

            // Local ONLY when socket peer is loopback, zero proxy headers are present, AND Host is exact loopback
            let is_local = peer_is_loopback
                && !has_proxy_headers
                && (host_header.is_empty() || is_exact_loopback_host(&host_header));

            let client_ip = if peer_is_loopback && !cf_connecting_ip.is_empty() {
                cf_connecting_ip
            } else if peer_is_loopback && !x_forwarded_for.is_empty() {
                x_forwarded_for
                    .split(',')
                    .next()
                    .unwrap_or("proxy")
                    .trim()
                    .to_string()
            } else {
                peer_ip
            };

            if invalid_framing || (seen_content_length && is_chunked) {
                let mut w = &stream;
                let _ = w.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                return;
            }

            if expect_continue {
                let mut w = &stream;
                let _ = w.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                let _ = w.flush();
            }

            // Prefer actual Host header (set by Cloudflare/Tailscale tunnel) over untrusted X-Forwarded-Host
            let candidate_host = if !host_header.is_empty() && is_valid_host_authority(&host_header) {
                host_header.clone()
            } else if !fwd_host.is_empty() && is_valid_host_authority(&fwd_host) {
                fwd_host.clone()
            } else {
                format!("127.0.0.1:{}", opts_ref.port)
            };
            let effective_host = candidate_host;
            let scheme = if is_local {
                "http".to_string()
            } else if fwd_proto == "http" || fwd_proto == "https" {
                fwd_proto.clone()
            } else {
                "https".to_string()
            };
            let origin = format!("{scheme}://{effective_host}");

            let write_resp = |status: &str, content_type: &str, extra_headers: &str, body: &str| {
                eprintln!("[HTTP] {method} {log_path} -> {status}");
                let mut w = &stream;
                let resp = format!(
                    "HTTP/1.1 {status}\r\n\
                     Content-Type: {content_type}\r\n\
                     Content-Length: {}\r\n\
                     X-Content-Type-Options: nosniff\r\n\
                     Referrer-Policy: no-referrer\r\n\
                     {extra_headers}\
                     Connection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = w.write_all(resp.as_bytes());
                let _ = w.flush();
            };

            let write_bytes_resp = |status: &str, content_type: &str, extra_headers: &str, body: &[u8]| {
                eprintln!("[HTTP] {method} {log_path} -> {status}");
                let mut w = &stream;
                let head = format!(
                    "HTTP/1.1 {status}\r\n\
                     Content-Type: {content_type}\r\n\
                     Content-Length: {}\r\n\
                     X-Content-Type-Options: nosniff\r\n\
                     Referrer-Policy: no-referrer\r\n\
                     {extra_headers}\
                     Connection: close\r\n\r\n",
                    body.len()
                );
                let _ = w.write_all(head.as_bytes());
                let _ = w.write_all(body);
                let _ = w.flush();
            };

            let write_mobile_resp = |status: &str, content_type: &str, extra_headers: &str, body: &str| {
                let mut cors = String::new();
                if is_allowed_mobile_cors_origin(&origin_header, is_local) {
                    cors.push_str(&format!(
                        "Access-Control-Allow-Origin: {origin_header}\r\n\
                         Vary: Origin\r\n\
                         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
                         Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
                    ));
                }
                let merged = format!("Cache-Control: no-store\r\n{cors}{extra_headers}");
                write_bytes_resp(status, content_type, &merged, body.as_bytes());
            };

            if method == "OPTIONS" && norm_path.starts_with("/api/mobile/") {
                write_mobile_resp("204 No Content", "text/plain", "", "");
                return;
            }

            if method == "OPTIONS" || (method == "GET" && norm_path == "/favicon.ico") {
                write_resp("204 No Content", "text/plain", "", "");
                return;
            }

            if method == "GET" && norm_path == "/robots.txt" {
                write_resp("200 OK", "text/plain; charset=utf-8", "", "User-agent: *\nAllow: /\n");
                return;
            }

            if method == "GET" && (norm_path == "/" || norm_path == "/health") {
                let health = json!({
                    "status": "ok",
                    "server": "memorydeck-mcp",
                    "version": "1.0.0",
                    "transport": "streamable-http",
                    "oauth": true
                })
                .to_string();
                write_resp("200 OK", "application/json", "", &health);
                return;
            }

            // --- OAuth 2.1 Discovery Metadata (RFC 9728 + RFC 8414 + OIDC) ---
            if method == "GET" && norm_path.starts_with("/.well-known/oauth-protected-resource") {
                let meta = OAuthStore::protected_resource_metadata(&origin).to_string();
                write_resp("200 OK", "application/json", "", &meta);
                return;
            }
            if method == "GET"
                && (norm_path.starts_with("/.well-known/oauth-authorization-server")
                    || norm_path.starts_with("/.well-known/openid-configuration"))
            {
                let meta = OAuthStore::auth_server_metadata(&origin).to_string();
                write_resp("200 OK", "application/json", "", &meta);
                return;
            }
            if method == "GET" && norm_path == "/.well-known/poppy.json" {
                let meta = OAuthStore::poppy_metadata(&origin, &effective_host).to_string();
                write_resp("200 OK", "application/json", "", &meta);
                return;
            }
            // Any other unknown /.well-known/* probe MUST return 404, never 401
            if norm_path.starts_with("/.well-known/") {
                write_resp("404 Not Found", "application/json", "", r#"{"error":"not_found"}"#);
                return;
            }

            // --- RFC 7591 Dynamic Client Registration ---
            if method == "POST" && (norm_path == "/oauth/register" || norm_path == "/register") {
                if let Some(wait_s) = limiter_ref.check(&client_ip) {
                    write_resp(
                        "429 Too Many Requests",
                        "application/json",
                        &format!("Retry-After: {wait_s}\r\n"),
                        r#"{"error":"rate_limited"}"#,
                    );
                    return;
                }
                let body_buf = match read_http_body(&mut reader, content_length, is_chunked, MAX_MOBILE_AUTH_BODY) {
                    Ok(b) => b,
                    Err(BodyError::TooLarge) => {
                        write_resp("413 Payload Too Large", "application/json", "", r#"{"error":"body_too_large"}"#);
                        return;
                    }
                    Err(BodyError::Invalid) => b"{}".to_vec(),
                };
                let req_val: Value = serde_json::from_slice(&body_buf).unwrap_or_else(|_| json!({}));
                let cname = req_val
                    .get("client_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                eprintln!("[OAUTH] DCR request client_name={cname} auth_method={:?}", req_val.get("token_endpoint_auth_method"));
                let reg = oauth_ref.register_client(&req_val).to_string();
                write_resp("201 Created", "application/json", "Cache-Control: no-store\r\n", &reg);
                return;
            }

            // --- Interactive OAuth 2.1 Authorize Endpoint ---
            if norm_path == "/oauth/authorize" || norm_path == "/authorize" {
                let frame_sec = "Cache-Control: no-store\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: frame-ancestors 'none'\r\n";
                if method == "GET" {
                    let params = parse_form_urlencoded(query_str);
                    let html = OAuthStore::render_authorize_html(&params, None);
                    write_resp("200 OK", "text/html; charset=utf-8", frame_sec, &html);
                    return;
                }
                if method == "POST" {
                    if sec_fetch_site == "cross-site"
                        || (!origin_header.is_empty() && !origin_header.eq_ignore_ascii_case(&origin))
                    {
                        write_resp(
                            "403 Forbidden",
                            "text/plain",
                            frame_sec,
                            "Cross-site OAuth authorization submission rejected",
                        );
                        return;
                    }
                    let body_buf = match read_http_body(&mut reader, content_length, is_chunked, MAX_MOBILE_AUTH_BODY) {
                        Ok(b) => b,
                        Err(BodyError::TooLarge) => {
                            write_resp("413 Payload Too Large", "text/plain", "", "Body too large");
                            return;
                        }
                        Err(BodyError::Invalid) => {
                            write_resp("400 Bad Request", "text/plain", "", "Invalid form body");
                            return;
                        }
                    };
                    let form_str = String::from_utf8_lossy(&body_buf);
                    let params = parse_form_urlencoded(&form_str);
                    let passcode = params.get("passcode").map(|s| s.as_str()).unwrap_or("");
                    let client_id = params.get("client_id").cloned().unwrap_or_default();
                    let redirect_uri = params.get("redirect_uri").cloned().unwrap_or_default();
                    let state = params.get("state").cloned().unwrap_or_default();
                    let code_challenge = params
                        .get("code_challenge")
                        .filter(|s| !s.is_empty())
                        .cloned();
                    let code_challenge_method = params
                        .get("code_challenge_method")
                        .filter(|s| !s.is_empty())
                        .cloned();
                    let scope = params.get("scope").cloned().unwrap_or_default();

                    if let Some(wait_s) = limiter_ref.check(&client_ip) {
                        let html = OAuthStore::render_authorize_html(
                            &params,
                            Some("Too many failed passcode attempts. Please wait a moment."),
                        );
                        let extra = format!("Cache-Control: no-store\r\nRetry-After: {wait_s}\r\n");
                        write_resp("429 Too Many Requests", "text/html; charset=utf-8", &extra, &html);
                        return;
                    }

                    match oauth_ref.create_auth_code(
                        passcode,
                        client_id,
                        redirect_uri.clone(),
                        code_challenge,
                        code_challenge_method,
                        scope,
                    ) {
                        Ok(code) => {
                            limiter_ref.record_success(&client_ip);
                            if let Ok(mut target_url) = url::Url::parse(&redirect_uri) {
                                {
                                    let mut qp = target_url.query_pairs_mut();
                                    qp.append_pair("code", &code);
                                    if !state.is_empty() {
                                        qp.append_pair("state", &state);
                                    }
                                }
                                let extra = format!("Location: {}\r\nCache-Control: no-store\r\n", target_url.as_str());
                                write_resp("302 Found", "text/plain", &extra, "Redirecting...");
                            } else {
                                write_resp("400 Bad Request", "text/plain", frame_sec, "Invalid redirect_uri");
                            }
                        }
                        Err(err_msg) => {
                            let _ = limiter_ref.record_failure(&client_ip);
                            eprintln!("[OAUTH] /oauth/authorize rejected: {err_msg}");
                            let html = OAuthStore::render_authorize_html(&params, Some(err_msg));
                            write_resp("401 Unauthorized", "text/html; charset=utf-8", "Cache-Control: no-store\r\n", &html);
                        }
                    }
                    return;
                }
            }

            // --- OAuth 2.1 Token Endpoint ---
            if method == "POST" && (norm_path == "/oauth/token" || norm_path == "/token") {
                let body_buf = match read_http_body(&mut reader, content_length, is_chunked, MAX_MOBILE_AUTH_BODY) {
                    Ok(b) => b,
                    Err(BodyError::TooLarge) => {
                        write_resp(
                            "413 Payload Too Large",
                            "application/json",
                            "",
                            r#"{"error":"invalid_request","error_description":"body too large"}"#,
                        );
                        return;
                    }
                    Err(BodyError::Invalid) => {
                        write_resp(
                            "400 Bad Request",
                            "application/json",
                            "",
                            r#"{"error":"invalid_request","error_description":"incomplete body"}"#,
                        );
                        return;
                    }
                };
                let body_str = String::from_utf8_lossy(&body_buf);
                let params = if content_type_req.contains("application/json")
                    || body_str.trim_start().starts_with('{')
                {
                    let mut m = std::collections::HashMap::new();
                    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&body_str) {
                        for (k, v) in obj {
                            if let Some(s) = v.as_str() {
                                m.insert(k, s.to_string());
                            }
                        }
                    }
                    m
                } else {
                    parse_form_urlencoded(&body_str)
                };

                let basic_auth = auth_header
                    .strip_prefix("Basic ")
                    .or_else(|| auth_header.strip_prefix("basic "))
                    .and_then(base64_decode)
                    .and_then(|decoded| {
                        decoded.split_once(':').map(|(u, p)| {
                            let du = urlencoding::decode(u).map(|c| c.into_owned()).unwrap_or_else(|_| u.to_string());
                            let dp = urlencoding::decode(p).map(|c| c.into_owned()).unwrap_or_else(|_| p.to_string());
                            (du, dp)
                        })
                    });

                match oauth_ref.exchange_token(&params, basic_auth) {
                    Ok(tok_json) => {
                        write_resp(
                            "200 OK",
                            "application/json",
                            "Cache-Control: no-store\r\nPragma: no-cache\r\n",
                            &tok_json.to_string(),
                        );
                    }
                    Err((err, desc)) => {
                        eprintln!("[OAUTH] /oauth/token error: {err} ({desc})");
                        let body = json!({ "error": err, "error_description": desc }).to_string();
                        write_resp(
                            "400 Bad Request",
                            "application/json",
                            "Cache-Control: no-store\r\n",
                            &body,
                        );
                    }
                }
                return;
            }

            // =========================================================================
            // MOBILE PWA SHELL (`/app`, `/app/manifest.webmanifest`, `/app/icon.png`)
            // =========================================================================
            if method == "GET" && norm_path == "/app" {
                write_bytes_resp(
                    "200 OK",
                    "text/html; charset=utf-8",
                    "Cache-Control: no-store, no-cache, must-revalidate\r\nPragma: no-cache\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: frame-ancestors 'none'\r\n",
                    MOBILE_PWA_HTML.as_bytes(),
                );
                return;
            }
            if method == "GET" && norm_path == "/app/manifest.webmanifest" {
                let manifest_json = json!({
                    "name": "MemoryDeck",
                    "short_name": "MemoryDeck",
                    "description": "One local memory bank and knowledge base for all AI agents.",
                    "start_url": "/app",
                    "scope": "/app",
                    "display": "standalone",
                    "background_color": "#eef2f5",
                    "theme_color": "#eef2f5",
                    "icons": [
                        {
                            "src": "/app/icon.png",
                            "sizes": "256x256",
                            "type": "image/png",
                            "purpose": "any maskable"
                        }
                    ]
                })
                .to_string();
                write_bytes_resp(
                    "200 OK",
                    "application/manifest+json; charset=utf-8",
                    "Cache-Control: public, max-age=3600\r\n",
                    manifest_json.as_bytes(),
                );
                return;
            }
            if method == "GET" && norm_path == "/app/icon.png" {
                write_bytes_resp(
                    "200 OK",
                    "image/png",
                    "Cache-Control: public, max-age=86400\r\n",
                    MOBILE_ICON_PNG,
                );
                return;
            }

            // =========================================================================
            // MOBILE SYNC & WEB APP API (`/api/mobile/*`)
            // Scoped CORS (no wildcard), HttpOnly cookie + Bearer token, rate limiting.
            // =========================================================================
            if norm_path.starts_with("/api/mobile/") {
                let bearer_tok = auth_header
                    .strip_prefix("Bearer ")
                    .or_else(|| auth_header.strip_prefix("bearer "))
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty());
                let cookie_tok = extract_cookie(&cookie_header, "md_mob_sess");
                let presented_tok = bearer_tok.or(cookie_tok);
                let _using_cookie_auth = bearer_tok.is_none() && cookie_tok.is_some();

                // CSRF protection on all state-mutating POST endpoints under /api/mobile/*
                if method == "POST" && norm_path != "/api/mobile/auth" {
                    if !content_type_req.contains("application/json")
                        || sec_fetch_site == "cross-site"
                        || sec_fetch_site == "same-site"
                    {
                        write_mobile_resp(
                            "403 Forbidden",
                            "application/json",
                            "",
                            r#"{"error":"csrf_rejected"}"#,
                        );
                        return;
                    }
                }

                // 1. POST /api/mobile/auth (passcode login OR active session probe)
                if method == "POST" && norm_path == "/api/mobile/auth" {
                    let body_buf = match read_http_body(&mut reader, content_length, is_chunked, MAX_MOBILE_AUTH_BODY) {
                        Ok(b) => b,
                        Err(BodyError::TooLarge) => {
                            write_mobile_resp(
                                "413 Payload Too Large",
                                "application/json",
                                "",
                                r#"{"error":"body_too_large"}"#,
                            );
                            return;
                        }
                        Err(BodyError::Invalid) => {
                            write_mobile_resp(
                                "400 Bad Request",
                                "application/json",
                                "",
                                r#"{"error":"invalid_request_body"}"#,
                            );
                            return;
                        }
                    };
                    let body_val: Value =
                        serde_json::from_slice(&body_buf).unwrap_or_else(|_| json!({}));
                    let passcode_opt = body_val
                        .get("passcode")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty());

                    // Session probe (`{}` with no passcode): ONLY accepts issued md_at_* tokens (never raw master passcode!)
                    if passcode_opt.is_none() {
                        let ok = if !oauth_ref.has_passcode() && is_local {
                            true
                        } else {
                            presented_tok
                                .map(|t| oauth_ref.is_valid_issued_token(t))
                                .unwrap_or(false)
                        };
                        if ok {
                            let res = json!({
                                "authenticated": true,
                                "hostname": detect_hostname(),
                            })
                            .to_string();
                            write_mobile_resp("200 OK", "application/json", "", &res);
                        } else {
                            write_mobile_resp(
                                "401 Unauthorized",
                                "application/json",
                                "",
                                r#"{"authenticated":false}"#,
                            );
                        }
                        return;
                    }

                    // Fail closed over remote tunnel when no passcode is configured
                    if !is_local && !oauth_ref.has_passcode() {
                        write_mobile_resp(
                            "403 Forbidden",
                            "application/json",
                            "",
                            r#"{"error":"passcode_not_configured"}"#,
                        );
                        return;
                    }

                    if let Some(wait_s) = limiter_ref.check(&client_ip) {
                        let body = json!({
                            "error": "rate_limited",
                            "retry_after_secs": wait_s
                        })
                        .to_string();
                        write_mobile_resp(
                            "429 Too Many Requests",
                            "application/json",
                            &format!("Retry-After: {wait_s}\r\n"),
                            &body,
                        );
                        return;
                    }

                    let candidate = passcode_opt.unwrap_or("");
                    if !oauth_ref.validate_passcode(candidate) {
                        if let Some(wait_s) = limiter_ref.record_failure(&client_ip) {
                            let body = json!({
                                "error": "rate_limited",
                                "retry_after_secs": wait_s
                            })
                            .to_string();
                            write_mobile_resp(
                                "429 Too Many Requests",
                                "application/json",
                                &format!("Retry-After: {wait_s}\r\n"),
                                &body,
                            );
                        } else {
                            write_mobile_resp(
                                "401 Unauthorized",
                                "application/json",
                                "",
                                r#"{"authenticated":false,"error":"Invalid passcode"}"#,
                            );
                        }
                        return;
                    }

                    limiter_ref.record_success(&client_ip);
                    let dev_name = body_val
                        .get("device_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("iPhone");
                    let issued = oauth_ref.issue_mobile_session(dev_name);
                    let secure_attr = if is_local { "" } else { "; Secure" };
                    let set_cookie = format!(
                        "Set-Cookie: md_mob_sess={}; HttpOnly{}; SameSite=Strict; Path=/api/mobile; Max-Age=2592000\r\n",
                        issued.access_token, secure_attr
                    );
                    let res = json!({
                        "authenticated": true,
                        "token": issued.access_token,
                        "expires_at": issued.expires_at,
                        "hostname": detect_hostname(),
                    })
                    .to_string();
                    write_mobile_resp("200 OK", "application/json", &set_cookie, &res);
                    return;
                }

                // 2. POST /api/mobile/logout
                if method == "POST" && norm_path == "/api/mobile/logout" {
                    if let Some(tok) = presented_tok {
                        oauth_ref.revoke_token(tok);
                    }
                    let secure_attr = if is_local { "" } else { "; Secure" };
                    let clear_cookie = format!(
                        "Set-Cookie: md_mob_sess=; HttpOnly{}; SameSite=Strict; Path=/api/mobile; Max-Age=0\r\n",
                        secure_attr
                    );
                    write_mobile_resp("200 OK", "application/json", &clear_cookie, r#"{"ok":true}"#);
                    return;
                }

                // Auth gate for all remaining /api/mobile/* endpoints: ONLY issued md_at_* tokens!
                let authed = if !oauth_ref.has_passcode() && is_local {
                    true
                } else {
                    presented_tok
                        .map(|t| oauth_ref.is_valid_issued_token(t))
                        .unwrap_or(false)
                };
                if !authed {
                    if presented_tok.is_some() {
                        let _ = limiter_ref.record_failure(&client_ip);
                    }
                    write_mobile_resp(
                        "401 Unauthorized",
                        "application/json",
                        "",
                        r#"{"error":"unauthorized"}"#,
                    );
                    return;
                }

                // 3. GET /api/mobile/snapshot (incremental index sync when ?refresh=1)
                if method == "GET" && norm_path == "/api/mobile/snapshot" {
                    let params = parse_form_urlencoded(query_str);
                    if params.get("refresh").map(|v| v == "1" || v == "true").unwrap_or(false) {
                        let _ = index_vault_hybrid_if_changed(
                            &opts_ref.vault,
                            &opts_ref.index_dir,
                            Some(&opts_ref.ollama_url),
                            Some(&opts_ref.embed_model),
                        );
                    }
                    let empty_dirty = HashSet::new();
                    let snap = build_mobile_snapshot(
                        &opts_ref.vault,
                        &opts_ref.index_dir,
                        Some(&opts_ref.ollama_url),
                        Some(&opts_ref.embed_model),
                        Some(oauth_path_ref.as_path()),
                        &empty_dirty,
                    );
                    let body = serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string());
                    write_mobile_resp("200 OK", "application/json", "", &body);
                    return;
                }

                // 4. GET /api/mobile/search?q=...&k=15&folder=...&status=...
                if method == "GET" && norm_path == "/api/mobile/search" {
                    let params = parse_form_urlencoded(query_str);
                    let q = params.get("q").map(|s| s.as_str()).unwrap_or("").trim();
                    let k = params
                        .get("k")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(15);
                    let folder = params.get("folder").map(|s| s.as_str()).filter(|s| !s.is_empty());
                    let status = params.get("status").map(|s| s.as_str()).filter(|s| !s.is_empty());
                    if q.is_empty() {
                        write_mobile_resp(
                            "400 Bad Request",
                            "application/json",
                            "",
                            r#"{"error":"missing query parameter q"}"#,
                        );
                        return;
                    }
                    match search_mobile_vault(
                        &opts_ref.vault,
                        &opts_ref.index_dir,
                        Some(&opts_ref.ollama_url),
                        Some(&opts_ref.embed_model),
                        q,
                        k,
                        folder,
                        status,
                    ) {
                        Ok(res) => {
                            let body = serde_json::to_string(&res).unwrap_or_else(|_| "{}".to_string());
                            write_mobile_resp("200 OK", "application/json", "", &body);
                        }
                        Err(e) => {
                            let body = json!({ "error": e.to_string() }).to_string();
                            write_mobile_resp("500 Internal Server Error", "application/json", "", &body);
                        }
                    }
                    return;
                }

                // 5. GET /api/mobile/note?path=...
                if method == "GET" && norm_path == "/api/mobile/note" {
                    let params = parse_form_urlencoded(query_str);
                    let rel = params.get("path").map(|s| s.as_str()).unwrap_or("");
                    match read_mobile_note(&opts_ref.vault, rel) {
                        Ok(payload) => {
                            let body = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
                            write_mobile_resp("200 OK", "application/json", "", &body);
                        }
                        Err(e) => {
                            let msg = e.to_string();
                            let code = if msg.contains("not found") || msg.contains("Note not found") {
                                "404 Not Found"
                            } else {
                                "400 Bad Request"
                            };
                            let body = json!({ "error": msg }).to_string();
                            write_mobile_resp(code, "application/json", "", &body);
                        }
                    }
                    return;
                }

                // 6. POST /api/mobile/note (create or conflict-safe put, strictly capped at 512 KB including chunked)
                if method == "POST" && norm_path == "/api/mobile/note" {
                    let body_buf = match read_http_body(&mut reader, content_length, is_chunked, MAX_MOBILE_NOTE_BODY) {
                        Ok(b) => b,
                        Err(BodyError::TooLarge) => {
                            write_mobile_resp(
                                "413 Payload Too Large",
                                "application/json",
                                "",
                                r#"{"error":"note exceeds 512 KB mobile limit"}"#,
                            );
                            return;
                        }
                        Err(BodyError::Invalid) => {
                            write_mobile_resp(
                                "400 Bad Request",
                                "application/json",
                                "",
                                r#"{"error":"invalid request body"}"#,
                            );
                            return;
                        }
                    };
                    let req: MobileSaveRequest = match serde_json::from_slice(&body_buf) {
                        Ok(r) => r,
                        Err(e) => {
                            let body = json!({ "error": format!("Invalid JSON: {e}") }).to_string();
                            write_mobile_resp("400 Bad Request", "application/json", "", &body);
                            return;
                        }
                    };
                    match save_mobile_note(
                        &opts_ref.vault,
                        &opts_ref.index_dir,
                        Some(&opts_ref.ollama_url),
                        Some(&opts_ref.embed_model),
                        &req,
                        "mobile",
                    ) {
                        Ok(outcome) => {
                            let status = if !outcome.ok && outcome.conflict {
                                "409 Conflict"
                            } else {
                                "200 OK"
                            };
                            let body = serde_json::to_string(&outcome).unwrap_or_else(|_| "{}".to_string());
                            write_mobile_resp(status, "application/json", "", &body);
                        }
                        Err(e) => {
                            let body = json!({ "error": e.to_string() }).to_string();
                            write_mobile_resp("400 Bad Request", "application/json", "", &body);
                        }
                    }
                    return;
                }

                // 7. POST /api/mobile/delete (backup-first delete for 02_memory/ and 06_sources/)
                if method == "POST" && norm_path == "/api/mobile/delete" {
                    let body_buf = match read_http_body(&mut reader, content_length, is_chunked, MAX_MOBILE_AUTH_BODY) {
                        Ok(b) => b,
                        Err(BodyError::TooLarge) => {
                            write_mobile_resp(
                                "413 Payload Too Large",
                                "application/json",
                                "",
                                r#"{"error":"body_too_large"}"#,
                            );
                            return;
                        }
                        Err(BodyError::Invalid) => {
                            write_mobile_resp(
                                "400 Bad Request",
                                "application/json",
                                "",
                                r#"{"error":"invalid request body"}"#,
                            );
                            return;
                        }
                    };
                    let val: Value = match serde_json::from_slice(&body_buf) {
                        Ok(v) => v,
                        Err(e) => {
                            let body = json!({ "error": format!("Invalid JSON: {e}") }).to_string();
                            write_mobile_resp("400 Bad Request", "application/json", "", &body);
                            return;
                        }
                    };
                    let rel = val
                        .get("rel_path")
                        .or_else(|| val.get("path"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim();
                    if rel.is_empty() {
                        write_mobile_resp(
                            "400 Bad Request",
                            "application/json",
                            "",
                            r#"{"error":"Missing rel_path"}"#,
                        );
                        return;
                    }
                    match delete_mobile_note(
                        &opts_ref.vault,
                        &opts_ref.index_dir,
                        Some(&opts_ref.ollama_url),
                        Some(&opts_ref.embed_model),
                        rel,
                    ) {
                        Ok(outcome) => {
                            let body = serde_json::to_string(&outcome).unwrap_or_else(|_| "{}".to_string());
                            write_mobile_resp("200 OK", "application/json", "", &body);
                        }
                        Err(e) => {
                            let msg = e.to_string();
                            let code = if msg.contains("Note not found") {
                                "404 Not Found"
                            } else {
                                "400 Bad Request"
                            };
                            let body = json!({ "error": msg }).to_string();
                            write_mobile_resp(code, "application/json", "", &body);
                        }
                    }
                    return;
                }

                // 8. GET /api/mobile/bundle?since=<unix_ts> (incremental offline pull for Native iOS)
                if method == "GET" && norm_path == "/api/mobile/bundle" {
                    let params = parse_form_urlencoded(query_str);
                    let since = params
                        .get("since")
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                    let bundle = build_mobile_bundle(&opts_ref.vault, since);
                    let body = serde_json::to_string(&bundle).unwrap_or_else(|_| "{}".to_string());
                    write_mobile_resp("200 OK", "application/json", "", &body);
                    return;
                }

                write_mobile_resp(
                    "404 Not Found",
                    "application/json",
                    "",
                    r#"{"error":"unknown mobile endpoint"}"#,
                );
                return;
            }

            // Only /mcp (and /mcp/<passcode>) requires auth; return 404 for random unknown routes instead of 401
            let is_mcp_route = norm_path == "/mcp" || norm_path == "/" || norm_path.starts_with("/mcp/");
            if !is_mcp_route {
                write_resp("404 Not Found", "application/json", "", r#"{"error":"not_found"}"#);
                return;
            }

            // Auth check for MCP endpoints: check already-valid OAuth token BEFORE rate limiter so external scanners cannot DoS valid sessions
            let bearer_tok = auth_header
                .strip_prefix("Bearer ")
                .or_else(|| auth_header.strip_prefix("bearer "))
                .map(|t| t.trim())
                .filter(|t| !t.is_empty());
            let valid_issued_oauth = bearer_tok
                .map(|tok| oauth_ref.is_valid_issued_token(tok))
                .unwrap_or(false);

            if !valid_issued_oauth {
                if let Some(wait_s) = limiter_ref.check(&client_ip) {
                    write_resp(
                        "429 Too Many Requests",
                        "application/json",
                        &format!("Retry-After: {wait_s}\r\n"),
                        r#"{"error":"rate_limited"}"#,
                    );
                    return;
                }
            }

            let (authorized, valid_mcp_path, attempted_secret, allow_write) = match opts_ref.auth_token {
                Some(ref expected) => {
                    let bearer_ok = bearer_tok
                        .map(|tok| oauth_ref.is_valid_bearer(tok))
                        .unwrap_or(false);
                    let path_secret_candidate = norm_path.strip_prefix("/mcp/");
                    let path_secret_ok = path_secret_candidate
                        .map(|cand| ct_eq_secret(cand, expected))
                        .unwrap_or(false);
                    let base_mcp_path = norm_path == "/mcp" || norm_path == "/";
                    let can_write = path_secret_ok
                        || bearer_tok
                            .map(|tok| oauth_ref.token_has_write_scope(tok))
                            .unwrap_or(false);
                    (
                        bearer_ok || path_secret_ok,
                        base_mcp_path || path_secret_ok,
                        bearer_tok.is_some() || path_secret_candidate.is_some(),
                        can_write,
                    )
                }
                None => (false, false, false, false),
            };

            if !authorized {
                if attempted_secret {
                    let _ = limiter_ref.record_failure(&client_ip);
                }
                let www_auth = format!(
                    "WWW-Authenticate: Bearer realm=\"MemoryDeck\", resource_metadata=\"{origin}/.well-known/oauth-protected-resource\"\r\n"
                );
                write_resp(
                    "401 Unauthorized",
                    "application/json",
                    &www_auth,
                    r#"{"error":"unauthorized"}"#,
                );
                return;
            }
            if attempted_secret {
                limiter_ref.record_success(&client_ip);
            }

            if !valid_mcp_path {
                write_resp(
                    "404 Not Found",
                    "application/json",
                    "",
                    r#"{"error":"POST JSON-RPC 2.0 to /mcp"}"#,
                );
                return;
            }

            // Per MCP Streamable HTTP 2025-03-26 spec: stateless POST server returns 405 on GET /mcp
            if method == "GET" {
                write_resp(
                    "405 Method Not Allowed",
                    "application/json",
                    "Allow: POST, DELETE, OPTIONS\r\n",
                    r#"{"error":"SSE stream not offered; use POST JSON-RPC 2.0"}"#,
                );
                return;
            }

            if method == "DELETE" {
                write_resp("204 No Content", "text/plain", "", "");
                return;
            }

            if method != "POST" {
                write_resp(
                    "405 Method Not Allowed",
                    "application/json",
                    "Allow: POST, DELETE, OPTIONS\r\n",
                    r#"{"error":"method not allowed"}"#,
                );
                return;
            }

            let body_buf = match read_http_body(&mut reader, content_length, is_chunked, MAX_MCP_BODY) {
                Ok(b) => b,
                Err(BodyError::TooLarge) => {
                    write_resp(
                        "413 Payload Too Large",
                        "application/json",
                        "",
                        r#"{"error":"body too large"}"#,
                    );
                    return;
                }
                Err(BodyError::Invalid) => {
                    write_resp(
                        "400 Bad Request",
                        "application/json",
                        "",
                        r#"{"error":"incomplete or invalid body"}"#,
                    );
                    return;
                }
            };

            match serde_json::from_slice::<Value>(&body_buf) {
                Ok(Value::Array(batch)) => {
                    if batch.len() > 16 {
                        write_resp(
                            "400 Bad Request",
                            "application/json",
                            "",
                            r#"{"error":"batch_too_large","max":16}"#,
                        );
                        return;
                    }
                    let mut replies = Vec::new();
                    for item in &batch {
                        if let Some(r) = handle_jsonrpc(item, &opts_ref, allow_write) {
                            replies.push(r);
                        }
                    }
                    if replies.is_empty() {
                        write_resp("202 Accepted", "application/json", "", "");
                    } else {
                        write_resp(
                            "200 OK",
                            "application/json",
                            "",
                            &Value::Array(replies).to_string(),
                        );
                    }
                }
                Ok(req_val) => {
                    if let Some(resp_val) = handle_jsonrpc(&req_val, &opts_ref, allow_write) {
                        write_resp("200 OK", "application/json", "", &resp_val.to_string());
                    } else {
                        write_resp("202 Accepted", "application/json", "", "");
                    }
                }
                Err(_) => {
                    write_resp(
                        "400 Bad Request",
                        "application/json",
                        "",
                        r#"{"error":"invalid JSON"}"#,
                    );
                }
            }
        });
    }
}

fn main() {
    let opts = parse_args();
    if let Some(ref remote_url) = opts.remote_url {
        run_remote_stdio_proxy(remote_url, opts.auth_token.as_deref());
        return;
    }

    let _ = index_vault_hybrid_if_changed(
        &opts.vault,
        &opts.index_dir,
        Some(&opts.ollama_url),
        Some(&opts.embed_model),
    );

    if opts.http_mode {
        run_streamable_http(opts);
        return;
    }

    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(response) = handle_jsonrpc(&req, &opts, true) {
            let _ = writeln!(stdout, "{}", response);
            let _ = stdout.flush();
        }
    }
}
