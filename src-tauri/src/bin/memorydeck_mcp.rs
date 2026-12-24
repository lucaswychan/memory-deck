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
        detect_ollama_status, find_backlinks, index_vault_hybrid_if_changed, search_vault_hybrid,
        write_structured_memory_note,
    },
    oauth::{base64_decode, parse_form_urlencoded, OAuthStore},
    vault::{
        compute_budget_metrics, create_claim, read_vault_section_or_lines, release_claim,
        scan_claims, scan_memory_notes, scan_sources, write_vault_file,
    },
};
use serde_json::{json, Value};
use std::env;
use std::io::{self, BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;

struct CliOpts {
    vault: PathBuf,
    index_dir: PathBuf,
    ollama_url: String,
    embed_model: String,
    http_mode: bool,
    port: u16,
    auth_token: Option<String>,
}

fn parse_args() -> CliOpts {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut opts = CliOpts {
        vault: env::var("MEMORYDECK_VAULT_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|_| home_dir().join("agent_vault")),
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
    };

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--vault" if i + 1 < args.len() => {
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
            _ => i += 1,
        }
    }
    opts
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "memorydeck_find",
            "description": "Search or inspect MemoryDeck (~/agent_vault). mode: search(default)|list|backlinks|status.",
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            },
            "inputSchema": {
                "type": "object",
                "properties": {
                    "q": { "type": "string", "description": "Query or note path (for backlinks)" },
                    "mode": { "type": "string", "enum": ["search", "list", "backlinks", "status"] },
                    "k": { "type": "integer", "description": "Max hits (default 5)" },
                    "folder": { "type": "string" },
                    "status": { "type": "string", "enum": ["active", "superseded"] }
                }
            }
        },
        {
            "name": "memorydeck_read",
            "description": "Read a MemoryDeck note cleanly by path with optional heading section or line range (default cap 2400 chars).",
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
                    "section": { "type": "string", "description": "Heading substring to extract" },
                    "lines": { "type": "string", "description": "Line range e.g. 1-45" },
                    "max_chars": { "type": "integer" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "memorydeck_write",
            "description": "Save a MemoryDeck note (decision|fact|lesson -> 02_memory/), reference source (source -> 06_sources/), or scoped journal.",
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
                    "slug": { "type": "string" },
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "agent": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "supersedes": { "type": "string" }
                },
                "required": ["kind", "slug", "body"]
            }
        },
        {
            "name": "memorydeck_claim",
            "description": "Manage atomic MemoryDeck task locks in 04_progress/claims/. op: list|lock|release|rm.",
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

fn format_compact_hits(mode: &str, hits: &[memorydeck_lib::mcp::VaultSearchHit]) -> String {
    if hits.is_empty() {
        return format!("{mode} | 0 hits");
    }
    let mut out = format!("{mode} | {} hits\n", hits.len());
    for (idx, h) in hits.iter().enumerate() {
        let tag = match (h.match_mode.as_str(), h.semantic_sim) {
            ("hybrid", Some(s)) => format!("h:{:.2}", s),
            ("semantic", Some(s)) => format!("s:{:.2}", s),
            _ => "k".to_string(),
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

fn handle_jsonrpc(req: &Value, opts: &CliOpts) -> Option<Value> {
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
                    "instructions": "MemoryDeck (~/agent_vault): call memorydeck_find before raw reads; memorydeck_read(section|lines) for excerpts; memorydeck_write/memorydeck_claim to persist."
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
            let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
            let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

            let text_result: Result<String, String> = match name {
                "memorydeck_find"
                | "vault_find"
                | "vault_search"
                | "vault_list_notes"
                | "vault_backlinks"
                | "vault_status" => {
                    let mode = args
                        .get("mode")
                        .and_then(|v| v.as_str())
                        .unwrap_or(match name {
                            "vault_list_notes" => "list",
                            "vault_backlinks" => "backlinks",
                            "vault_status" => "status",
                            _ => "search",
                        });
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
                                    format!(
                                        "{} [{}|{}] {}{}",
                                        n.rel_path, n.note_type, n.status, n.title, sup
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
                                        "notes:{} vec:{}/{} model:{} | {}",
                                        s.total_notes,
                                        s.total_vectors,
                                        ol.indexed_notes,
                                        ol.active_model.as_deref().unwrap_or("fts5-only"),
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
                            .map(|(m, hits)| format_compact_hits(&m, &hits))
                            .map_err(|e| e.to_string())
                        }
                    }
                }
                "memorydeck_read" | "vault_read" | "vault_read_note" => {
                    let rel = args
                        .get("path")
                        .or_else(|| args.get("rel_path"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let section = args.get("section").and_then(|v| v.as_str());
                    let lines = args.get("lines").and_then(|v| v.as_str());
                    let max_chars = args
                        .get("max_chars")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(2400) as usize;
                    read_vault_section_or_lines(vault_path, rel, section, lines, max_chars)
                        .map_err(|e| e.to_string())
                }
                "memorydeck_write" | "vault_write" | "vault_write_memory" | "vault_write_journal" => {
                    let kind = args
                        .get("kind")
                        .or_else(|| args.get("type"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(if name == "vault_write_journal" {
                            "journal"
                        } else {
                            "fact"
                        });
                    let slug = args
                        .get("slug")
                        .or_else(|| args.get("topic"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("note");
                    let body = args
                        .get("body")
                        .or_else(|| args.get("content"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let agent = args
                        .get("agent")
                        .or_else(|| args.get("agent_id"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("agent");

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
                            .collect();
                        let host = detect_hostname();
                        let date = Local::now().format("%Y_%m_%d").to_string();
                        let rel = format!("05_journals/{host}/{agent}/{date}_{clean_slug}.md");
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
                        write_structured_memory_note(
                            vault_path, kind, slug, title, body, agent, &tags, supersedes,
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
                "memorydeck_claim"
                | "vault_claim"
                | "vault_claim_task"
                | "vault_release_claim"
                | "vault_list_claims" => {
                    let op = args
                        .get("op")
                        .and_then(|v| v.as_str())
                        .unwrap_or(match name {
                            "vault_claim_task" => "lock",
                            "vault_release_claim" => "release",
                            _ => "list",
                        });
                    let tid = args
                        .get("id")
                        .or_else(|| args.get("task_id"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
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
                other => Err(format!("unknown tool '{other}'")),
            };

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
) -> Result<Vec<u8>, ()> {
    const MAX_BODY: usize = 4 * 1024 * 1024;
    if is_chunked {
        let mut out = Vec::new();
        loop {
            let mut size_line = String::new();
            if reader.read_line(&mut size_line).map_err(|_| ())? == 0 {
                return Err(());
            }
            let hex_part = size_line.split(';').next().unwrap_or("").trim();
            let chunk_size = usize::from_str_radix(hex_part, 16).map_err(|_| ())?;
            if chunk_size == 0 {
                // Consume trailing CRLF / optional trailers
                loop {
                    let mut trailer = String::new();
                    if reader.read_line(&mut trailer).unwrap_or(0) == 0
                        || trailer == "\r\n"
                        || trailer == "\n"
                    {
                        break;
                    }
                }
                break;
            }
            if out.len().saturating_add(chunk_size) > MAX_BODY {
                return Err(());
            }
            let mut chunk = vec![0u8; chunk_size];
            reader.read_exact(&mut chunk).map_err(|_| ())?;
            out.extend_from_slice(&chunk);
            let mut crlf = String::new();
            let _ = reader.read_line(&mut crlf);
        }
        Ok(out)
    } else {
        if content_length > MAX_BODY {
            return Err(());
        }
        let mut body_buf = vec![0u8; content_length];
        reader.read_exact(&mut body_buf).map_err(|_| ())?;
        Ok(body_buf)
    }
}

/// Lightweight Streamable HTTP MCP transport (`POST /mcp`) with built-in OAuth 2.1 + PKCE + DCR
/// for Gemini Web/Mobile Custom Apps behind Cloudflare Tunnel or Tailscale Funnel.
fn run_streamable_http(opts: CliOpts) {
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
    let shared_opts = std::sync::Arc::new(opts);
    eprintln!(
        "MemoryDeck Streamable HTTP MCP + OAuth 2.1 listening on http://{addr}/mcp (vault: {})",
        shared_opts.vault.display()
    );
    if shared_opts.auth_token.is_some() {
        eprintln!("OAuth 2.1 (PKCE + DCR) + Bearer token protection enabled.");
    }

    for stream in listener.incoming().flatten() {
        let opts_ref = std::sync::Arc::clone(&shared_opts);
        let oauth_ref = std::sync::Arc::clone(&oauth_store);
        std::thread::spawn(move || {
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(15)));
            let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(30)));
            let mut reader = BufReader::new(&stream);
            let mut req_line = String::new();
            if reader.read_line(&mut req_line).is_err() || req_line.is_empty() {
                return;
            }
            let parts: Vec<&str> = req_line.split_whitespace().collect();
            let method = parts.first().copied().unwrap_or("");
            let raw_target = parts.get(1).copied().unwrap_or("/");
            let (raw_path, query_str) = raw_target.split_once('?').unwrap_or((raw_target, ""));
            let trimmed_path = raw_path.trim_end_matches('/');
            let norm_path = if trimmed_path.is_empty() { "/" } else { trimmed_path };
            eprintln!("[HTTP-IN] {method} {norm_path}");

            let mut content_length: usize = 0;
            let mut is_chunked = false;
            let mut expect_continue = false;
            let mut auth_header = String::new();
            let mut content_type_req = String::new();
            let mut host_header = String::new();
            let mut fwd_host = String::new();
            let mut fwd_proto = String::new();
            loop {
                let mut hline = String::new();
                if reader.read_line(&mut hline).is_err()
                    || hline == "\r\n"
                    || hline == "\n"
                    || hline.is_empty()
                {
                    break;
                }
                if let Some((k, v)) = hline.split_once(':') {
                    let kl = k.trim().to_lowercase();
                    let val = v.trim();
                    match kl.as_str() {
                        "content-length" => content_length = val.parse().unwrap_or(0),
                        "transfer-encoding" if val.to_lowercase().contains("chunked") => {
                            is_chunked = true;
                        }
                        "expect" if val.to_lowercase().contains("100-continue") => {
                            expect_continue = true;
                        }
                        "authorization" => auth_header = val.to_string(),
                        "content-type" => content_type_req = val.to_lowercase(),
                        "host" => host_header = val.to_string(),
                        "x-forwarded-host" => fwd_host = val.to_string(),
                        "x-forwarded-proto" => fwd_proto = val.to_string(),
                        _ => {}
                    }
                }
            }

            if expect_continue {
                let mut w = &stream;
                let _ = w.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                let _ = w.flush();
            }

            let effective_host = if !fwd_host.is_empty() {
                fwd_host
            } else if !host_header.is_empty() {
                host_header
            } else {
                format!("127.0.0.1:{}", opts_ref.port)
            };
            let is_local = effective_host.starts_with("127.0.0.1")
                || effective_host.starts_with("localhost");
            let scheme = if !fwd_proto.is_empty() {
                fwd_proto
            } else if is_local {
                "http".to_string()
            } else {
                "https".to_string()
            };
            let origin = format!("{scheme}://{effective_host}");

            let write_resp = |status: &str, content_type: &str, extra_headers: &str, body: &str| {
                eprintln!("[HTTP] {method} {norm_path} -> {status}");
                let mut w = &stream;
                let resp = format!(
                    "HTTP/1.1 {status}\r\n\
                     Content-Type: {content_type}\r\n\
                     Content-Length: {}\r\n\
                     Access-Control-Allow-Origin: *\r\n\
                     Access-Control-Allow-Methods: POST, GET, DELETE, OPTIONS\r\n\
                     Access-Control-Allow-Headers: Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version\r\n\
                     {extra_headers}\
                     Connection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = w.write_all(resp.as_bytes());
                let _ = w.flush();
            };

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
                let body_buf = read_http_body(&mut reader, content_length, is_chunked)
                    .unwrap_or_else(|_| b"{}".to_vec());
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
                if method == "GET" {
                    let params = parse_form_urlencoded(query_str);
                    let html = OAuthStore::render_authorize_html(&params, None);
                    write_resp("200 OK", "text/html; charset=utf-8", "Cache-Control: no-store\r\n", &html);
                    return;
                }
                if method == "POST" {
                    let body_buf = match read_http_body(&mut reader, content_length, is_chunked) {
                        Ok(b) => b,
                        Err(_) => {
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

                    match oauth_ref.create_auth_code(
                        passcode,
                        client_id,
                        redirect_uri.clone(),
                        code_challenge,
                        code_challenge_method,
                        scope,
                    ) {
                        Ok(code) => {
                            let sep = if redirect_uri.contains('?') { "&" } else { "?" };
                            let mut loc = format!(
                                "{redirect_uri}{sep}code={}",
                                urlencoding::encode(&code)
                            );
                            if !state.is_empty() {
                                loc.push_str(&format!("&state={}", urlencoding::encode(&state)));
                            }
                            let extra = format!("Location: {loc}\r\nCache-Control: no-store\r\n");
                            write_resp("302 Found", "text/plain", &extra, "Redirecting...");
                        }
                        Err(err_msg) => {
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
                let body_buf = match read_http_body(&mut reader, content_length, is_chunked) {
                    Ok(b) => b,
                    Err(_) => {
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

            // Only /mcp (and /mcp/<passcode>) requires auth; return 404 for random unknown routes instead of 401
            let is_mcp_route = norm_path == "/mcp" || norm_path == "/" || norm_path.starts_with("/mcp/");
            if !is_mcp_route {
                write_resp("404 Not Found", "application/json", "", r#"{"error":"not_found"}"#);
                return;
            }

            // Auth check for MCP endpoints: OAuth access token OR master Bearer passcode OR /mcp/<passcode>
            let (authorized, valid_mcp_path) = match opts_ref.auth_token {
                Some(ref expected) => {
                    let bearer_ok = auth_header
                        .strip_prefix("Bearer ")
                        .or_else(|| auth_header.strip_prefix("bearer "))
                        .map(|tok| oauth_ref.is_valid_bearer(tok.trim()))
                        .unwrap_or(false);
                    let secret_path = format!("/mcp/{expected}");
                    let path_secret_ok = norm_path == secret_path;
                    let base_mcp_path = norm_path == "/mcp" || norm_path == "/";
                    (bearer_ok || path_secret_ok, base_mcp_path || path_secret_ok)
                }
                None => (true, norm_path == "/mcp" || norm_path == "/"),
            };

            if !authorized {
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

            let body_buf = match read_http_body(&mut reader, content_length, is_chunked) {
                Ok(b) => b,
                Err(_) => {
                    write_resp(
                        "400 Bad Request",
                        "application/json",
                        "",
                        r#"{"error":"incomplete or oversized body"}"#,
                    );
                    return;
                }
            };

            match serde_json::from_slice::<Value>(&body_buf) {
                Ok(Value::Array(batch)) => {
                    let mut replies = Vec::new();
                    for item in &batch {
                        if let Some(r) = handle_jsonrpc(item, &opts_ref) {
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
                    if let Some(resp_val) = handle_jsonrpc(&req_val, &opts_ref) {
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
        if let Some(response) = handle_jsonrpc(&req, &opts) {
            let _ = writeln!(stdout, "{}", response);
            let _ = stdout.flush();
        }
    }
}
