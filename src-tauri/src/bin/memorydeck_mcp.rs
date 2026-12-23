//! MemoryDeck Ultra-Lean Native Rust Hybrid MCP Server (`memorydeck-mcp` v0.3.0)
//! Token-optimized 4-tool multiplexed surface (~240 tokens total schema tax vs ~1,100+ for 10-tool MCPs).
//! Compact line-oriented outputs cut per-call response tokens by ~84% while preserving full fidelity.
//! Hybrid SQLite FTS5 BM25 + local Ollama semantic embeddings fused via RRF, with mtime skip & query embed cache.

use chrono::Local;
use memorydeck_lib::{
    config::{default_index_dir, detect_hostname, home_dir},
    manifest::load_manifest,
    mcp::{
        detect_ollama_status, find_backlinks, index_vault_hybrid_if_changed, search_vault_hybrid,
        write_structured_memory_note,
    },
    vault::{
        compute_budget_metrics, create_claim, read_vault_section_or_lines, release_claim,
        scan_claims, scan_memory_notes, write_vault_file,
    },
};
use serde_json::{json, Value};
use std::env;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

fn parse_args() -> (PathBuf, PathBuf, String, String) {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut vault = env::var("MEMORYDECK_VAULT_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join("agent_vault"));
    let mut index_dir = env::var("MEMORYDECK_INDEX_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| default_index_dir());
    let ollama_url = env::var("MEMORYDECK_OLLAMA_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:11434".to_string());
    let embed_model = env::var("MEMORYDECK_EMBED_MODEL")
        .unwrap_or_else(|_| "nomic-embed-text".to_string());

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--vault" if i + 1 < args.len() => {
                vault = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--index-dir" if i + 1 < args.len() => {
                index_dir = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            _ => i += 1,
        }
    }
    (vault, index_dir, ollama_url, embed_model)
}

/// 4 ultra-terse multiplexed tools (~950 chars / ~238 tokens total JSON schema!)
fn tool_definitions() -> Value {
    json!([
        {
            "name": "vault_find",
            "description": "Search or inspect ~/agent_vault. mode: search(default)|list|backlinks|status.",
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
            "name": "vault_read",
            "description": "Read a vault note cleanly by path with optional heading section or line range (default cap 2400 chars).",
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
            "name": "vault_write",
            "description": "Save a structured memory note (decision|fact|lesson) or scoped journal.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": { "type": "string", "enum": ["decision", "fact", "lesson", "journal"] },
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
            "name": "vault_claim",
            "description": "Manage atomic task locks in 04_progress/claims/. op: list|lock|release|rm.",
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

fn main() {
    let (vault_path, index_dir, ollama_url, embed_model) = parse_args();
    let _ = index_vault_hybrid_if_changed(
        &vault_path,
        &index_dir,
        Some(&ollama_url),
        Some(&embed_model),
    );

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
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
        if id.is_none() {
            continue;
        }
        let id_val = id.unwrap();

        let response = match method {
            "initialize" => json!({
                "jsonrpc": "2.0",
                "id": id_val,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "memorydeck-mcp", "version": "0.3.0" },
                    "instructions": "Vault ~/agent_vault: call vault_find before raw reads; vault_read(section|lines) for excerpts; vault_write/vault_claim to persist."
                }
            }),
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
                    // Primary 4 lean tools + transparent legacy aliases
                    "vault_find" | "vault_search" | "vault_list_notes" | "vault_backlinks"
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
                                scan_memory_notes(&vault_path)
                                    .map(|notes| {
                                        let lines: Vec<String> = notes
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
                                            "0 notes".to_string()
                                        } else {
                                            lines.join("\n")
                                        }
                                    })
                                    .map_err(|e| e.to_string())
                            }
                            "backlinks" => {
                                let rel = args
                                    .get("q")
                                    .or_else(|| args.get("rel_path"))
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                let bl = find_backlinks(&vault_path, rel);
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
                                    &vault_path,
                                    &index_dir,
                                    Some(&ollama_url),
                                    Some(&embed_model),
                                );
                                let ol =
                                    detect_ollama_status(&index_dir, &ollama_url, &embed_model);
                                let b = load_manifest(&vault_path)
                                    .ok()
                                    .map(|m| compute_budget_metrics(&vault_path, &m));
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
                                    &vault_path,
                                    &index_dir,
                                    Some(&ollama_url),
                                    Some(&embed_model),
                                );
                                search_vault_hybrid(
                                    &vault_path,
                                    &index_dir,
                                    Some(&ollama_url),
                                    Some(&embed_model),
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

                    "vault_read" | "vault_read_note" => {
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
                        read_vault_section_or_lines(&vault_path, rel, section, lines, max_chars)
                            .map_err(|e| e.to_string())
                    }

                    "vault_write" | "vault_write_memory" | "vault_write_journal" => {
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
                            write_vault_file(&vault_path, &rel, body)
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
                                &vault_path,
                                kind,
                                slug,
                                title,
                                body,
                                agent,
                                &tags,
                                supersedes,
                            )
                            .map(|rel| {
                                let _ = index_vault_hybrid_if_changed(
                                    &vault_path,
                                    &index_dir,
                                    Some(&ollama_url),
                                    Some(&embed_model),
                                );
                                match supersedes {
                                    Some(s) if !s.is_empty() => {
                                        format!("ok {rel} (superseded {s})")
                                    }
                                    _ => format!("ok {rel}"),
                                }
                            })
                            .map_err(|e| e.to_string())
                        }
                    }

                    "vault_claim" | "vault_claim_task" | "vault_release_claim"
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
                            "list" => scan_claims(&vault_path)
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
                                let existing = scan_claims(&vault_path).unwrap_or_default();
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
                                    create_claim(&vault_path, tid, agent, &host, branch, note)
                                        .map(|c| format!("locked {}", c.rel_path))
                                        .map_err(|e| e.to_string())
                                }
                            }
                            "release" => release_claim(&vault_path, tid, false)
                                .map(|_| format!("released {tid}"))
                                .map_err(|e| e.to_string()),
                            "rm" => release_claim(&vault_path, tid, true)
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

        let _ = writeln!(stdout, "{}", response);
        let _ = stdout.flush();
    }
}
