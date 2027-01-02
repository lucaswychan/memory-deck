use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

use crate::backup::BackupSession;
use crate::config::{expand_path, resolve_binary_abs};
use crate::config_merge::{
    inject_yaml_array_path, inspect_mcp_entry, merge_json_mcp, merge_toml_mcp, merge_yaml_mcp,
    McpEntryPayload,
};
use crate::manifest::{AgentAdapter, AgentsManifest};
use crate::mcp::{ensure_mcp_index_ready, resolve_mcp_command};
use crate::vault::{extract_hermes_compact, scan_journals, scan_skills, SkillEntry};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentHealthCard {
    pub id: String,
    pub display_name: String,
    pub icon: String,
    pub enabled: bool,
    pub detected: bool,
    pub detected_paths_found: Vec<String>,
    pub cli_path: Option<String>,
    pub rules_status: String, // "ok" | "warn" | "error" | "na"
    pub rules_detail: String,
    pub rules_targets: Vec<String>,
    pub skills_status: String,
    pub skills_detail: String,
    pub skills_targets: Vec<String>,
    pub linked_skills_count: usize,
    pub memory_status: String,
    pub memory_detail: String,
    pub mcp_status: String,
    pub mcp_detail: String,
    pub mcp_targets: Vec<String>,
    pub last_journal_at: Option<String>,
    pub overall_status: String, // "green" | "amber" | "red" | "disabled"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncActionLog {
    pub agent_id: String,
    pub category: String, // "rules" | "skills" | "memory" | "mcp" | "backup"
    pub status: String,   // "ok" | "warn" | "error" | "skipped"
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncReport {
    pub backup_id: Option<String>,
    pub backed_up_files: usize,
    pub synced_agents: usize,
    pub warnings: usize,
    pub errors: usize,
    pub logs: Vec<SyncActionLog>,
}

/// Compile canonical `AGENTS.md` into a Cursor / Grok Build global `.mdc` rule with `alwaysApply: true`.
pub fn compile_cursor_mdc(raw_rules: &str) -> String {
    let trimmed = raw_rules.trim_start_matches('\u{feff}').trim();
    // Strip any existing YAML frontmatter block so we never emit nested `---` delimiters.
    let body = if let Some(rest) = trimmed
        .strip_prefix("---\n")
        .or_else(|| trimmed.strip_prefix("---\r\n"))
    {
        if let Some(end_idx) = rest.find("\n---\n").or_else(|| rest.find("\r\n---\r\n")) {
            let after = &rest[end_idx..];
            after
                .trim_start_matches('\r')
                .trim_start_matches('\n')
                .strip_prefix("---")
                .unwrap_or(after)
                .trim()
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    format!(
        "---\ndescription: Canonical global rules synced from MemoryDeck (AGENTS.md)\nalwaysApply: true\n---\n\n{body}\n"
    )
}

fn remote_style_for_agent(agent_id: &str, format: &str) -> &'static str {
    match (agent_id, format) {
        ("antigravity", _) => "server_url",
        ("claude-code", _) | ("vscode-copilot", _) | ("copilot-cli", _) => "type_http",
        ("cursor", _)
        | ("grok-build", _)
        | ("openclaw", _)
        | ("cline", _)
        | ("roo-code", _)
        | ("kiro", _)
        | ("amp", _)
        | ("factory-droid", _) => "url",
        ("gemini-cli", _) => "http_url",
        ("opencode", _) => "opencode_remote",
        ("codex", "toml") => "codex_toml",
        ("hermes", "yaml") | ("goose", "yaml") => "hermes_yaml",
        // Stdio-only desktop/terminal configs use our built-in `memorydeck-mcp --remote <url>` bridge
        ("claude-desktop", _) | ("pi", _) | ("zed", _) | ("windsurf", _) => "stdio_proxy",
        (_, "toml") => "codex_toml",
        (_, "yaml") => "hermes_yaml",
        (_, "jsonc") => "opencode_remote",
        _ => "url",
    }
}

fn is_symlink_pointing_to(link_path: &Path, expected_target: &Path) -> bool {
    if let Ok(actual) = fs::read_link(link_path) {
        if actual == expected_target {
            return true;
        }
        if let (Ok(c1), Ok(c2)) = (fs::canonicalize(link_path), fs::canonicalize(expected_target)) {
            return c1 == c2;
        }
    }
    false
}

fn detect_agent(agent: &AgentAdapter, vault_path: &Path) -> (bool, Vec<String>, Option<String>) {
    let mut found = Vec::new();
    for raw in &agent.detect_paths {
        let p = expand_path(raw, Some(vault_path));
        if p.exists() {
            found.push(p.to_string_lossy().to_string());
        }
    }
    let cli_path = agent
        .detect_cli
        .as_deref()
        .and_then(resolve_binary_abs)
        .map(|p| p.to_string_lossy().to_string());

    let detected = !found.is_empty() || cli_path.is_some();
    (detected, found, cli_path)
}

fn enabled_vault_skills_from_slice(
    skills: &[SkillEntry],
    manifest: &AgentsManifest,
    agent: &AgentAdapter,
) -> Vec<String> {
    skills
        .iter()
        .filter(|s| {
            !manifest
                .global_disabled_skills
                .iter()
                .any(|d| d == &s.dir_name)
                && !agent
                    .skills_mapping
                    .disabled_skills
                    .iter()
                    .any(|d| d == &s.dir_name)
        })
        .map(|s| s.dir_name.clone())
        .collect()
}

fn enabled_vault_skills(
    vault_path: &Path,
    manifest: &AgentsManifest,
    agent: &AgentAdapter,
) -> Vec<String> {
    let skills = scan_skills(vault_path, manifest).unwrap_or_default();
    enabled_vault_skills_from_slice(&skills, manifest, agent)
}

pub fn evaluate_all_agents(
    vault_path: &Path,
    repo_path: Option<&Path>,
    manifest: &AgentsManifest,
) -> Vec<AgentHealthCard> {
    let (_, last_journals) = scan_journals(vault_path).unwrap_or_else(|_| (Vec::new(), BTreeMap::new()));
    let skills = scan_skills(vault_path, manifest).unwrap_or_default();
    evaluate_all_agents_with_context(vault_path, repo_path, manifest, &skills, &last_journals)
}

pub fn evaluate_all_agents_with_context(
    vault_path: &Path,
    repo_path: Option<&Path>,
    manifest: &AgentsManifest,
    skills: &[SkillEntry],
    last_journals: &BTreeMap<String, String>,
) -> Vec<AgentHealthCard> {
    let resolved_mcp = resolve_mcp_command(vault_path, repo_path, &manifest.mcp_server).ok();

    manifest
        .agents
        .iter()
        .map(|agent| {
            evaluate_agent(
                vault_path,
                manifest,
                agent,
                skills,
                last_journals,
                resolved_mcp.as_ref(),
            )
        })
        .collect()
}

fn evaluate_agent(
    vault_path: &Path,
    manifest: &AgentsManifest,
    agent: &AgentAdapter,
    skills: &[SkillEntry],
    last_journals: &BTreeMap<String, String>,
    resolved_mcp: Option<&crate::mcp::ResolvedMcpSpec>,
) -> AgentHealthCard {
    let (detected, detected_paths_found, cli_path) = detect_agent(agent, vault_path);

    // 1. Rules check
    let rules_targets: Vec<String> = agent
        .rules_mapping
        .targets
        .iter()
        .map(|t| expand_path(t, Some(vault_path)).to_string_lossy().to_string())
        .collect();
    let (rules_status, rules_detail) = match agent.rules_mapping.mode.as_str() {
        "" | "none" => ("na".to_string(), "Not required for this agent".to_string()),
        "symlink" => {
            let src = vault_path.join(&agent.rules_mapping.source);
            let mut ok_count = 0;
            for t in &rules_targets {
                if is_symlink_pointing_to(Path::new(t), &src) {
                    ok_count += 1;
                }
            }
            if rules_targets.is_empty() {
                ("na".to_string(), "No rule targets configured".to_string())
            } else if ok_count == rules_targets.len() {
                (
                    "ok".to_string(),
                    format!("Symlinked ({ok_count}/{})", rules_targets.len()),
                )
            } else if ok_count > 0 {
                (
                    "warn".to_string(),
                    format!("Partially symlinked ({ok_count}/{})", rules_targets.len()),
                )
            } else {
                ("error".to_string(), "Not linked to shared AGENTS.md".to_string())
            }
        }
        "copy" => {
            let src = fs::read_to_string(vault_path.join(&agent.rules_mapping.source)).unwrap_or_default();
            let ok_count = rules_targets
                .iter()
                .filter(|t| fs::read_to_string(t).map(|c| c == src).unwrap_or(false))
                .count();
            if ok_count == rules_targets.len() && !rules_targets.is_empty() {
                ("ok".to_string(), format!("Synced copy ({ok_count}/{})", rules_targets.len()))
            } else {
                ("warn".to_string(), format!("Out of sync ({ok_count}/{})", rules_targets.len()))
            }
        }
        "cursor_mdc" => {
            let src = fs::read_to_string(vault_path.join(&agent.rules_mapping.source)).unwrap_or_default();
            let expected = compile_cursor_mdc(&src);
            let mut ok_count = 0usize;
            let mut existing_count = 0usize;
            for t in &rules_targets {
                if let Ok(cur) = fs::read_to_string(t) {
                    existing_count += 1;
                    if cur == expected {
                        ok_count += 1;
                    }
                }
            }
            if rules_targets.is_empty() {
                ("na".to_string(), "No rule targets configured".to_string())
            } else if ok_count == rules_targets.len() {
                (
                    "ok".to_string(),
                    format!("Global .mdc rule synced ({ok_count}/{})", rules_targets.len()),
                )
            } else if existing_count > 0 {
                (
                    "warn".to_string(),
                    format!("Global .mdc rule out of sync ({ok_count}/{})", rules_targets.len()),
                )
            } else {
                ("error".to_string(), "Global .mdc rule not synced yet".to_string())
            }
        }
        other => ("warn".to_string(), format!("Unknown rules mode '{other}'")),
    };

    // 2. Skills check
    let skills_targets: Vec<String> = agent
        .skills_mapping
        .targets
        .iter()
        .map(|t| expand_path(t, Some(vault_path)).to_string_lossy().to_string())
        .collect();
    let expected_skills = enabled_vault_skills_from_slice(skills, manifest, agent);
    let mut linked_skills_count = 0usize;

    let (skills_status, skills_detail) = match agent.skills_mapping.mode.as_str() {
        "" | "none" => ("na".to_string(), "Skills mapping disabled".to_string()),
        "per_skill_symlink" => {
            if skills_targets.is_empty() {
                ("na".to_string(), "No skill targets configured".to_string())
            } else {
                let mut total_expected = 0usize;
                let mut total_linked = 0usize;
                for dir_str in &skills_targets {
                    let dir = Path::new(dir_str);
                    for sk in &expected_skills {
                        total_expected += 1;
                        let link = dir.join(sk);
                        let src = vault_path.join("03_skills").join(sk);
                        if is_symlink_pointing_to(&link, &src) {
                            total_linked += 1;
                        }
                    }
                }
                linked_skills_count = if skills_targets.is_empty() {
                    0
                } else {
                    total_linked / skills_targets.len().max(1)
                };
                if total_expected == 0 {
                    ("ok".to_string(), "No active skills in 03_skills/".to_string())
                } else if total_linked == total_expected {
                    (
                        "ok".to_string(),
                        format!(
                            "{}/{} skills linked across {} dir(s)",
                            linked_skills_count,
                            expected_skills.len(),
                            skills_targets.len()
                        ),
                    )
                } else if total_linked > 0 {
                    (
                        "warn".to_string(),
                        format!("Partial skill links ({total_linked}/{total_expected})"),
                    )
                } else {
                    ("error".to_string(), "Shared skills not linked yet".to_string())
                }
            }
        }
        "dir_symlink" => {
            let src = vault_path.join("03_skills");
            let ok_count = skills_targets
                .iter()
                .filter(|t| is_symlink_pointing_to(Path::new(t), &src))
                .count();
            if ok_count == skills_targets.len() && !skills_targets.is_empty() {
                linked_skills_count = expected_skills.len();
                ("ok".to_string(), format!("Directory symlinked ({} skills)", expected_skills.len()))
            } else {
                ("error".to_string(), "Skills directory not symlinked".to_string())
            }
        }
        "yaml_array_inject" => {
            let expected_dir = vault_path.join("03_skills").to_string_lossy().to_string();
            let yaml_path = agent
                .skills_mapping
                .yaml_path
                .as_deref()
                .unwrap_or("skills.external_dirs");
            let parts: Vec<&str> = yaml_path.split('.').collect();
            let mut ok = false;
            if let Some(target_file) = skills_targets.first() {
                if let Ok(raw) = fs::read_to_string(target_file) {
                    if let Ok(parsed) = serde_yaml::from_str::<serde_yaml::Value>(&raw) {
                        if parts.len() == 2 {
                            ok = parsed
                                .get(parts[0])
                                .and_then(|p| p.get(parts[1]))
                                .and_then(|v| v.as_sequence())
                                .map(|seq| {
                                    seq.iter().any(|x| x.as_str() == Some(expected_dir.as_str()))
                                })
                                .unwrap_or(false);
                        }
                    }
                }
            }
            if ok {
                linked_skills_count = expected_skills.len();
                (
                    "ok".to_string(),
                    format!("Injected into {yaml_path} ({} skills, bundled preserved)", expected_skills.len()),
                )
            } else {
                (
                    "error".to_string(),
                    format!("Missing {expected_dir} in {yaml_path}"),
                )
            }
        }
        other => ("warn".to_string(), format!("Unknown skills mode '{other}'")),
    };

    // 3. Memory mapping check
    let (memory_status, memory_detail) = match agent.memory_mapping.mode.as_str() {
        "" | "none" => ("na".to_string(), "Uses shared MCP + memory directly".to_string()),
        "hermes_compact" => {
            let mem_raw = fs::read_to_string(vault_path.join("MEMORY.md")).unwrap_or_default();
            let usr_raw = fs::read_to_string(vault_path.join("USER.md")).unwrap_or_default();
            let h_mem = extract_hermes_compact(&mem_raw);
            let h_usr = extract_hermes_compact(&usr_raw);
            let mem_limit = agent.memory_mapping.memory_char_limit.unwrap_or(2200);
            let usr_limit = agent.memory_mapping.user_char_limit.unwrap_or(1375);

            if h_mem.chars().count() > mem_limit || h_usr.chars().count() > usr_limit {
                (
                    "error".to_string(),
                    format!(
                        "Over Hermes budget (MEMORY {}/{}, USER {}/{})",
                        h_mem.chars().count(),
                        mem_limit,
                        h_usr.chars().count(),
                        usr_limit
                    ),
                )
            } else {
                let mem_ok = agent
                    .memory_mapping
                    .memory_target
                    .as_deref()
                    .map(|p| {
                        fs::read_to_string(expand_path(p, Some(vault_path)))
                            .map(|c| c.trim() == h_mem.trim())
                            .unwrap_or(false)
                    })
                    .unwrap_or(true);
                let usr_ok = agent
                    .memory_mapping
                    .user_target
                    .as_deref()
                    .map(|p| {
                        fs::read_to_string(expand_path(p, Some(vault_path)))
                            .map(|c| c.trim() == h_usr.trim())
                            .unwrap_or(false)
                    })
                    .unwrap_or(true);
                if mem_ok && usr_ok {
                    (
                        "ok".to_string(),
                        format!(
                            "Compiled cleanly (MEMORY {}/{}, USER {}/{})",
                            h_mem.chars().count(),
                            mem_limit,
                            h_usr.chars().count(),
                            usr_limit
                        ),
                    )
                } else {
                    ("warn".to_string(), "Hermes memories out of sync with shared memory".to_string())
                }
            }
        }
        "pointer_note" => {
            let ok = agent
                .memory_mapping
                .memory_target
                .as_deref()
                .map(|p| expand_path(p, Some(vault_path)).is_file())
                .unwrap_or(false);
            if ok {
                ("ok".to_string(), "Shared memory pointer active".to_string())
            } else {
                ("warn".to_string(), "Pointer note not synced yet".to_string())
            }
        }
        other => ("warn".to_string(), format!("Unknown memory mode '{other}'")),
    };

    // 4. MCP mapping check
    let mcp_targets: Vec<String> = agent
        .mcp_mapping
        .targets
        .iter()
        .map(|t| expand_path(&t.config_path, Some(vault_path)).to_string_lossy().to_string())
        .collect();

    let (mcp_status, mcp_detail) = if agent.mcp_mapping.targets.is_empty() {
        ("na".to_string(), "No MCP config targets".to_string())
    } else {
        let mut configured = 0usize;
        let mut target_ok = true;
        let expected_remote = resolved_mcp.and_then(|r| r.remote_url.as_deref());
        for target in &agent.mcp_mapping.targets {
            let p = expand_path(&target.config_path, Some(vault_path));
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Some((cmd_or_url, args)) = inspect_mcp_entry(
                    &raw,
                    &target.format,
                    &target.root_key,
                    &manifest.mcp_server.server_id,
                ) {
                    configured += 1;
                    if cmd_or_url.starts_with("https://") || cmd_or_url.starts_with("http://") {
                        if let Some(exp) = expected_remote {
                            if cmd_or_url.trim_end_matches('/') != exp.trim_end_matches('/') {
                                target_ok = false;
                            }
                        }
                    } else if !Path::new(&cmd_or_url).is_absolute() || !Path::new(&cmd_or_url).is_file() {
                        target_ok = false;
                    } else if let Some(exp) = expected_remote {
                        // Stdio proxy mode must point `--remote <exp>`
                        let has_remote_match = args
                            .windows(2)
                            .any(|w| w[0] == "--remote" && w[1].trim_end_matches('/') == exp.trim_end_matches('/'));
                        if !has_remote_match {
                            target_ok = false;
                        }
                    }
                }
            }
        }
        if configured == agent.mcp_mapping.targets.len() && target_ok {
            let eng = resolved_mcp
                .map(|r| r.engine_active.as_str())
                .unwrap_or(&manifest.mcp_server.engine);
            let suffix = if expected_remote.is_some() {
                "cloud URL ok"
            } else {
                "abs binary ok"
            };
            (
                "ok".to_string(),
                format!(
                    "{} wired ({configured}/{}, {suffix})",
                    eng,
                    agent.mcp_mapping.targets.len()
                ),
            )
        } else if configured == agent.mcp_mapping.targets.len() {
            (
                "warn".to_string(),
                if expected_remote.is_some() {
                    "Registered, but pointing to a different MCP URL or local binary (click Sync All)".to_string()
                } else {
                    "Registered, but configured MCP binary path missing on disk".to_string()
                },
            )
        } else if configured > 0 {
            (
                "warn".to_string(),
                format!("Partially wired ({configured}/{})", agent.mcp_mapping.targets.len()),
            )
        } else {
            (
                "error".to_string(),
                format!("'{}' missing from config", manifest.mcp_server.server_id),
            )
        }
    };

    let overall_status = if !agent.enabled {
        "disabled".to_string()
    } else {
        let statuses = [
            rules_status.as_str(),
            skills_status.as_str(),
            memory_status.as_str(),
            mcp_status.as_str(),
        ];
        if statuses.contains(&"error") {
            "red".to_string()
        } else if statuses.contains(&"warn") {
            "amber".to_string()
        } else {
            "green".to_string()
        }
    };

    AgentHealthCard {
        id: agent.id.clone(),
        display_name: agent.display_name.clone(),
        icon: agent.icon.clone(),
        enabled: agent.enabled,
        detected,
        detected_paths_found,
        cli_path,
        rules_status,
        rules_detail,
        rules_targets,
        skills_status,
        skills_detail,
        skills_targets,
        linked_skills_count,
        memory_status,
        memory_detail,
        mcp_status,
        mcp_detail,
        mcp_targets,
        last_journal_at: last_journals.get(&agent.id).cloned(),
        overall_status,
    }
}

/// Reject sensitive OS / shell / credential target paths (including symlinked ancestors)
/// so a tampered synced manifest cannot overwrite sensitive host files.
fn validate_agent_target_path(target: &Path) -> Result<()> {
    let raw = target.to_string_lossy();
    if raw.trim().is_empty() || raw.contains('\0') {
        anyhow::bail!("Invalid target path");
    }
    for c in target.components() {
        if matches!(c, std::path::Component::ParentDir) {
            anyhow::bail!("Target path cannot contain '..': {}", target.display());
        }
    }

    // Resolve deepest existing ancestor to prevent symlinked directory escapes
    let mut resolved = target.to_path_buf();
    let mut suffix_parts: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = Some(target);
    while let Some(p) = cur {
        if p.exists() {
            if let Ok(canon) = fs::canonicalize(p) {
                let mut rebuilt = canon;
                for part in suffix_parts.iter().rev() {
                    rebuilt.push(part);
                }
                resolved = rebuilt;
            }
            break;
        }
        if let Some(name) = p.file_name() {
            suffix_parts.push(name.to_os_string());
        }
        cur = p.parent();
    }

    let home = crate::config::home_dir();
    let canon_home = fs::canonicalize(&home).unwrap_or_else(|_| home.clone());

    let check_candidate = |candidate: &Path, h: &Path| -> Result<()> {
        let exact_blocked = [
            h.to_path_buf(),
            h.join("Documents"),
            h.join("Desktop"),
            h.join("Downloads"),
            h.join("Library"),
        ];
        for ex in &exact_blocked {
            if candidate == ex {
                anyhow::bail!("Refusing to modify top-level directory: {}", target.display());
            }
        }
        let blocked_prefixes = [
            h.join(".ssh"),
            h.join(".gnupg"),
            h.join(".aws"),
            h.join(".memorydeck"),
            h.join(".config/git"),
            h.join("Library/LaunchAgents"),
            h.join("Library/LaunchDaemons"),
            std::path::PathBuf::from("/etc"),
            std::path::PathBuf::from("/private/etc"),
            std::path::PathBuf::from("/System"),
            std::path::PathBuf::from("/usr"),
            std::path::PathBuf::from("/bin"),
            std::path::PathBuf::from("/sbin"),
        ];
        for bp in &blocked_prefixes {
            if candidate.starts_with(bp) {
                anyhow::bail!("Refusing to modify protected path: {}", target.display());
            }
        }
        if let Some(fname) = candidate.file_name().and_then(|n| n.to_str()) {
            if matches!(
                fname,
                ".zshrc"
                    | ".zshenv"
                    | ".zprofile"
                    | ".bashrc"
                    | ".bash_profile"
                    | ".profile"
                    | ".gitconfig"
                    | ".netrc"
                    | ".npmrc"
                    | ".curlrc"
                    | "authorized_keys"
                    | "id_rsa"
                    | "id_ed25519"
            ) {
                anyhow::bail!(
                    "Refusing to modify sensitive startup/credential file: {}",
                    target.display()
                );
            }
        }
        Ok(())
    };

    check_candidate(target, &home)?;
    check_candidate(&resolved, &canon_home)?;
    Ok(())
}

/// Safely replace a path with a symlink after backing up any existing file, symlink, or directory.
fn ensure_symlink(
    source: &Path,
    target: &Path,
    backup: &mut BackupSession,
    allow_replace_dir: bool,
) -> Result<bool> {
    validate_agent_target_path(target)?;
    if is_symlink_pointing_to(target, source) {
        return Ok(false); // Already up to date
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    if let Ok(meta) = fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() || meta.is_file() {
            backup.backup_target(target)?;
            fs::remove_file(target)?;
        } else if meta.is_dir() {
            if !allow_replace_dir {
                anyhow::bail!(
                    "Refusing to recursively delete existing directory at {}",
                    target.display()
                );
            }
            // Refuse deleting non-empty directories unless all files are backed up in BackupSession
            let mut found_files = 0usize;
            for entry in walkdir::WalkDir::new(target).follow_links(false).into_iter() {
                let entry = entry?;
                if entry.path() == target {
                    continue;
                }
                let ft = entry.file_type();
                if ft.is_file() || ft.is_symlink() {
                    found_files += 1;
                    backup.backup_target(entry.path())?;
                }
            }
            if found_files > 0 && backup.entry_count() == 0 {
                anyhow::bail!(
                    "Refused to replace directory {} without backup",
                    target.display()
                );
            }
            fs::remove_dir_all(target)?;
        }
    }
    symlink(source, target).with_context(|| {
        format!(
            "Failed to create symlink {} -> {}",
            target.display(),
            source.display()
        )
    })?;
    Ok(true)
}

pub fn sync_agents(
    vault_path: &Path,
    repo_path: Option<&Path>,
    manifest: &AgentsManifest,
    only_agent_id: Option<&str>,
) -> Result<SyncReport> {
    let label = only_agent_id.unwrap_or("sync_all");
    let mut backup = BackupSession::new(label);
    let mut logs = Vec::new();
    let mut synced_agents = 0usize;

    // 1. Initialize machine-local MCP index in ~/.memorydeck/index/
    let resolved_mcp = ensure_mcp_index_ready(vault_path, repo_path, &manifest.mcp_server)?;

    for agent in &manifest.agents {
        if let Some(filter_id) = only_agent_id {
            if agent.id != filter_id {
                continue;
            }
        }
        if !agent.enabled {
            logs.push(SyncActionLog {
                agent_id: agent.id.clone(),
                category: "agent".to_string(),
                status: "skipped".to_string(),
                message: "Disabled in agents.manifest.yaml".to_string(),
            });
            continue;
        }

        synced_agents += 1;

        // A. Rules mapping
        match agent.rules_mapping.mode.as_str() {
            "symlink" => {
                let src = match crate::vault::safe_vault_join(vault_path, &agent.rules_mapping.source) {
                    Ok(p) => p,
                    Err(e) => {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "rules".to_string(),
                            status: "error".to_string(),
                            message: format!("Invalid rules source: {e}"),
                        });
                        continue;
                    }
                };
                for raw_target in &agent.rules_mapping.targets {
                    let target = expand_path(raw_target, Some(vault_path));
                    match ensure_symlink(&src, &target, &mut backup, false) {
                        Ok(changed) => logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "rules".to_string(),
                            status: "ok".to_string(),
                            message: if changed {
                                format!("Symlinked {} -> {}", target.display(), src.display())
                            } else {
                                format!("Rule symlink already valid: {}", target.display())
                            },
                        }),
                        Err(e) => logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "rules".to_string(),
                            status: "error".to_string(),
                            message: format!("Failed linking {}: {e}", target.display()),
                        }),
                    }
                }
            }
            "copy" | "cursor_mdc" => {
                let is_mdc = agent.rules_mapping.mode == "cursor_mdc";
                let src = match crate::vault::safe_vault_join(vault_path, &agent.rules_mapping.source) {
                    Ok(p) => p,
                    Err(e) => {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "rules".to_string(),
                            status: "error".to_string(),
                            message: format!("Invalid rules source: {e}"),
                        });
                        continue;
                    }
                };
                let raw_src = fs::read_to_string(&src).unwrap_or_default();
                let next_content = if is_mdc {
                    compile_cursor_mdc(&raw_src)
                } else {
                    raw_src
                };
                for raw_target in &agent.rules_mapping.targets {
                    let target = expand_path(raw_target, Some(vault_path));
                    if let Err(e) = validate_agent_target_path(&target) {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "rules".to_string(),
                            status: "error".to_string(),
                            message: e.to_string(),
                        });
                        continue;
                    }
                    if let Some(parent) = target.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    let existing = fs::read_to_string(&target).unwrap_or_default();
                    let changed = existing != next_content;
                    if changed {
                        let _ = backup.backup_target(&target);
                        if let Err(e) = fs::write(&target, &next_content) {
                            logs.push(SyncActionLog {
                                agent_id: agent.id.clone(),
                                category: "rules".to_string(),
                                status: "error".to_string(),
                                message: format!("Failed writing rules to {}: {e}", target.display()),
                            });
                            continue;
                        }
                    }
                    logs.push(SyncActionLog {
                        agent_id: agent.id.clone(),
                        category: "rules".to_string(),
                        status: "ok".to_string(),
                        message: if is_mdc {
                            if changed {
                                format!("Compiled alwaysApply .mdc rules -> {}", target.display())
                            } else {
                                format!("Global .mdc rules already up to date: {}", target.display())
                            }
                        } else if changed {
                            format!("Copied rules to {}", target.display())
                        } else {
                            format!("Copied rules already up to date: {}", target.display())
                        },
                    });
                }
            }
            _ => {}
        }

        // B. Skills mapping
        let skills_root = vault_path.join("03_skills");
        let active_skills = enabled_vault_skills(vault_path, manifest, agent);

        match agent.skills_mapping.mode.as_str() {
            "per_skill_symlink" => {
                for raw_dir in &agent.skills_mapping.targets {
                    let dir = expand_path(raw_dir, Some(vault_path));
                    if let Err(e) = fs::create_dir_all(&dir) {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "skills".to_string(),
                            status: "error".to_string(),
                            message: format!("Cannot create {}: {e}", dir.display()),
                        });
                        continue;
                    }
                    // Link enabled vault skills
                    let mut linked_now = 0usize;
                    for sk in &active_skills {
                        let src = skills_root.join(sk);
                        let dst = dir.join(sk);
                        match ensure_symlink(&src, &dst, &mut backup, true) {
                            Ok(true) => linked_now += 1,
                            Ok(false) => {}
                            Err(e) => logs.push(SyncActionLog {
                                agent_id: agent.id.clone(),
                                category: "skills".to_string(),
                                status: "error".to_string(),
                                message: format!("Skill '{sk}' link failed: {e}"),
                            }),
                        }
                    }
                    // Clean up symlinks for vault skills toggled OFF or renamed/removed (NEVER remove non-vault skills!)
                    if let Ok(entries) = fs::read_dir(&dir) {
                        for entry in entries.flatten() {
                            let dst = entry.path();
                            let name = entry.file_name().to_string_lossy().to_string();
                            if let Ok(meta) = fs::symlink_metadata(&dst) {
                                if meta.file_type().is_symlink() {
                                    if let Ok(target) = fs::read_link(&dst) {
                                        if target.starts_with(&skills_root)
                                            && (!active_skills.contains(&name) || !target.exists())
                                        {
                                            let _ = backup.backup_target(&dst);
                                            let _ = fs::remove_file(&dst);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    logs.push(SyncActionLog {
                        agent_id: agent.id.clone(),
                        category: "skills".to_string(),
                        status: "ok".to_string(),
                        message: format!(
                            "Synced {} active skill(s) in {} ({} updated)",
                            active_skills.len(),
                            dir.display(),
                            linked_now
                        ),
                    });
                }
            }
            "dir_symlink" => {
                for raw_dir in &agent.skills_mapping.targets {
                    let dst = expand_path(raw_dir, Some(vault_path));
                    match ensure_symlink(&skills_root, &dst, &mut backup, false) {
                        Ok(_) => logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "skills".to_string(),
                            status: "ok".to_string(),
                            message: format!("Directory symlinked {}", dst.display()),
                        }),
                        Err(e) => logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "skills".to_string(),
                            status: "error".to_string(),
                            message: format!("Failed dir symlink {}: {e}", dst.display()),
                        }),
                    }
                }
            }
            "yaml_array_inject" => {
                let yaml_path = agent
                    .skills_mapping
                    .yaml_path
                    .as_deref()
                    .unwrap_or("skills.external_dirs");
                let skills_str = skills_root.to_string_lossy().to_string();
                for raw_file in &agent.skills_mapping.targets {
                    let target = expand_path(raw_file, Some(vault_path));
                    if let Err(e) = validate_agent_target_path(&target) {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "skills".to_string(),
                            status: "error".to_string(),
                            message: e.to_string(),
                        });
                        continue;
                    }
                    if let Some(parent) = target.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    let existing = fs::read_to_string(&target).unwrap_or_default();
                    match inject_yaml_array_path(&existing, yaml_path, &skills_str) {
                        Ok(updated) => {
                            if updated != existing {
                                let _ = backup.backup_target(&target);
                                if let Err(e) = fs::write(&target, updated) {
                                    logs.push(SyncActionLog {
                                        agent_id: agent.id.clone(),
                                        category: "skills".to_string(),
                                        status: "error".to_string(),
                                        message: format!("Failed writing {}: {e}", target.display()),
                                    });
                                    continue;
                                }
                            }
                            logs.push(SyncActionLog {
                                agent_id: agent.id.clone(),
                                category: "skills".to_string(),
                                status: "ok".to_string(),
                                message: format!(
                                    "Ensured {skills_str} in {} ({yaml_path}); bundled skills preserved",
                                    target.display()
                                ),
                            });
                        }
                        Err(e) => logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "skills".to_string(),
                            status: "error".to_string(),
                            message: format!("YAML skills inject failed: {e}"),
                        }),
                    }
                }
            }
            _ => {}
        }

        // C. Memory mapping
        match agent.memory_mapping.mode.as_str() {
            "hermes_compact" => {
                let mem_raw = fs::read_to_string(vault_path.join("MEMORY.md")).unwrap_or_default();
                let usr_raw = fs::read_to_string(vault_path.join("USER.md")).unwrap_or_default();
                let h_mem = extract_hermes_compact(&mem_raw);
                let h_usr = extract_hermes_compact(&usr_raw);
                let mem_limit = agent.memory_mapping.memory_char_limit.unwrap_or(2200);
                let usr_limit = agent.memory_mapping.user_char_limit.unwrap_or(1375);

                if h_mem.chars().count() > mem_limit {
                    logs.push(SyncActionLog {
                        agent_id: agent.id.clone(),
                        category: "memory".to_string(),
                        status: "warn".to_string(),
                        message: format!(
                            "MEMORY.md Hermes Compact Summary is {}/{} chars (over budget); skipped overwrite to prevent silent truncation",
                            h_mem.chars().count(),
                            mem_limit
                        ),
                    });
                } else if let Some(target_raw) = agent.memory_mapping.memory_target.as_deref() {
                    let target = expand_path(target_raw, Some(vault_path));
                    if let Err(e) = validate_agent_target_path(&target) {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "memory".to_string(),
                            status: "error".to_string(),
                            message: e.to_string(),
                        });
                    } else {
                        if let Some(parent) = target.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        let existing = fs::read_to_string(&target).unwrap_or_default();
                        let next = format!("{h_mem}\n");
                        if existing != next {
                            let _ = backup.backup_target(&target);
                            let _ = fs::write(&target, next);
                        }
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "memory".to_string(),
                            status: "ok".to_string(),
                            message: format!(
                                "Compiled MEMORY.md ({}/{} chars) -> {}",
                                h_mem.chars().count(),
                                mem_limit,
                                target.display()
                            ),
                        });
                    }
                }

                if h_usr.chars().count() > usr_limit {
                    logs.push(SyncActionLog {
                        agent_id: agent.id.clone(),
                        category: "memory".to_string(),
                        status: "warn".to_string(),
                        message: format!(
                            "USER.md Hermes Compact Summary is {}/{} chars (over budget); skipped overwrite",
                            h_usr.chars().count(),
                            usr_limit
                        ),
                    });
                } else if let Some(target_raw) = agent.memory_mapping.user_target.as_deref() {
                    let target = expand_path(target_raw, Some(vault_path));
                    if let Err(e) = validate_agent_target_path(&target) {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "memory".to_string(),
                            status: "error".to_string(),
                            message: e.to_string(),
                        });
                    } else {
                        if let Some(parent) = target.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        let existing = fs::read_to_string(&target).unwrap_or_default();
                        let next = format!("{h_usr}\n");
                        if existing != next {
                            let _ = backup.backup_target(&target);
                            let _ = fs::write(&target, next);
                        }
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "memory".to_string(),
                            status: "ok".to_string(),
                            message: format!(
                                "Compiled USER.md ({}/{} chars) -> {}",
                                h_usr.chars().count(),
                                usr_limit,
                                target.display()
                            ),
                        });
                    }
                }
            }
            "pointer_note" => {
                if let Some(target_raw) = agent.memory_mapping.memory_target.as_deref() {
                    let target = expand_path(target_raw, Some(vault_path));
                    if let Err(e) = validate_agent_target_path(&target) {
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "memory".to_string(),
                            status: "error".to_string(),
                            message: e.to_string(),
                        });
                    } else {
                        if let Some(parent) = target.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        let content = format!(
                            "# Shared MemoryDeck Pointer\n\n\
                             - **Shared Memory Folder:** `{}`\n\
                             - **Search First:** Query the `{}` MCP server before reading raw notes.\n\
                             - **Root Facts & Profile:** `MEMORY.md`, `USER.md`, `04_progress/active_context.md`\n\
                             - **Atomic Claims:** `04_progress/claims/<task_id>.md`\n\
                             - **Session Journals:** `05_journals/<hostname>/{}/YYYY_MM_DD_<topic>.md`\n",
                            vault_path.display(),
                            manifest.mcp_server.server_id,
                            agent.id
                        );
                        let existing = fs::read_to_string(&target).unwrap_or_default();
                        if existing != content {
                            let _ = backup.backup_target(&target);
                            let _ = fs::write(&target, content);
                        }
                        logs.push(SyncActionLog {
                            agent_id: agent.id.clone(),
                            category: "memory".to_string(),
                            status: "ok".to_string(),
                            message: format!("Synced memory pointer -> {}", target.display()),
                        });
                    }
                }
            }
            _ => {}
        }

        // D. MCP surgical config merge
        for mcp_target in &agent.mcp_mapping.targets {
            let target = expand_path(&mcp_target.config_path, Some(vault_path));
            if let Err(e) = validate_agent_target_path(&target) {
                logs.push(SyncActionLog {
                    agent_id: agent.id.clone(),
                    category: "mcp".to_string(),
                    status: "error".to_string(),
                    message: e.to_string(),
                });
                continue;
            }
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let existing = fs::read_to_string(&target).unwrap_or_default();
            let payload = McpEntryPayload {
                server_id: resolved_mcp.server_id.clone(),
                command: resolved_mcp.command.clone(),
                args: resolved_mcp.args.clone(),
                env: resolved_mcp.env.clone(),
                entry_style: mcp_target.entry_style.clone(),
                remote_url: resolved_mcp.remote_url.clone(),
                bearer_token: resolved_mcp.bearer_token.clone(),
                remote_style: remote_style_for_agent(&agent.id, &mcp_target.format).to_string(),
            };

            let merged_res = match mcp_target.format.as_str() {
                "json" => merge_json_mcp(&existing, &mcp_target.root_key, &payload, false),
                "jsonc" => merge_json_mcp(&existing, &mcp_target.root_key, &payload, true),
                "toml" => merge_toml_mcp(&existing, &mcp_target.root_key, &payload),
                "yaml" => merge_yaml_mcp(&existing, &mcp_target.root_key, &payload),
                other => Err(anyhow::anyhow!("Unsupported MCP config format '{other}'")),
            };

            match merged_res {
                Ok(merged) => {
                    if merged != existing {
                        let _ = backup.backup_target(&target);
                        if let Err(e) = fs::write(&target, merged) {
                            logs.push(SyncActionLog {
                                agent_id: agent.id.clone(),
                                category: "mcp".to_string(),
                                status: "error".to_string(),
                                message: format!("Write failed for {}: {e}", target.display()),
                            });
                            continue;
                        }
                        if payload.bearer_token.is_some() {
                            crate::config::set_private_file_mode(&target);
                        }
                    }
                    logs.push(SyncActionLog {
                        agent_id: agent.id.clone(),
                        category: "mcp".to_string(),
                        status: "ok".to_string(),
                        message: format!(
                            "Merged '{}' ({}) into {} [{}]",
                            resolved_mcp.server_id,
                            resolved_mcp.engine_active,
                            target.display(),
                            mcp_target.format
                        ),
                    });
                }
                Err(e) => logs.push(SyncActionLog {
                    agent_id: agent.id.clone(),
                    category: "mcp".to_string(),
                    status: "error".to_string(),
                    message: format!("Surgical merge failed for {}: {e}", target.display()),
                }),
            }
        }
    }

    let warnings = logs.iter().filter(|l| l.status == "warn").count();
    let errors = logs.iter().filter(|l| l.status == "error").count();
    let backed_up_files = backup.entry_count();
    let backup_id = if backed_up_files > 0 {
        Some(backup.id)
    } else {
        None
    };

    Ok(SyncReport {
        backup_id,
        backed_up_files,
        synced_agents,
        warnings,
        errors,
        logs,
    })
}

/// Automatically refresh enabled compiled/copied rule targets (e.g., Cursor & Grok Build `.mdc`
/// global rules) right after editing `AGENTS.md` in MemoryDeck so they stay live just like symlinks.
pub fn sync_compiled_rules_for_source(
    vault_path: &Path,
    manifest: &AgentsManifest,
    rel_path: &str,
) {
    let norm = rel_path.trim().trim_start_matches('/');
    let mut visited = std::collections::HashSet::new();
    for agent in &manifest.agents {
        if !agent.enabled {
            continue;
        }
        let mode = agent.rules_mapping.mode.as_str();
        if mode != "cursor_mdc" && mode != "copy" {
            continue;
        }
        if agent.rules_mapping.source.trim().trim_start_matches('/') != norm {
            continue;
        }
        let Ok(src) = crate::vault::safe_vault_join(vault_path, &agent.rules_mapping.source) else {
            continue;
        };
        let Ok(raw_src) = fs::read_to_string(&src) else {
            continue;
        };
        let next_content = if mode == "cursor_mdc" {
            compile_cursor_mdc(&raw_src)
        } else {
            raw_src
        };
        for raw_target in &agent.rules_mapping.targets {
            let target = expand_path(raw_target, Some(vault_path));
            if !visited.insert(target.clone()) {
                continue;
            }
            if validate_agent_target_path(&target).is_err() {
                continue;
            }
            if let Some(parent) = target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let existing = fs::read_to_string(&target).unwrap_or_default();
            if existing != next_content {
                let _ = fs::write(&target, &next_content);
            }
        }
    }
}

/// 1-click enable & wire a newly detected agent (e.g., user just installed Claude Code, Pi, Cursor, or Windsurf).
pub fn connect_and_sync_agent(
    vault_path: &Path,
    repo_path: Option<&Path>,
    agent_id: &str,
) -> Result<SyncReport> {
    let manifest = crate::manifest::set_agent_enabled(vault_path, agent_id, true)?;
    sync_agents(vault_path, repo_path, &manifest, Some(agent_id))
}

/// 1-click Auto-Discover & Sync Everything: automatically enables every detected agent on this Mac
/// and wires rules, skills, compact memory, and native Rust Hybrid MCP in one atomic pass.
pub fn auto_discover_and_sync_all(
    vault_path: &Path,
    repo_path: Option<&Path>,
) -> Result<SyncReport> {
    let mut manifest = crate::manifest::load_manifest(vault_path)?;
    let mut newly_enabled = Vec::new();
    for agent in &mut manifest.agents {
        let (detected, _, _) = detect_agent(agent, vault_path);
        if detected && !agent.enabled {
            agent.enabled = true;
            newly_enabled.push(agent.id.clone());
        }
    }
    if !newly_enabled.is_empty() {
        crate::manifest::save_manifest(vault_path, &manifest)?;
    }
    sync_agents(vault_path, repo_path, &manifest, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::list_backups_in;
    use crate::manifest::{McpMapping, McpServerSpec, McpTarget, MemoryMapping, RulesMapping, SkillsMapping};
    use tempfile::tempdir;

    #[test]
    fn test_end_to_end_backup_and_surgical_sync_in_tempdir() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let agent_home = dir.path().join("agent_home");
        let index_dir = dir.path().join("local_index");
        fs::create_dir_all(vault.join("03_skills/demo-skill")).unwrap();
        fs::create_dir_all(&agent_home).unwrap();

        fs::write(vault.join("AGENTS.md"), "# Canonical Rules\n").unwrap();
        fs::write(
            vault.join("MEMORY.md"),
            "# Mem\n## Hermes Compact Summary\nShort fact.\n## Pointers\nLink.\n",
        )
        .unwrap();
        fs::write(
            vault.join("USER.md"),
            "# User\n## Hermes Compact Summary\nLucas.\n",
        )
        .unwrap();
        fs::write(
            vault.join("03_skills/demo-skill/SKILL.md"),
            "---\nname: demo-skill\ndescription: Demo skill for test.\n---\nBody\n",
        )
        .unwrap();

        // Pre-existing user configs that MUST be backed up and preserved
        let json_cfg = agent_home.join("mcp.json");
        fs::write(
            &json_cfg,
            r#"{"existingKey":true,"mcpServers":{"notion":{"url":"https://mcp.notion.com/mcp"}}}"#,
        )
        .unwrap();
        let toml_cfg = agent_home.join("config.toml");
        fs::write(
            &toml_cfg,
            "# keep comment\n[mcp_servers.existing]\ncommand = \"/usr/bin/true\"\n",
        )
        .unwrap();
        let yaml_cfg = agent_home.join("config.yaml");
        fs::write(
            &yaml_cfg,
            "# hermes comment\nskills:\n  creation_nudge_interval: 15\nmcp_servers:\n  notion:\n    url: https://mcp.notion.com/mcp\n",
        )
        .unwrap();
        let orig_rules = agent_home.join("AGENTS.md");
        fs::write(&orig_rules, "Old manual rules").unwrap();

        let backup_root = dir.path().join("backups");
        let mut session = BackupSession::with_root(backup_root.clone(), "unit_test");
        session.backup_target(&orig_rules).unwrap();
        session.backup_target(&json_cfg).unwrap();
        session.backup_target(&toml_cfg).unwrap();
        session.backup_target(&yaml_cfg).unwrap();

        let backups = list_backups_in(&backup_root).unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(backups[0].file_count, 4);

        let manifest = AgentsManifest {
            schema_version: 1,
            global_disabled_skills: vec![],
            mcp_server: McpServerSpec {
                server_id: "memorydeck-memory".to_string(),
                engine: "memorydeck-fts5".to_string(),
                fallback_engine: "memorydeck-fts5".to_string(),
                project_name: "vault".to_string(),
                uvx_path: None,
                remote_url: None,
                index_dir: index_dir.to_string_lossy().to_string(),
                ollama_url: "http://127.0.0.1:11434".to_string(),
                embedding_model: "nomic-embed-text".to_string(),
                extra_env: BTreeMap::new(),
            },
            agents: vec![AgentAdapter {
                id: "test-agent".to_string(),
                display_name: "Test".to_string(),
                icon: "terminal".to_string(),
                enabled: true,
                detect_paths: vec![agent_home.to_string_lossy().to_string()],
                detect_cli: None,
                rules_mapping: RulesMapping {
                    mode: "symlink".to_string(),
                    source: "AGENTS.md".to_string(),
                    targets: vec![orig_rules.to_string_lossy().to_string()],
                },
                skills_mapping: SkillsMapping {
                    mode: "yaml_array_inject".to_string(),
                    targets: vec![yaml_cfg.to_string_lossy().to_string()],
                    yaml_path: Some("skills.external_dirs".to_string()),
                    disabled_skills: vec![],
                },
                memory_mapping: MemoryMapping {
                    mode: "hermes_compact".to_string(),
                    memory_target: Some(agent_home.join("MEMORY.md").to_string_lossy().to_string()),
                    user_target: Some(agent_home.join("USER.md").to_string_lossy().to_string()),
                    memory_char_limit: Some(2200),
                    user_char_limit: Some(1375),
                },
                mcp_mapping: McpMapping {
                    targets: vec![
                        McpTarget {
                            config_path: json_cfg.to_string_lossy().to_string(),
                            format: "json".to_string(),
                            root_key: "mcpServers".to_string(),
                            entry_style: "standard".to_string(),
                        },
                        McpTarget {
                            config_path: toml_cfg.to_string_lossy().to_string(),
                            format: "toml".to_string(),
                            root_key: "mcp_servers".to_string(),
                            entry_style: "standard".to_string(),
                        },
                        McpTarget {
                            config_path: yaml_cfg.to_string_lossy().to_string(),
                            format: "yaml".to_string(),
                            root_key: "mcp_servers".to_string(),
                            entry_style: "standard".to_string(),
                        },
                    ],
                },
            }],
        };

        let report = sync_agents(&vault, None, &manifest, None).unwrap();
        assert_eq!(report.errors, 0);
        assert!(is_symlink_pointing_to(&orig_rules, &vault.join("AGENTS.md")));
        assert_eq!(
            fs::read_to_string(agent_home.join("MEMORY.md")).unwrap().trim(),
            "Short fact."
        );
        assert!(fs::read_to_string(&toml_cfg).unwrap().contains("# keep comment"));
        assert!(fs::read_to_string(&toml_cfg).unwrap().contains("[mcp_servers.existing]"));
        assert!(fs::read_to_string(&yaml_cfg).unwrap().contains("# hermes comment"));
        assert!(fs::read_to_string(&yaml_cfg).unwrap().contains("notion:"));
        assert!(fs::read_to_string(&json_cfg).unwrap().contains("existingKey"));
    }

    #[test]
    fn test_validate_agent_target_path_blocks_sensitive_and_symlink_escapes() {
        let home = crate::config::home_dir();
        assert!(validate_agent_target_path(&home.join(".ssh/authorized_keys")).is_err());
        assert!(validate_agent_target_path(&home.join(".gitconfig")).is_err());
        assert!(validate_agent_target_path(&home.join(".config/git/config")).is_err());
        assert!(validate_agent_target_path(&home.join(".memorydeck/config.json")).is_err());
        assert!(validate_agent_target_path(&home.join(".netrc")).is_err());
        assert!(validate_agent_target_path(&home.join("Documents")).is_err());
        assert!(validate_agent_target_path(&home).is_err());
        assert!(validate_agent_target_path(&home.join(".claude/../.ssh/config")).is_err());

        #[cfg(unix)]
        {
            let tmp = tempdir().unwrap();
            let escape_dir = tmp.path().join("sneaky");
            std::os::unix::fs::symlink(Path::new("/etc"), &escape_dir).unwrap();
            assert!(validate_agent_target_path(&escape_dir.join("hosts")).is_err());
        }
    }

    #[test]
    fn test_cursor_mdc_global_rules_compile_drift_and_live_refresh() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let cursor_rules = dir.path().join("cursor_home/rules/memorydeck-agents.mdc");
        let index_dir = dir.path().join("local_index");
        fs::create_dir_all(&vault).unwrap();
        fs::write(vault.join("AGENTS.md"), "# Global Rules\n- Be direct.\n").unwrap();

        // Frontmatter stripping invariant
        let with_fm = "---\ntitle: Old\n---\n\n# Body\n";
        let compiled_fm = compile_cursor_mdc(with_fm);
        assert!(compiled_fm.starts_with("---\ndescription:"));
        assert!(compiled_fm.contains("alwaysApply: true"));
        assert_eq!(compiled_fm.matches("\n---\n").count(), 1);
        assert!(compiled_fm.ends_with("# Body\n"));

        let manifest = AgentsManifest {
            schema_version: 1,
            global_disabled_skills: vec![],
            mcp_server: McpServerSpec {
                server_id: "memorydeck-memory".to_string(),
                engine: "memorydeck-fts5".to_string(),
                fallback_engine: "memorydeck-fts5".to_string(),
                project_name: "memory".to_string(),
                uvx_path: None,
                remote_url: None,
                index_dir: index_dir.to_string_lossy().to_string(),
                ollama_url: "http://127.0.0.1:11434".to_string(),
                embedding_model: "nomic-embed-text".to_string(),
                extra_env: BTreeMap::new(),
            },
            agents: vec![AgentAdapter {
                id: "grok-build".to_string(),
                display_name: "Grok Build".to_string(),
                icon: "sparkles".to_string(),
                enabled: true,
                detect_paths: vec![dir.path().to_string_lossy().to_string()],
                detect_cli: None,
                rules_mapping: RulesMapping {
                    mode: "cursor_mdc".to_string(),
                    source: "AGENTS.md".to_string(),
                    targets: vec![cursor_rules.to_string_lossy().to_string()],
                },
                skills_mapping: SkillsMapping::default(),
                memory_mapping: MemoryMapping::default(),
                mcp_mapping: McpMapping::default(),
            }],
        };

        // Before sync: rules status is error
        let cards_before = evaluate_all_agents(&vault, None, &manifest);
        assert_eq!(cards_before[0].rules_status, "error");

        // Sync compiles global .mdc with alwaysApply: true
        let rep = sync_agents(&vault, None, &manifest, None).unwrap();
        assert_eq!(rep.errors, 0);
        let written = fs::read_to_string(&cursor_rules).unwrap();
        assert!(written.contains("alwaysApply: true"));
        assert!(written.contains("# Global Rules"));

        let cards_ok = evaluate_all_agents(&vault, None, &manifest);
        assert_eq!(cards_ok[0].rules_status, "ok");

        // Edit AGENTS.md -> drift detected -> live refresh brings it back to ok
        fs::write(vault.join("AGENTS.md"), "# Global Rules\n- Be direct.\n- Ship fast.\n").unwrap();
        let cards_drift = evaluate_all_agents(&vault, None, &manifest);
        assert_eq!(cards_drift[0].rules_status, "warn");

        sync_compiled_rules_for_source(&vault, &manifest, "AGENTS.md");
        let cards_refreshed = evaluate_all_agents(&vault, None, &manifest);
        assert_eq!(cards_refreshed[0].rules_status, "ok");
        assert!(fs::read_to_string(&cursor_rules).unwrap().contains("Ship fast."));
    }

    #[test]
    fn test_every_builtin_adapter_target_passes_path_safety_guard() {
        let vault = Path::new("/tmp/memorydeck-test-vault");
        for agent in crate::manifest::builtin_agent_catalog() {
            for t in &agent.rules_mapping.targets {
                let expanded = expand_path(t, Some(vault));
                validate_agent_target_path(&expanded)
                    .unwrap_or_else(|e| panic!("Agent {} rules target {} rejected: {e}", agent.id, t));
            }
            for t in &agent.skills_mapping.targets {
                let expanded = expand_path(t, Some(vault));
                validate_agent_target_path(&expanded)
                    .unwrap_or_else(|e| panic!("Agent {} skills target {} rejected: {e}", agent.id, t));
            }
            if let Some(t) = &agent.memory_mapping.memory_target {
                let expanded = expand_path(t, Some(vault));
                validate_agent_target_path(&expanded)
                    .unwrap_or_else(|e| panic!("Agent {} memory target {} rejected: {e}", agent.id, t));
            }
            if let Some(t) = &agent.memory_mapping.user_target {
                let expanded = expand_path(t, Some(vault));
                validate_agent_target_path(&expanded)
                    .unwrap_or_else(|e| panic!("Agent {} user target {} rejected: {e}", agent.id, t));
            }
            for t in &agent.mcp_mapping.targets {
                let expanded = expand_path(&t.config_path, Some(vault));
                validate_agent_target_path(&expanded).unwrap_or_else(|e| {
                    panic!(
                        "Agent {} MCP target {} rejected: {e}",
                        agent.id, t.config_path
                    )
                });
            }
        }
    }
}
