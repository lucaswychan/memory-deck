//! MemoryDeck Native Rust Hybrid MCP Server (`memorydeck-mcp`)
//! Zero-Python, zero-cloud, zero-mutation MCP server backed by local SQLite FTS5 BM25
//! + incremental local Ollama semantic embeddings fused via Reciprocal Rank Fusion (RRF).
//! Keeps all SQLite indexes strictly in `~/.memorydeck/index/` outside synced vault folders.

use chrono::Local;
use memorydeck_lib::{
    config::{default_index_dir, detect_hostname, home_dir},
    manifest::load_manifest,
    mcp::{
        detect_ollama_status, find_backlinks, index_vault_hybrid, search_vault_hybrid,
        write_structured_memory_note,
    },
    vault::{
        compute_budget_metrics, create_claim, read_vault_file, release_claim, scan_claims,
        scan_memory_notes, write_vault_file,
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

fn tool_definitions() -> Value {
    json!([
        {
            "name": "vault_search",
            "description": "Hybrid local search over ~/agent_vault combining SQLite FTS5 BM25 keywords + local Ollama semantic embeddings via Reciprocal Rank Fusion (RRF).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search query keywords or conceptual question" },
                    "limit": { "type": "integer", "description": "Max results (default 8)" },
                    "folder": { "type": "string", "description": "Optional vault folder prefix filter (e.g. '02_memory/', '05_journals/')" },
                    "status": { "type": "string", "description": "Optional note status filter ('active' or 'superseded')" }
                },
                "required": ["query"]
            }
        },
        {
            "name": "vault_read_note",
            "description": "Read a specific Markdown note by vault-relative path with optional bounded line range.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rel_path": { "type": "string", "description": "Path relative to vault root (e.g. 'MEMORY.md')" },
                    "start_line": { "type": "integer", "description": "Optional 1-indexed start line" },
                    "end_line": { "type": "integer", "description": "Optional 1-indexed inclusive end line" }
                },
                "required": ["rel_path"]
            }
        },
        {
            "name": "vault_write_memory",
            "description": "Promote a verified decision, fact, or lesson into 02_memory/{decisions,facts,lessons}/ with valid YAML frontmatter and optional atomic supersession of an older note.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "type": { "type": "string", "enum": ["decision", "fact", "lesson"] },
                    "slug": { "type": "string", "description": "Kebab-case filename slug (e.g. 'adr-002-hybrid-search')" },
                    "title": { "type": "string" },
                    "body": { "type": "string", "description": "Markdown content body (without frontmatter)" },
                    "agent_id": { "type": "string", "description": "Calling agent id (e.g. codex, claude-code, antigravity, hermes)" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "supersedes": { "type": "string", "description": "Optional ID or stem of an older note to atomically mark status: superseded" }
                },
                "required": ["type", "slug", "title", "body"]
            }
        },
        {
            "name": "vault_backlinks",
            "description": "Inspect incoming and outgoing [[wikilinks]] plus supersedes / superseded_by edges for a vault note.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rel_path": { "type": "string", "description": "Vault-relative path of the note" }
                },
                "required": ["rel_path"]
            }
        },
        {
            "name": "vault_list_notes",
            "description": "List structured memory notes in 02_memory/ with id, title, type, status, tags, and path without dumping full bodies.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "status": { "type": "string", "description": "Optional filter: 'active' or 'superseded'" },
                    "note_type": { "type": "string", "description": "Optional filter: 'decision', 'fact', or 'lesson'" }
                }
            }
        },
        {
            "name": "vault_claim_task",
            "description": "Atomically create a per-task lock file in 04_progress/claims/<task_id>.md to prevent multi-agent collisions across Macs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" },
                    "agent_id": { "type": "string" },
                    "branch": { "type": "string" },
                    "notes": { "type": "string" }
                },
                "required": ["task_id", "agent_id"]
            }
        },
        {
            "name": "vault_release_claim",
            "description": "Release or remove a task lock in 04_progress/claims/<task_id>.md once work is complete.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task_id": { "type": "string" },
                    "delete_file": { "type": "boolean" }
                },
                "required": ["task_id"]
            }
        },
        {
            "name": "vault_list_claims",
            "description": "List all atomic task lock files in 04_progress/claims/ across all agents and Macs.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "vault_write_journal",
            "description": "Write a collision-free hostname and agent-scoped session worklog to 05_journals/<hostname>/<agent_id>/YYYY_MM_DD_<topic>.md.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "agent_id": { "type": "string" },
                    "topic": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["agent_id", "topic", "content"]
            }
        },
        {
            "name": "vault_status",
            "description": "Refresh the local hybrid FTS5 + Ollama vector index and return note counts, vector status, and Hermes compact character budgets.",
            "inputSchema": { "type": "object", "properties": {} }
        }
    ])
}

fn main() {
    let (vault_path, index_dir, ollama_url, embed_model) = parse_args();
    // Fast initial FTS5 + incremental vector sync on startup
    let _ = index_vault_hybrid(&vault_path, &index_dir, Some(&ollama_url), Some(&embed_model));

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
                    "serverInfo": {
                        "name": "memorydeck-mcp",
                        "version": "0.2.0"
                    },
                    "instructions": "MemoryDeck unified local memory bank (~/agent_vault). Always call vault_search before scanning raw files. Record durable decisions with vault_write_memory, claim parallel tasks with vault_claim_task, and log work to vault_write_journal."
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
                let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

                let text_result: Result<String, String> = match name {
                    "vault_search" => {
                        let query = arguments.get("query").and_then(|q| q.as_str()).unwrap_or("");
                        let limit =
                            arguments.get("limit").and_then(|l| l.as_u64()).unwrap_or(8) as usize;
                        let folder = arguments.get("folder").and_then(|f| f.as_str());
                        let status = arguments.get("status").and_then(|s| s.as_str());
                        let _ = index_vault_hybrid(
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
                            query,
                            limit,
                            folder,
                            status,
                        )
                        .and_then(|(mode, hits)| {
                            Ok(serde_json::to_string_pretty(&json!({
                                "search_mode": mode,
                                "count": hits.len(),
                                "hits": hits
                            }))?)
                        })
                        .map_err(|e| e.to_string())
                    }
                    "vault_read_note" => {
                        let rel = arguments.get("rel_path").and_then(|r| r.as_str()).unwrap_or("");
                        let start_line = arguments
                            .get("start_line")
                            .and_then(|v| v.as_u64())
                            .map(|v| v.max(1) as usize);
                        let end_line = arguments
                            .get("end_line")
                            .and_then(|v| v.as_u64())
                            .map(|v| v as usize);
                        read_vault_file(&vault_path, rel)
                            .map(|txt| {
                                if start_line.is_none() && end_line.is_none() {
                                    txt
                                } else {
                                    let lines: Vec<&str> = txt.lines().collect();
                                    let s = start_line.unwrap_or(1).saturating_sub(1).min(lines.len());
                                    let e = end_line.unwrap_or(lines.len()).min(lines.len());
                                    if s >= e {
                                        String::new()
                                    } else {
                                        lines[s..e].join("\n")
                                    }
                                }
                            })
                            .map_err(|e| e.to_string())
                    }
                    "vault_write_memory" => {
                        let ntype = arguments.get("type").and_then(|v| v.as_str()).unwrap_or("fact");
                        let slug = arguments.get("slug").and_then(|v| v.as_str()).unwrap_or("");
                        let title = arguments.get("title").and_then(|v| v.as_str()).unwrap_or("");
                        let body = arguments.get("body").and_then(|v| v.as_str()).unwrap_or("");
                        let agent = arguments
                            .get("agent_id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("agent");
                        let tags: Vec<String> = arguments
                            .get("tags")
                            .and_then(|v| v.as_array())
                            .map(|a| {
                                a.iter()
                                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                    .collect()
                            })
                            .unwrap_or_default();
                        let supersedes = arguments.get("supersedes").and_then(|v| v.as_str());
                        write_structured_memory_note(
                            &vault_path,
                            ntype,
                            slug,
                            title,
                            body,
                            agent,
                            &tags,
                            supersedes,
                        )
                        .map(|rel| {
                            let _ = index_vault_hybrid(
                                &vault_path,
                                &index_dir,
                                Some(&ollama_url),
                                Some(&embed_model),
                            );
                            format!("Saved structured {ntype} note to {rel}")
                        })
                        .map_err(|e| e.to_string())
                    }
                    "vault_backlinks" => {
                        let rel = arguments.get("rel_path").and_then(|r| r.as_str()).unwrap_or("");
                        let rep = find_backlinks(&vault_path, rel);
                        serde_json::to_string_pretty(&rep).map_err(|e| e.to_string())
                    }
                    "vault_list_notes" => {
                        let st_filter = arguments.get("status").and_then(|v| v.as_str());
                        let type_filter = arguments.get("note_type").and_then(|v| v.as_str());
                        scan_memory_notes(&vault_path)
                            .and_then(|notes| {
                                let filtered: Vec<_> = notes
                                    .into_iter()
                                    .filter(|n| st_filter.map(|s| n.status == s).unwrap_or(true))
                                    .filter(|n| {
                                        type_filter.map(|t| n.note_type == t).unwrap_or(true)
                                    })
                                    .collect();
                                Ok(serde_json::to_string_pretty(&filtered)?)
                            })
                            .map_err(|e| e.to_string())
                    }
                    "vault_claim_task" => {
                        let task_id = arguments.get("task_id").and_then(|v| v.as_str()).unwrap_or("");
                        let agent_id = arguments
                            .get("agent_id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("agent");
                        let branch = arguments
                            .get("branch")
                            .and_then(|v| v.as_str())
                            .unwrap_or("main");
                        let notes = arguments.get("notes").and_then(|v| v.as_str()).unwrap_or("");
                        // Guard against claiming an already active lock
                        let existing = scan_claims(&vault_path).unwrap_or_default();
                        if let Some(conflict) = existing
                            .iter()
                            .find(|c| c.task_id == task_id && c.status == "in_progress")
                        {
                            Err(format!(
                                "Task '{}' is already claimed by '{}' on '{}'",
                                task_id, conflict.claimed_by_agent, conflict.claimed_on_machine
                            ))
                        } else {
                            let host = detect_hostname();
                            create_claim(&vault_path, task_id, agent_id, &host, branch, notes)
                                .and_then(|c| Ok(serde_json::to_string_pretty(&c)?))
                                .map_err(|e| e.to_string())
                        }
                    }
                    "vault_release_claim" => {
                        let task_id = arguments.get("task_id").and_then(|v| v.as_str()).unwrap_or("");
                        let del = arguments
                            .get("delete_file")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        release_claim(&vault_path, task_id, del)
                            .map(|_| format!("Released claim '{task_id}'"))
                            .map_err(|e| e.to_string())
                    }
                    "vault_list_claims" => scan_claims(&vault_path)
                        .and_then(|c| Ok(serde_json::to_string_pretty(&c)?))
                        .map_err(|e| e.to_string()),
                    "vault_write_journal" => {
                        let agent_id = arguments
                            .get("agent_id")
                            .and_then(|a| a.as_str())
                            .unwrap_or("agent");
                        let topic: String = arguments
                            .get("topic")
                            .and_then(|t| t.as_str())
                            .unwrap_or("session")
                            .chars()
                            .map(|c| {
                                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                                    c
                                } else {
                                    '_'
                                }
                            })
                            .collect();
                        let content = arguments.get("content").and_then(|c| c.as_str()).unwrap_or("");
                        let host = detect_hostname();
                        let date = Local::now().format("%Y_%m_%d").to_string();
                        let rel = format!("05_journals/{host}/{agent_id}/{date}_{topic}.md");
                        write_vault_file(&vault_path, &rel, content)
                            .map(|_| format!("Wrote scoped journal: {rel}"))
                            .map_err(|e| e.to_string())
                    }
                    "vault_status" => {
                        let stats = index_vault_hybrid(
                            &vault_path,
                            &index_dir,
                            Some(&ollama_url),
                            Some(&embed_model),
                        );
                        let hybrid = detect_ollama_status(&index_dir, &ollama_url, &embed_model);
                        let budgets = load_manifest(&vault_path)
                            .ok()
                            .map(|m| compute_budget_metrics(&vault_path, &m));
                        stats
                            .map(|st| {
                                json!({
                                    "vault": vault_path.display().to_string(),
                                    "index_dir": index_dir.display().to_string(),
                                    "stats": st,
                                    "ollama_hybrid": hybrid,
                                    "budgets": budgets
                                })
                                .to_string()
                            })
                            .map_err(|e| e.to_string())
                    }
                    other => Err(format!("Unknown tool '{other}'")),
                };

                match text_result {
                    Ok(txt) => json!({
                        "jsonrpc": "2.0",
                        "id": id_val,
                        "result": {
                            "content": [{ "type": "text", "text": txt }]
                        }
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
