//! First-class Chat App Personality & Memory Manager for Claude Desktop, Gemini App, and ChatGPT.
//! Compiles canonical `AGENTS.md` + `USER.md` + `MEMORY.md` + optional per-app tone overrides into
//! exact provider character budgets with SHA-256 drift tracking, live MCP detection, and inbound
//! chat memory import (zero LLM tokens, 100% local).

use anyhow::{Context, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::Path;

use crate::adapter::AgentHealthCard;
use crate::backup::BackupSession;
use crate::config::{detect_hostname, home_dir, save_config, state_dir, AppConfig};
use crate::devices::{probe_remote_tunnel, read_cloud_clients_from_path};
use crate::mcp::mark_index_dirty;
use crate::mobile_vault::canonical_content_hash;
use crate::vault::extract_hermes_compact;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompiledPromptField {
    pub id: String,
    pub label: String,
    pub text: String,
    pub char_count: usize,
    pub char_limit: Option<usize>,
    pub over_limit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatAppCard {
    pub id: String,
    pub display_name: String,
    pub subtitle: String,
    pub installed_locally: bool,
    pub live_memory_mode: String, // "local_mcp" | "remote_mcp"
    pub live_memory_connected: bool,
    pub live_memory_detail: String,
    pub remote_mcp_url: Option<String>,
    pub settings_url: String,
    pub tone_override: String,
    pub fields: Vec<CompiledPromptField>,
    pub memory_handoff_prompt: String,
    pub compiled_hash: String,
    pub last_synced_hash: String,
    pub last_synced_at: String,
    pub needs_sync: bool,
    pub setup_steps: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportChatMemoriesReport {
    pub rel_path: String,
    pub imported_count: usize,
    pub skipped_duplicates: usize,
}

fn clean_markdown_to_plain_lines(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_fence = false;
    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || t.is_empty() || t == "---" || t.starts_with("> Canonical") || t.starts_with("§") {
            continue;
        }
        if t.starts_with("# ") {
            continue;
        }
        if let Some(h) = t.strip_prefix("## ") {
            if h.eq_ignore_ascii_case("Hermes Compact Summary")
                || h.eq_ignore_ascii_case("Deeper Memory Pointers")
                || h.eq_ignore_ascii_case("Deeper Knowledge Pointers")
            {
                continue;
            }
            out.push(format!("{}:", h.trim()));
            continue;
        }
        let cleaned = t
            .replace("**", "")
            .replace("[[", "")
            .replace("]]", "");
        out.push(cleaned);
    }
    out
}

fn trim_to_budget(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut acc = String::new();
    for line in trimmed.lines() {
        let cand_len = acc.chars().count() + line.chars().count() + if acc.is_empty() { 0 } else { 1 };
        if cand_len + 1 > max_chars {
            break;
        }
        if !acc.is_empty() {
            acc.push('\n');
        }
        acc.push_str(line);
    }
    if acc.is_empty() {
        trimmed.chars().take(max_chars.saturating_sub(1)).collect::<String>() + "…"
    } else {
        acc
    }
}

fn make_field(id: &str, label: &str, text: String, limit: Option<usize>) -> CompiledPromptField {
    let count = text.chars().count();
    let over_limit = limit.map(|l| count > l).unwrap_or(false);
    CompiledPromptField {
        id: id.to_string(),
        label: label.to_string(),
        text,
        char_count: count,
        char_limit: limit,
        over_limit,
    }
}

fn read_source_texts(vault: &Path) -> (String, String, String, String) {
    let agents_md = fs::read_to_string(vault.join("AGENTS.md")).unwrap_or_default();
    let user_md = fs::read_to_string(vault.join("USER.md")).unwrap_or_default();
    let memory_md = fs::read_to_string(vault.join("MEMORY.md")).unwrap_or_default();
    let active_ctx = fs::read_to_string(vault.join("04_progress/active_context.md")).unwrap_or_default();
    (agents_md, user_md, memory_md, active_ctx)
}

fn build_memory_handoff(memory_md: &str, active_ctx: &str) -> String {
    let mem_compact = extract_hermes_compact(memory_md);
    let mem_lines = clean_markdown_to_plain_lines(&mem_compact);
    let ctx_lines = clean_markdown_to_plain_lines(active_ctx);
    let mut parts = vec![
        "Here is my current shared memory snapshot from MemoryDeck. Keep these facts and preferences in mind for this conversation:".to_string(),
    ];
    if !mem_lines.is_empty() {
        parts.push(String::new());
        parts.push("Core Memory:".to_string());
        for l in mem_lines.into_iter().take(18) {
            parts.push(l);
        }
    }
    if !ctx_lines.is_empty() {
        parts.push(String::new());
        parts.push("Active Context:".to_string());
        for l in ctx_lines.into_iter().take(10) {
            parts.push(l);
        }
    }
    parts.join("\n")
}

pub fn build_chat_app_cards(
    vault: &Path,
    cfg: &AppConfig,
    agents: &[AgentHealthCard],
) -> Vec<ChatAppCard> {
    let (agents_md, user_md, memory_md, active_ctx) = read_source_texts(vault);
    let user_compact = extract_hermes_compact(&user_md);
    let mem_compact = extract_hermes_compact(&memory_md);

    let user_lines = clean_markdown_to_plain_lines(&user_compact);
    let mem_lines = clean_markdown_to_plain_lines(&mem_compact);
    let rule_lines = clean_markdown_to_plain_lines(&agents_md);
    let handoff = build_memory_handoff(&memory_md, &active_ctx);

    let tunnel = probe_remote_tunnel();
    let manifest_opt = crate::manifest::load_manifest(vault).ok();
    let cloud_mcp_url = manifest_opt.as_ref().and_then(|m| {
        if m.mcp_server.engine == "remote-http" {
            m.mcp_server
                .remote_url
                .as_deref()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let c = crate::cloud_sync::load_cloud_credentials();
                    let u = c.url.trim().to_string();
                    if u.is_empty() { None } else { Some(u) }
                })
        } else {
            None
        }
    });
    let using_cloud_mcp = cloud_mcp_url.is_some();
    let remote_mcp_url = cloud_mcp_url.or_else(|| {
        tunnel.public_url.as_deref().map(|u| {
            let trimmed = u.trim_end_matches('/');
            if trimmed.ends_with("/mcp") {
                trimmed.to_string()
            } else {
                format!("{trimmed}/mcp")
            }
        })
    });
    let cloud_clients = read_cloud_clients_from_path(&state_dir().join("oauth_tokens.json"));

    let claude_card = agents.iter().find(|a| a.id == "claude-desktop");
    let claude_installed = claude_card.map(|c| c.detected).unwrap_or(false)
        || Path::new("/Applications/Claude.app").exists()
        || home_dir().join("Library/Application Support/Claude").exists();
    let claude_connected = claude_card
        .map(|c| c.enabled && c.mcp_status == "ok")
        .unwrap_or(false);

    let chatgpt_installed = Path::new("/Applications/ChatGPT.app").exists()
        || home_dir()
            .join("Library/Application Support/com.openai.chat")
            .exists();
    let gemini_installed = Path::new("/Applications/Gemini.app").exists()
        || home_dir()
            .join("Library/Application Support/com.google.GeminiMacOS")
            .exists();
    let muse_installed = Path::new("/Applications/Muse.app").exists()
        || home_dir()
            .join("Library/Application Support/Muse")
            .exists();

    let gemini_tokens: usize = cloud_clients
        .iter()
        .filter(|c| {
            let n = c.client_name.to_lowercase();
            n.contains("gemini") || n.contains("google")
        })
        .map(|c| c.active_tokens)
        .sum();
    let chatgpt_tokens: usize = cloud_clients
        .iter()
        .filter(|c| {
            let n = c.client_name.to_lowercase();
            n.contains("chatgpt") || n.contains("openai")
        })
        .map(|c| c.active_tokens)
        .sum();
    let muse_tokens: usize = cloud_clients
        .iter()
        .filter(|c| {
            let n = c.client_name.to_lowercase();
            n.contains("muse") || n.contains("meta")
        })
        .map(|c| c.active_tokens)
        .sum();

    let mut out = Vec::new();

    // 1. Claude Desktop
    {
        let prof = cfg.chat_app_profiles.get("claude-desktop").cloned().unwrap_or_default();
        let mut pref_parts = Vec::new();
        if !user_lines.is_empty() {
            pref_parts.push(format!("About me:\n{}", user_lines.join("\n")));
        }
        if !rule_lines.is_empty() {
            pref_parts.push(format!("Response style & operating rules:\n{}", rule_lines.join("\n")));
        }
        if !prof.tone_override.trim().is_empty() {
            pref_parts.push(format!("Claude specific instructions:\n{}", prof.tone_override.trim()));
        }
        pref_parts.push(
            "Shared memory: When MemoryDeck tools are available, call memorydeck_find first before asking me to repeat context, and save important decisions or facts with memorydeck_write.".to_string(),
        );
        let pref_text = trim_to_budget(&pref_parts.join("\n\n"), 2000);
        let fields = vec![make_field(
            "personal_preferences",
            "Personal Preferences (Claude Settings → Profile)",
            pref_text,
            Some(2000),
        )];
        let hash = canonical_content_hash(&fields.iter().map(|f| f.text.as_str()).collect::<Vec<_>>().join("\n---\n"));
        let needs_sync = !hash.is_empty() && hash != prof.last_synced_hash;
        out.push(ChatAppCard {
            id: "claude-desktop".to_string(),
            display_name: "Claude Desktop".to_string(),
            subtitle: "macOS app & claude.ai".to_string(),
            installed_locally: claude_installed,
            live_memory_mode: if using_cloud_mcp { "remote_mcp" } else { "local_mcp" }.to_string(),
            live_memory_connected: claude_connected,
            live_memory_detail: if claude_connected && using_cloud_mcp {
                "Cloud MCP wired to Claude Desktop + ready for claude.ai custom connector".to_string()
            } else if claude_connected {
                "Live local memory link wired (quit and reopen Claude Desktop after wiring)".to_string()
            } else if claude_installed {
                "Claude Desktop found on this Mac — click Connect live memory to wire it in 1 click".to_string()
            } else {
                "Copy preferences to claude.ai, or install Claude Desktop for live local memory".to_string()
            },
            remote_mcp_url: remote_mcp_url.clone(),
            settings_url: "https://claude.ai/settings/profile".to_string(),
            tone_override: prof.tone_override,
            fields,
            memory_handoff_prompt: handoff.clone(),
            compiled_hash: hash,
            last_synced_hash: prof.last_synced_hash,
            last_synced_at: prof.last_synced_at,
            needs_sync,
            setup_steps: vec![
                "Click Connect live memory to wire MemoryDeck into Claude Desktop automatically.".to_string(),
                "Quit (⌘Q) and reopen Claude Desktop so the tools icon loads.".to_string(),
                "Click Copy & Mark Synced, then paste into Claude Settings → Profile → Personal Preferences.".to_string(),
            ],
        });
    }

    // 2. Gemini App (Web & Mobile)
    {
        let prof = cfg.chat_app_profiles.get("gemini-app").cloned().unwrap_or_default();
        let mut bullets = Vec::new();
        for l in &user_lines {
            bullets.push(format!("- {}", l.trim_start_matches("- ").trim_start_matches("* ")));
        }
        for l in rule_lines.iter().take(12) {
            bullets.push(format!("- {}", l.trim_start_matches("- ").trim_start_matches("* ")));
        }
        if !prof.tone_override.trim().is_empty() {
            bullets.push(format!("- Gemini style: {}", prof.tone_override.trim()));
        }
        bullets.push(
            "- Always check MemoryDeck (memorydeck_find) before asking me to repeat background facts or project decisions.".to_string(),
        );
        let gemini_text = bullets.join("\n");
        let fields = vec![make_field(
            "saved_info",
            "Saved Info & Instructions (gemini.google.com/saved-info)",
            gemini_text,
            None,
        )];
        let hash = canonical_content_hash(&fields[0].text);
        let needs_sync = !hash.is_empty() && hash != prof.last_synced_hash;
        let live_connected = using_cloud_mcp || (gemini_tokens > 0 && tunnel.http_mcp_running);
        out.push(ChatAppCard {
            id: "gemini-app".to_string(),
            display_name: "Gemini App".to_string(),
            subtitle: "macOS, Web & iOS/Android app".to_string(),
            installed_locally: gemini_installed,
            live_memory_mode: "remote_mcp".to_string(),
            live_memory_connected: live_connected,
            live_memory_detail: if using_cloud_mcp {
                "Cloud MCP active via OAuth 2.1 Google Sign-In (works even when Mac sleeps)".to_string()
            } else if live_connected {
                format!("Live web memory active ({gemini_tokens} active session(s))")
            } else if remote_mcp_url.is_some() {
                "Remote link ready — paste the /mcp URL into Gemini Connected Apps and approve with your passcode".to_string()
            } else {
                "Copy Saved Info instructions anytime, or enable Cloud MCP in Settings for live memory".to_string()
            },
            remote_mcp_url: remote_mcp_url.clone(),
            settings_url: "https://gemini.google.com/saved-info".to_string(),
            tone_override: prof.tone_override,
            fields,
            memory_handoff_prompt: handoff.clone(),
            compiled_hash: hash,
            last_synced_hash: prof.last_synced_hash,
            last_synced_at: prof.last_synced_at,
            needs_sync,
            setup_steps: if using_cloud_mcp {
                vec![
                    "Click Copy & Mark Synced, then open Gemini Saved Info and add your instructions.".to_string(),
                    "Add your Cloud /mcp URL under Gemini Connected Apps and approve with Google Sign-In (OAuth 2.1).".to_string(),
                ]
            } else {
                vec![
                    "Click Copy & Mark Synced, then open Gemini Saved Info and add your instructions.".to_string(),
                    "For live read/write memory, add your /mcp link under Gemini Connected Apps and sign in with your MemoryDeck passcode.".to_string(),
                ]
            },
        });
    }

    // 3. ChatGPT (Desktop & Web)
    {
        let prof = cfg.chat_app_profiles.get("chatgpt").cloned().unwrap_or_default();
        let mut about_parts = Vec::new();
        if !user_lines.is_empty() {
            about_parts.push(user_lines.join("\n"));
        }
        if !mem_lines.is_empty() {
            about_parts.push(format!("Key context:\n{}", mem_lines.join("\n")));
        }
        let about_text = trim_to_budget(&about_parts.join("\n\n"), 1500);

        let mut respond_parts = Vec::new();
        if !rule_lines.is_empty() {
            respond_parts.push(rule_lines.join("\n"));
        }
        if !prof.tone_override.trim().is_empty() {
            respond_parts.push(format!("ChatGPT style:\n{}", prof.tone_override.trim()));
        }
        respond_parts.push(
            "If my MemoryDeck connector is enabled, call memorydeck_find first before asking me to repeat context.".to_string(),
        );
        let respond_text = trim_to_budget(&respond_parts.join("\n\n"), 1500);

        let fields = vec![
            make_field(
                "about_you",
                "Box 1: What would you like ChatGPT to know about you?",
                about_text,
                Some(1500),
            ),
            make_field(
                "how_to_respond",
                "Box 2: How would you like ChatGPT to respond?",
                respond_text,
                Some(1500),
            ),
        ];
        let hash = canonical_content_hash(
            &fields
                .iter()
                .map(|f| f.text.as_str())
                .collect::<Vec<_>>()
                .join("\n---\n"),
        );
        let needs_sync = !hash.is_empty() && hash != prof.last_synced_hash;
        let live_connected = using_cloud_mcp || (chatgpt_tokens > 0 && tunnel.http_mcp_running);
        out.push(ChatAppCard {
            id: "chatgpt".to_string(),
            display_name: "ChatGPT".to_string(),
            subtitle: "macOS app & chatgpt.com".to_string(),
            installed_locally: chatgpt_installed,
            live_memory_mode: "remote_mcp".to_string(),
            live_memory_connected: live_connected,
            live_memory_detail: if using_cloud_mcp {
                "Cloud MCP ready for ChatGPT Custom Connector (/mcp) + 1,500-char Custom Instructions".to_string()
            } else if live_connected {
                format!("Live connector active ({chatgpt_tokens} active session(s))")
            } else if remote_mcp_url.is_some() {
                "Ready for ChatGPT Custom Connector (/mcp) + 1,500-char Custom Instructions".to_string()
            } else {
                "Formatted for ChatGPT's two 1,500-char Personalization boxes + Memory import/export".to_string()
            },
            remote_mcp_url: remote_mcp_url.clone(),
            settings_url: "https://chatgpt.com/#settings/Personalization".to_string(),
            tone_override: prof.tone_override,
            fields,
            memory_handoff_prompt: handoff.clone(),
            compiled_hash: hash,
            last_synced_hash: prof.last_synced_hash,
            last_synced_at: prof.last_synced_at,
            needs_sync,
            setup_steps: vec![
                "Open ChatGPT Settings → Personalization → Custom Instructions.".to_string(),
                "Copy Box 1 (About You) and Box 2 (How to Respond), then click Mark Synced.".to_string(),
                "Optional: Add your /mcp URL in ChatGPT Connectors for live shared memory, or import existing ChatGPT memories below.".to_string(),
            ],
        });
    }

    // 4. Muse (macOS Personal Agent)
    {
        let prof = cfg.chat_app_profiles.get("muse").cloned().unwrap_or_default();
        let mut muse_parts = Vec::new();
        if !user_lines.is_empty() {
            muse_parts.push(format!("About me:\n{}", user_lines.join("\n")));
        }
        if !rule_lines.is_empty() {
            muse_parts.push(format!("Operating rules:\n{}", rule_lines.join("\n")));
        }
        if !prof.tone_override.trim().is_empty() {
            muse_parts.push(format!("Muse specific instructions:\n{}", prof.tone_override.trim()));
        }
        muse_parts.push(
            "Shared memory: Check MemoryDeck (memorydeck_find) before asking me to repeat context, and save lasting facts or journals with memorydeck_write.".to_string(),
        );
        let muse_text = trim_to_budget(&muse_parts.join("\n\n"), 2000);
        let fields = vec![make_field(
            "muse_instructions",
            "Muse Personality & Memory Instructions",
            muse_text,
            Some(2000),
        )];
        let hash = canonical_content_hash(&fields[0].text);
        let needs_sync = !hash.is_empty() && hash != prof.last_synced_hash;
        let live_connected = using_cloud_mcp || (muse_tokens > 0 && tunnel.http_mcp_running);
        out.push(ChatAppCard {
            id: "muse".to_string(),
            display_name: "Muse".to_string(),
            subtitle: "macOS personal AI app".to_string(),
            installed_locally: muse_installed,
            live_memory_mode: "remote_mcp".to_string(),
            live_memory_connected: live_connected,
            live_memory_detail: if live_connected {
                format!("Live MCP connector active ({muse_tokens} active session(s))")
            } else if remote_mcp_url.is_some() {
                "Ready for Muse MCP connector (/mcp) over OAuth 2.1".to_string()
            } else {
                "Enable Direct Mac Tunnel in Devices to give Muse live read/write access to your shared memory".to_string()
            },
            remote_mcp_url,
            settings_url: "".to_string(),
            tone_override: prof.tone_override,
            fields,
            memory_handoff_prompt: handoff,
            compiled_hash: hash,
            last_synced_hash: prof.last_synced_hash,
            last_synced_at: prof.last_synced_at,
            needs_sync,
            setup_steps: vec![
                "Open Muse MCP settings and connect your /mcp URL over OAuth 2.1.".to_string(),
                "Click Copy & Mark Synced to paste your compiled preferences into Muse instructions.".to_string(),
            ],
        });
    }

    out
}

pub fn save_chat_app_tone_override(
    cfg: &mut AppConfig,
    app_id: &str,
    tone_override: &str,
) -> Result<()> {
    let clean_id = app_id.trim().to_string();
    if !matches!(clean_id.as_str(), "claude-desktop" | "gemini-app" | "chatgpt" | "muse") {
        anyhow::bail!("Unknown chat app '{clean_id}'");
    }
    let entry = cfg.chat_app_profiles.entry(clean_id).or_default();
    entry.tone_override = tone_override.trim().chars().take(1200).collect();
    save_config(cfg)
}

pub fn mark_chat_app_synced(
    cfg: &mut AppConfig,
    app_id: &str,
    compiled_hash: &str,
) -> Result<()> {
    let clean_id = app_id.trim().to_string();
    if !matches!(clean_id.as_str(), "claude-desktop" | "gemini-app" | "chatgpt" | "muse") {
        anyhow::bail!("Unknown chat app '{clean_id}'");
    }
    let entry = cfg.chat_app_profiles.entry(clean_id).or_default();
    entry.last_synced_hash = compiled_hash.trim().to_string();
    entry.last_synced_at = Local::now().to_rfc3339();
    save_config(cfg)
}

/// Parse pasted memories exported from ChatGPT, Claude, Gemini, or Muse and merge deduplicated bullets
/// into `02_memory/facts/<provider>-chat-memories.md` with automatic backup before modifying.
pub fn import_chat_memories(
    vault: &Path,
    app_id: &str,
    raw_text: &str,
) -> Result<ImportChatMemoriesReport> {
    let (slug, label) = match app_id.trim() {
        "claude-desktop" => ("claude-chat-memories", "Claude"),
        "gemini-app" => ("gemini-chat-memories", "Gemini"),
        "chatgpt" => ("chatgpt-chat-memories", "ChatGPT"),
        "muse" => ("muse-chat-memories", "Muse"),
        other => anyhow::bail!("Unknown chat app '{other}'"),
    };

    let mut incoming: Vec<String> = Vec::new();
    let mut seen_incoming: HashSet<String> = HashSet::new();
    for line in raw_text.lines() {
        let mut s = line.trim();
        if s.is_empty() || s == "---" {
            continue;
        }
        // Strip leading bullets or numbering
        s = s
            .trim_start_matches("- ")
            .trim_start_matches("* ")
            .trim_start_matches("• ")
            .trim();
        if let Some((num, rest)) = s.split_once(". ") {
            if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
                s = rest.trim();
            }
        }
        if s.len() < 3 {
            continue;
        }
        let norm = s.to_lowercase();
        if seen_incoming.insert(norm) {
            incoming.push(s.to_string());
        }
    }

    if incoming.is_empty() {
        anyhow::bail!("Paste at least one memory item to import");
    }

    let rel_path = format!("02_memory/facts/{slug}.md");
    let full_path = vault.join(&rel_path);
    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let now = Local::now().to_rfc3339();
    let date_label = Local::now().format("%Y-%m-%d").to_string();
    let host = detect_hostname();

    let mut existing_lower: HashSet<String> = HashSet::new();
    let existing_raw = if full_path.is_file() {
        let mut session = BackupSession::new(&format!("import_{slug}"));
        let _ = session.backup_target(&full_path);
        let raw = fs::read_to_string(&full_path).context("Failed to read existing imported memories")?;
        for line in raw.lines() {
            let trimmed = line.trim().trim_start_matches("- ").trim();
            if !trimmed.is_empty() {
                existing_lower.insert(trimmed.to_lowercase());
            }
        }
        Some(raw)
    } else {
        None
    };

    let mut to_add = Vec::new();
    let mut skipped_duplicates = 0usize;
    for item in incoming {
        if existing_lower.contains(&item.to_lowercase()) {
            skipped_duplicates += 1;
        } else {
            to_add.push(item);
        }
    }

    let imported_count = to_add.len();
    if imported_count == 0 {
        return Ok(ImportChatMemoriesReport {
            rel_path,
            imported_count: 0,
            skipped_duplicates,
        });
    }

    let bullet_block = to_add
        .iter()
        .map(|s| format!("- {s}"))
        .collect::<Vec<_>>()
        .join("\n");

    let final_content = if let Some(raw) = existing_raw {
        let sep = if raw.ends_with("\n\n") {
            ""
        } else if raw.ends_with('\n') {
            "\n"
        } else {
            "\n\n"
        };
        format!("{raw}{sep}## Imported {date_label}\n\n{bullet_block}\n")
    } else {
        format!(
            "---\nid: \"FACT-{slug}\"\ntitle: \"{label} Imported Memories\"\ntype: \"fact\"\nstatus: \"active\"\nsuperseded_by: \"\"\nupdated_at: \"{now}\"\nupdated_by: \"memorydeck\"\nmachine: \"{host}\"\ntags:\n  - \"memory\"\n  - \"chat-import\"\n  - \"{}\"\n---\n\n# {label} Imported Memories\n\nMemories imported from {label} into MemoryDeck so all AI apps share the same context.\n\n## Imported {date_label}\n\n{bullet_block}\n",
            label.to_lowercase()
        )
    };

    fs::write(&full_path, final_content)?;
    mark_index_dirty();

    Ok(ImportChatMemoriesReport {
        rel_path,
        imported_count,
        skipped_duplicates,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ChatAppProfileConfig;
    use crate::vault::bootstrap_fresh_vault;
    use tempfile::tempdir;

    #[test]
    fn test_chat_app_compilation_drift_and_deduplicated_import() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        let mut cfg = AppConfig::default();
        cfg.vault_path = vault.to_string_lossy().to_string();

        let cards = build_chat_app_cards(&vault, &cfg, &[]);
        assert_eq!(cards.len(), 4);
        assert!(cards.iter().any(|c| c.id == "muse"));
        let gpt = cards.iter().find(|c| c.id == "chatgpt").unwrap();
        assert_eq!(gpt.fields.len(), 2);
        assert!(gpt.fields[0].char_count <= 1500);
        assert!(gpt.fields[1].char_count <= 1500);
        assert!(gpt.needs_sync);

        // Simulate marking synced -> needs_sync flips to false
        cfg.chat_app_profiles.insert(
            "chatgpt".to_string(),
            ChatAppProfileConfig {
                tone_override: String::new(),
                last_synced_hash: gpt.compiled_hash.clone(),
                last_synced_at: Local::now().to_rfc3339(),
            },
        );
        let cards2 = build_chat_app_cards(&vault, &cfg, &[]);
        let gpt2 = cards2.iter().find(|c| c.id == "chatgpt").unwrap();
        assert!(!gpt2.needs_sync);

        // Import chat memories with deduplication
        let rep1 = import_chat_memories(
            &vault,
            "chatgpt",
            "- Prefers Rust and TypeScript\n- Lives in Hong Kong (HKT)\n- Prefers Rust and TypeScript\n",
        )
        .unwrap();
        assert_eq!(rep1.imported_count, 2);
        assert_eq!(rep1.skipped_duplicates, 0);

        let rep2 = import_chat_memories(
            &vault,
            "chatgpt",
            "- Lives in Hong Kong (HKT)\n- Uses Apple Silicon Mac mini\n",
        )
        .unwrap();
        assert_eq!(rep2.imported_count, 1);
        assert_eq!(rep2.skipped_duplicates, 1);

        // When manifest engine is remote-http with remote_url, Chat Apps cards prefer Cloud MCP URL
        let mut manifest = crate::manifest::load_manifest(&vault).unwrap();
        manifest.mcp_server.engine = "remote-http".to_string();
        manifest.mcp_server.remote_url = Some("https://cloud.example.run.app/mcp".to_string());
        crate::manifest::save_manifest(&vault, &manifest).unwrap();

        let cloud_cards = build_chat_app_cards(&vault, &cfg, &[]);
        let gemini = cloud_cards.iter().find(|c| c.id == "gemini-app").unwrap();
        assert_eq!(
            gemini.remote_mcp_url.as_deref(),
            Some("https://cloud.example.run.app/mcp")
        );
        assert!(gemini.live_memory_connected);
        assert!(gemini.live_memory_detail.contains("Cloud MCP"));
    }
}
