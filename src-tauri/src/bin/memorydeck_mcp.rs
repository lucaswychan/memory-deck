//! Built-in local Rust SQLite FTS5 MCP Server (`memorydeck-mcp`)
//! Zero-dependency local hybrid search fallback when `uvx` / `basic-memory` is unavailable.
//! Keeps its SQLite database strictly in `~/.memorydeck/index/` outside synced vault folders.

use chrono::Local;
use memorydeck_lib::{
    config::{default_index_dir, detect_hostname, home_dir},
    mcp::{index_vault_fts5, search_vault_fts5},
    vault::{read_vault_file, scan_claims, write_vault_file},
};
use serde_json::{json, Value};
use std::env;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

fn parse_args() -> (PathBuf, PathBuf) {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut vault = env::var("MEMORYDECK_VAULT_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home_dir().join("agent_vault"));
    let mut index_dir = env::var("MEMORYDECK_INDEX_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| default_index_dir());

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
    (vault, index_dir)
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "vault_search",
            "description": "Search the shared Obsidian memory vault (~/agent_vault) using local SQLite FTS5 BM25 ranking.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search query keywords or phrase" },
                    "limit": { "type": "integer", "description": "Max results (default 8)" }
                },
                "required": ["query"]
            }
        },
        {
            "name": "vault_read_note",
            "description": "Read a specific Markdown note by vault-relative path (e.g. 'MEMORY.md' or '02_memory/decisions/ADR-001-memorydeck-architecture.md').",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rel_path": { "type": "string", "description": "Path relative to vault root" }
                },
                "required": ["rel_path"]
            }
        },
        {
            "name": "vault_list_claims",
            "description": "List all atomic task lock files in 04_progress/claims/ to avoid multi-agent collisions.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "vault_write_journal",
            "description": "Write a hostname and agent-scoped session journal entry into 05_journals/<hostname>/<agent_id>/YYYY_MM_DD_<topic>.md.",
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
            "description": "Re-index vault into machine-local SQLite FTS5 and report indexed note count.",
            "inputSchema": { "type": "object", "properties": {} }
        }
    ])
}

fn main() {
    let (vault_path, index_dir) = parse_args();
    let _ = index_vault_fts5(&vault_path, &index_dir);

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

        // Notifications have no id and need no response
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
                        "version": "0.1.0"
                    }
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
                        let limit = arguments.get("limit").and_then(|l| l.as_u64()).unwrap_or(8) as usize;
                        let _ = index_vault_fts5(&vault_path, &index_dir);
                        search_vault_fts5(&vault_path, &index_dir, query, limit)
                            .and_then(|hits| Ok(serde_json::to_string_pretty(&hits)?))
                            .map_err(|e| e.to_string())
                    }
                    "vault_read_note" => {
                        let rel = arguments.get("rel_path").and_then(|r| r.as_str()).unwrap_or("");
                        read_vault_file(&vault_path, rel).map_err(|e| e.to_string())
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
                            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
                            .collect();
                        let content = arguments.get("content").and_then(|c| c.as_str()).unwrap_or("");
                        let host = detect_hostname();
                        let date = Local::now().format("%Y_%m_%d").to_string();
                        let rel = format!("05_journals/{host}/{agent_id}/{date}_{topic}.md");
                        write_vault_file(&vault_path, &rel, content)
                            .map(|_| format!("Wrote scoped journal: {rel}"))
                            .map_err(|e| e.to_string())
                    }
                    "vault_status" => index_vault_fts5(&vault_path, &index_dir)
                        .map(|n| {
                            json!({
                                "vault": vault_path.display().to_string(),
                                "index_dir": index_dir.display().to_string(),
                                "indexed_notes": n
                            })
                            .to_string()
                        })
                        .map_err(|e| e.to_string()),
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
