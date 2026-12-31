use anyhow::{Context, Result};
use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use walkdir::WalkDir;

use crate::manifest::AgentsManifest;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BudgetMetrics {
    pub agents_md_lines: usize,
    pub agents_md_chars: usize,
    pub agents_md_tokens_est: usize,
    pub agents_md_line_limit: usize,
    pub agents_md_token_limit: usize,
    pub mcp_schema_tokens_est: usize,
    pub total_per_turn_tokens_est: usize,
    pub baseline_verbose_per_turn_tokens: usize,
    pub tokens_saved_per_100_turns: usize,
    pub memory_md_chars: usize,
    pub memory_md_tokens_est: usize,
    pub hermes_memory_chars: usize,
    pub hermes_memory_limit: usize,
    pub hermes_memory_over_budget: bool,
    pub user_md_chars: usize,
    pub user_md_tokens_est: usize,
    pub hermes_user_chars: usize,
    pub hermes_user_limit: usize,
    pub hermes_user_over_budget: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillValidation {
    pub valid: bool,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillEntry {
    pub dir_name: String,
    pub name: String,
    pub description: String,
    pub rel_path: String,
    pub abs_path: String,
    pub char_count: usize,
    pub validation: SkillValidation,
    pub globally_enabled: bool,
    pub agent_enabled: BTreeMap<String, bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JournalEntry {
    pub hostname: String,
    pub agent_id: String,
    pub filename: String,
    pub rel_path: String,
    pub title: String,
    pub modified_at: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryNote {
    pub id: String,
    pub title: String,
    pub note_type: String, // decision | fact | lesson
    pub status: String,    // active | superseded
    pub superseded_by: String,
    pub updated_at: String,
    pub updated_by: String,
    pub machine: String,
    pub tags: Vec<String>,
    pub rel_path: String,
    pub snippet: String,
    #[serde(default)]
    pub confidence: String, // "" | "confirmed" | "hypothesis"
    #[serde(default)]
    pub evidence: String,
    #[serde(default)]
    pub char_count: usize,
    #[serde(default)]
    pub read_count: usize,
    #[serde(default)]
    pub last_read_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskClaim {
    pub task_id: String,
    pub status: String,
    pub claimed_by_agent: String,
    pub claimed_on_machine: String,
    pub started_at: String,
    pub branch: String,
    pub rel_path: String,
    pub body: String,
}

/// Extract the `## Hermes Compact Summary` block from MEMORY.md or USER.md.
/// Falls back to full trimmed content if the heading is absent.
pub fn extract_hermes_compact(markdown: &str) -> String {
    static HERMES_RE: OnceLock<Regex> = OnceLock::new();
    static NEXT_H2_RE: OnceLock<Regex> = OnceLock::new();
    let re = HERMES_RE.get_or_init(|| Regex::new(r"(?m)^##\s+Hermes Compact Summary\s*$").unwrap());
    if let Some(m) = re.find(markdown) {
        let after = &markdown[m.end()..];
        let next_h2 = NEXT_H2_RE.get_or_init(|| Regex::new(r"(?m)^##\s+").unwrap());
        let body = if let Some(nm) = next_h2.find(after) {
            &after[..nm.start()]
        } else {
            after
        };
        return body.trim().to_string();
    }
    markdown.trim().to_string()
}

pub fn estimate_tokens(text: &str) -> usize {
    // Practical approximation (~4 chars/token for English + Markdown syntax)
    (text.chars().count() + 3) / 4
}

pub fn compute_budget_metrics(vault_path: &Path, manifest: &AgentsManifest) -> BudgetMetrics {
    let agents_md = fs::read_to_string(vault_path.join("AGENTS.md")).unwrap_or_default();
    let memory_md = fs::read_to_string(vault_path.join("MEMORY.md")).unwrap_or_default();
    let user_md = fs::read_to_string(vault_path.join("USER.md")).unwrap_or_default();

    let hermes_limits = manifest
        .agents
        .iter()
        .find(|a| a.memory_mapping.mode == "hermes_compact")
        .map(|a| {
            (
                a.memory_mapping.memory_char_limit.unwrap_or(2200),
                a.memory_mapping.user_char_limit.unwrap_or(1375),
            )
        })
        .unwrap_or((2200, 1375));

    let hermes_mem = extract_hermes_compact(&memory_md);
    let hermes_usr = extract_hermes_compact(&user_md);

    let hermes_mem_chars = hermes_mem.chars().count();
    let hermes_usr_chars = hermes_usr.chars().count();

    let agents_md_tokens_est = estimate_tokens(&agents_md);
    // Live measured MCP schema + init instructions overhead per turn:
    // memorydeck-mcp (4 multiplexed tools) vs basic-memory (16 tools ≈ 2,150 tok/turn)
    let mcp_schema_tokens_est = if manifest.mcp_server.engine == "basic-memory" {
        2150
    } else {
        crate::mcp::builtin_mcp_schema_tokens_est()
    };
    let total_per_turn_tokens_est = agents_md_tokens_est + mcp_schema_tokens_est;
    // Reference unoptimized multi-agent setup (verbose AGENTS.md 610t + 16-tool MCP 2150t = 2,760t/turn)
    let baseline_verbose_per_turn_tokens = 2760usize;
    let saved_per_turn = baseline_verbose_per_turn_tokens.saturating_sub(total_per_turn_tokens_est);

    BudgetMetrics {
        agents_md_lines: agents_md.lines().count(),
        agents_md_chars: agents_md.chars().count(),
        agents_md_tokens_est,
        agents_md_line_limit: 100,
        agents_md_token_limit: 1500,
        mcp_schema_tokens_est,
        total_per_turn_tokens_est,
        baseline_verbose_per_turn_tokens,
        tokens_saved_per_100_turns: saved_per_turn * 100,
        memory_md_chars: memory_md.chars().count(),
        memory_md_tokens_est: estimate_tokens(&memory_md),
        hermes_memory_chars: hermes_mem_chars,
        hermes_memory_limit: hermes_limits.0,
        hermes_memory_over_budget: hermes_mem_chars > hermes_limits.0,
        user_md_chars: user_md.chars().count(),
        user_md_tokens_est: estimate_tokens(&user_md),
        hermes_user_chars: hermes_usr_chars,
        hermes_user_limit: hermes_limits.1,
        hermes_user_over_budget: hermes_usr_chars > hermes_limits.1,
    }
}

pub fn parse_frontmatter_detailed(raw: &str) -> (Option<serde_yaml::Value>, String, Option<String>) {
    let normalized = raw.replace("\r\n", "\n");
    if let Some(rest) = normalized.strip_prefix("---\n") {
        // Require a true closing `---` on its own line (followed by newline or EOF)
        let closing = rest
            .find("\n---\n")
            .map(|idx| (idx, idx + 5))
            .or_else(|| {
                if rest.ends_with("\n---") {
                    let idx = rest.len() - 4;
                    Some((idx, rest.len()))
                } else {
                    None
                }
            });
        if let Some((end_idx, body_start)) = closing {
            let yaml_part = &rest[..end_idx];
            let body_part = rest[body_start..].trim_start_matches('\n').to_string();
            match serde_yaml::from_str::<serde_yaml::Value>(yaml_part) {
                Ok(val) => return (Some(val), body_part, None),
                Err(err) => {
                    let msg = err.to_string();
                    let loc = err
                        .location()
                        .map(|l| format!(" at line {}, col {}", l.line() + 1, l.column()))
                        .unwrap_or_default();
                    let hint = if msg.contains("mapping values are not allowed") {
                        format!(
                            "Invalid YAML frontmatter{loc}: wrap values containing ': ' in double quotes (e.g. description: \"...\")"
                        )
                    } else {
                        format!("Invalid YAML frontmatter{loc}: {msg}")
                    };
                    return (None, body_part, Some(hint));
                }
            }
        }
    }
    (
        None,
        normalized,
        Some("Missing YAML frontmatter block (must start and end with ---)".to_string()),
    )
}

pub fn parse_frontmatter(raw: &str) -> (Option<serde_yaml::Value>, String) {
    let (val, body, _) = parse_frontmatter_detailed(raw);
    (val, body)
}

fn first_heading_or_fallback(body: &str, fallback: &str) -> String {
    for line in body.lines() {
        let t = line.trim();
        if let Some(h) = t.strip_prefix("# ") {
            return h.trim().to_string();
        }
    }
    fallback.to_string()
}

fn make_snippet(body: &str, max_chars: usize) -> String {
    let cleaned: Vec<&str> = body
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("---"))
        .take(4)
        .collect();
    let joined = cleaned.join(" ");
    if joined.chars().count() > max_chars {
        let s: String = joined.chars().take(max_chars).collect();
        format!("{s}…")
    } else {
        joined
    }
}

pub fn scan_skills(vault_path: &Path, manifest: &AgentsManifest) -> Result<Vec<SkillEntry>> {
    let skills_root = vault_path.join("03_skills");
    if !skills_root.is_dir() {
        return Ok(Vec::new());
    }

    static SLUG_RE: OnceLock<Regex> = OnceLock::new();
    static ABS_PATH_RE: OnceLock<Regex> = OnceLock::new();
    let slug_re = SLUG_RE.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9-]{0,63}$").unwrap());
    let abs_path_re = ABS_PATH_RE.get_or_init(|| {
        Regex::new(r"(/Users/[A-Za-z0-9_.-]+|/home/[A-Za-z0-9_.-]+|C:\\Users\\)").unwrap()
    });
    let mut skills = Vec::new();

    for entry in fs::read_dir(&skills_root)? {
        let entry = entry?;
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if dir_name.starts_with('.') {
            continue;
        }
        let skill_md = dir_path.join("SKILL.md");
        if !skill_md.is_file() {
            continue;
        }

        let raw = fs::read_to_string(&skill_md).unwrap_or_default();
        let (fm_opt, body, fm_err) = parse_frontmatter_detailed(&raw);

        let mut errors = Vec::new();
        let mut warnings = Vec::new();

        let mut name = String::new();
        let mut description = String::new();

        match fm_opt {
            None => {
                errors.push(
                    fm_err.unwrap_or_else(|| {
                        "Missing or invalid YAML frontmatter block (--- ... ---)".to_string()
                    }),
                );
            }
            Some(fm) => {
                name = fm
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                description = fm
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();

                if name.is_empty() {
                    errors.push("Frontmatter missing required 'name' field".to_string());
                } else {
                    if !slug_re.is_match(&name) {
                        errors.push(format!(
                            "Skill name '{name}' must be lowercase alphanumeric + hyphens (agentskills.io)"
                        ));
                    }
                    if name != dir_name {
                        warnings.push(format!(
                            "Frontmatter name '{name}' differs from folder name '{dir_name}'"
                        ));
                    }
                }

                if description.is_empty() {
                    errors.push("Frontmatter missing required 'description' field".to_string());
                } else {
                    let dlen = description.chars().count();
                    if dlen > 1024 {
                        errors.push(format!(
                            "Description exceeds 1,024 char agentskills.io limit ({dlen} chars)"
                        ));
                    } else if dlen < 24 {
                        warnings.push(format!(
                            "Description is very short ({dlen} chars); add trigger criteria"
                        ));
                    }
                }
            }
        }

        if abs_path_re.is_match(&body) {
            warnings.push(
                "Skill body contains a machine-specific absolute home path; prefer relative or ~/ paths"
                    .to_string(),
            );
        }

        let globally_enabled = !manifest.global_disabled_skills.iter().any(|s| s == &dir_name);
        let mut agent_enabled = BTreeMap::new();
        for agent in &manifest.agents {
            let per_agent =
                globally_enabled && !agent.skills_mapping.disabled_skills.iter().any(|s| s == &dir_name);
            agent_enabled.insert(agent.id.clone(), per_agent);
        }

        skills.push(SkillEntry {
            dir_name: dir_name.clone(),
            name: if name.is_empty() { dir_name.clone() } else { name },
            description,
            rel_path: format!("03_skills/{dir_name}/SKILL.md"),
            abs_path: skill_md.to_string_lossy().to_string(),
            char_count: raw.chars().count(),
            validation: SkillValidation {
                valid: errors.is_empty(),
                errors,
                warnings,
            },
            globally_enabled,
            agent_enabled,
        });
    }

    skills.sort_by(|a, b| a.dir_name.cmp(&b.dir_name));
    Ok(skills)
}

pub fn scan_journals(vault_path: &Path) -> Result<(Vec<JournalEntry>, BTreeMap<String, String>)> {
    let root = vault_path.join("05_journals");
    if !root.is_dir() {
        return Ok((Vec::new(), BTreeMap::new()));
    }

    let mut entries = Vec::new();
    let mut last_by_agent: BTreeMap<String, String> = BTreeMap::new();

    for w in WalkDir::new(&root).min_depth(1).into_iter().flatten() {
        if !w.file_type().is_file() {
            continue;
        }
        let path = w.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let rel_to_journals = match path.strip_prefix(&root) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let comps: Vec<String> = rel_to_journals
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect();
        let (hostname, agent_id, filename) = match comps.as_slice() {
            [h, a, f, ..] => (h.clone(), a.clone(), f.clone()),
            [a, f] => ("unknown".to_string(), a.clone(), f.clone()),
            [f] => ("unknown".to_string(), "unknown".to_string(), f.clone()),
            _ => continue,
        };

        let raw = fs::read_to_string(path).unwrap_or_default();
        let (fm_opt, body) = parse_frontmatter(&raw);
        let title = first_heading_or_fallback(&body, &filename);
        let modified_at = fm_opt
            .as_ref()
            .and_then(|fm| fm.get("timestamp_hkt").or_else(|| fm.get("updated_at")))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                fs::metadata(path)
                    .and_then(|m| m.modified())
                    .ok()
                    .map(|t| {
                        let dt: chrono::DateTime<Local> = t.into();
                        dt.to_rfc3339()
                    })
                    .unwrap_or_default()
            });

        let rel_path = path
            .strip_prefix(vault_path)
            .unwrap_or(path)
            .to_string_lossy()
            .to_string();

        match last_by_agent.get(&agent_id) {
            Some(prev) if prev >= &modified_at => {}
            _ => {
                last_by_agent.insert(agent_id.clone(), modified_at.clone());
            }
        }

        entries.push(JournalEntry {
            hostname,
            agent_id,
            filename,
            rel_path,
            title,
            modified_at,
            snippet: make_snippet(&body, 200),
        });
    }

    entries.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    Ok((entries, last_by_agent))
}

fn parse_memory_note_file(
    vault_path: &Path,
    path: &Path,
    default_type: &str,
) -> MemoryNote {
    let raw = fs::read_to_string(path).unwrap_or_default();
    let (fm_opt, body) = parse_frontmatter(&raw);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("note")
        .to_string();

    let str_field = |key: &str, fallback: &str| -> String {
        fm_opt
            .as_ref()
            .and_then(|fm| fm.get(key))
            .and_then(|v| v.as_str())
            .unwrap_or(fallback)
            .to_string()
    };

    let tags = fm_opt
        .as_ref()
        .and_then(|fm| fm.get("tags"))
        .and_then(|v| v.as_sequence())
        .map(|seq| {
            seq.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let rel_path = path
        .strip_prefix(vault_path)
        .unwrap_or(path)
        .to_string_lossy()
        .to_string();

    let raw_conf = str_field("confidence", "").trim().to_lowercase();
    let confidence = match raw_conf.as_str() {
        "confirmed" | "hypothesis" => raw_conf,
        _ => String::new(),
    };
    let evidence = str_field("evidence", "").trim().to_string();

    MemoryNote {
        id: str_field("id", &stem),
        title: str_field("title", &first_heading_or_fallback(&body, &stem)),
        note_type: str_field("type", default_type),
        status: str_field("status", "active"),
        superseded_by: str_field("superseded_by", ""),
        updated_at: str_field("updated_at", ""),
        updated_by: str_field("updated_by", "unknown"),
        machine: str_field("machine", "unknown"),
        tags,
        rel_path,
        snippet: make_snippet(&body, 220),
        confidence,
        evidence,
        char_count: raw.chars().count(),
        read_count: 0,
        last_read_at: 0,
    }
}

pub fn scan_memory_notes(vault_path: &Path) -> Result<Vec<MemoryNote>> {
    let root = vault_path.join("02_memory");
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut notes = Vec::new();
    for category in ["decisions", "facts", "lessons"] {
        let dir = root.join(category);
        if !dir.is_dir() {
            continue;
        }
        let default_type = match category {
            "decisions" => "decision",
            "facts" => "fact",
            _ => "lesson",
        };
        for w in WalkDir::new(&dir).min_depth(1).into_iter().flatten() {
            if !w.file_type().is_file() {
                continue;
            }
            let path = w.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            notes.push(parse_memory_note_file(vault_path, path, default_type));
        }
    }

    notes.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
    Ok(notes)
}

/// Scan the dedicated external research & reference library in `06_sources/` (strictly separate from `02_memory/`).
pub fn scan_sources(vault_path: &Path) -> Result<Vec<MemoryNote>> {
    let dir = vault_path.join("06_sources");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut notes = Vec::new();
    for w in WalkDir::new(&dir).min_depth(1).into_iter().flatten() {
        if !w.file_type().is_file() {
            continue;
        }
        let path = w.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let fname = w.file_name().to_string_lossy();
        if fname.eq_ignore_ascii_case("README.md") || fname.contains(".sync-conflict-") {
            continue;
        }
        notes.push(parse_memory_note_file(vault_path, path, "source"));
    }
    notes.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
    Ok(notes)
}

pub fn scan_claims(vault_path: &Path) -> Result<Vec<TaskClaim>> {
    let dir = vault_path.join("04_progress").join("claims");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut claims = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("task")
            .to_string();
        let raw = fs::read_to_string(&path).unwrap_or_default();
        let (fm_opt, body) = parse_frontmatter(&raw);
        let str_field = |key: &str, fallback: &str| -> String {
            fm_opt
                .as_ref()
                .and_then(|fm| fm.get(key))
                .and_then(|v| v.as_str())
                .unwrap_or(fallback)
                .to_string()
        };

        let rel_path = path
            .strip_prefix(vault_path)
            .unwrap_or(&path)
            .to_string_lossy()
            .to_string();

        claims.push(TaskClaim {
            task_id: str_field("task_id", &stem),
            status: str_field("status", "in_progress"),
            claimed_by_agent: str_field("claimed_by_agent", "unknown"),
            claimed_on_machine: str_field("claimed_on_machine", "unknown"),
            started_at: str_field("started_at", ""),
            branch: str_field("branch", "main"),
            rel_path,
            body: body.trim().to_string(),
        });
    }
    claims.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    Ok(claims)
}

pub fn create_claim(
    vault_path: &Path,
    task_id: &str,
    agent_id: &str,
    machine: &str,
    branch: &str,
    notes: &str,
) -> Result<TaskClaim> {
    let clean_id: String = task_id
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
    if clean_id.is_empty() {
        anyhow::bail!("task_id cannot be empty");
    }
    let dir = vault_path.join("04_progress").join("claims");
    fs::create_dir_all(&dir)?;
    let file_path = dir.join(format!("{clean_id}.md"));
    let now = Local::now().to_rfc3339();
    let clean_agent: String = agent_id
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let clean_machine: String = machine
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    let clean_branch: String = branch
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    let agent_yaml = serde_json::to_string(&clean_agent).unwrap_or_else(|_| "\"agent\"".to_string());
    let machine_yaml = serde_json::to_string(&clean_machine).unwrap_or_else(|_| "\"mac\"".to_string());
    let branch_yaml = serde_json::to_string(&clean_branch).unwrap_or_else(|_| "\"main\"".to_string());
    let content = format!(
        "---\ntask_id: \"{clean_id}\"\nstatus: \"in_progress\"\nclaimed_by_agent: {agent_yaml}\nclaimed_on_machine: {machine_yaml}\nstarted_at: \"{now}\"\nbranch: {branch_yaml}\n---\n\n# Task Claim: {clean_id}\n\n{}\n",
        if notes.trim().is_empty() {
            "- Atomic lock created via MemoryDeck."
        } else {
            notes.trim()
        }
    );
    // Atomic lock acquisition: create_new prevents TOCTOU races across concurrent HTTP workers.
    // Only allow re-claiming if an existing claim file is explicitly marked `status: released`.
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&file_path)
    {
        Ok(mut f) => {
            use std::io::Write;
            f.write_all(content.as_bytes())?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let existing_raw = fs::read_to_string(&file_path).unwrap_or_default();
            let (fm_opt, _) = parse_frontmatter(&existing_raw);
            let existing_status = fm_opt
                .as_ref()
                .and_then(|fm| fm.get("status").and_then(|v| v.as_str()))
                .unwrap_or("in_progress");
            if existing_status != "released" {
                let by = fm_opt
                    .as_ref()
                    .and_then(|fm| fm.get("claimed_by_agent").and_then(|v| v.as_str()))
                    .unwrap_or("agent");
                let on = fm_opt
                    .as_ref()
                    .and_then(|fm| fm.get("claimed_on_machine").and_then(|v| v.as_str()))
                    .unwrap_or("host");
                anyhow::bail!("locked by {by}@{on}");
            }
            fs::write(&file_path, content)?;
        }
        Err(e) => return Err(e.into()),
    }
    Ok(TaskClaim {
        task_id: clean_id.clone(),
        status: "in_progress".to_string(),
        claimed_by_agent: clean_agent,
        claimed_on_machine: clean_machine,
        started_at: now,
        branch: clean_branch,
        rel_path: format!("04_progress/claims/{clean_id}.md"),
        body: notes.trim().to_string(),
    })
}

fn validate_claim_id(task_id: &str) -> Result<String> {
    let trimmed = task_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 120
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        anyhow::bail!("Invalid claim task_id '{task_id}' (allowed: ASCII alphanumeric, '-', '_')");
    }
    Ok(trimmed.to_lowercase())
}

pub fn release_claim(vault_path: &Path, task_id: &str, delete_file: bool) -> Result<()> {
    let clean_id = validate_claim_id(task_id)?;
    let claims_dir = vault_path.join("04_progress").join("claims");
    let file_path = claims_dir.join(format!("{clean_id}.md"));
    let meta = fs::symlink_metadata(&file_path)
        .with_context(|| format!("Claim file not found for task '{clean_id}'"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        anyhow::bail!("Refusing to modify non-regular or symlink claim file '{clean_id}'");
    }
    let canon_vault = fs::canonicalize(vault_path)?;
    let canon_file = fs::canonicalize(&file_path)?;
    if !canon_file.starts_with(&canon_vault) {
        anyhow::bail!("Claim path escapes memory directory");
    }
    if delete_file {
        let mut session = crate::backup::BackupSession::new(&format!("delete_claim_{clean_id}"));
        let _ = session.backup_target(&file_path);
        fs::remove_file(&file_path)?;
    } else {
        let raw = fs::read_to_string(&file_path)?;
        let updated = raw.replacen("status: \"in_progress\"", "status: \"released\"", 1);
        let updated = if updated == raw {
            raw.replacen("status: in_progress", "status: released", 1)
        } else {
            updated
        };
        fs::write(&file_path, updated)?;
    }
    Ok(())
}

pub fn safe_vault_join(vault_path: &Path, rel_path: &str) -> Result<PathBuf> {
    if rel_path.trim().is_empty() || rel_path.contains('\0') {
        anyhow::bail!("Illegal memory relative path: {rel_path}");
    }
    let rel = Path::new(rel_path);
    for c in rel.components() {
        if matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            anyhow::bail!("Illegal memory relative path: {rel_path}");
        }
    }
    let candidate = vault_path.join(rel);
    if let Ok(canon_vault) = fs::canonicalize(vault_path) {
        if candidate.exists() || fs::symlink_metadata(&candidate).is_ok() {
            let canon_target = fs::canonicalize(&candidate)
                .with_context(|| format!("Cannot resolve memory path: {rel_path}"))?;
            if !canon_target.starts_with(&canon_vault) {
                anyhow::bail!("Symlink escapes memory directory: {rel_path}");
            }
        } else {
            // Walk up to deepest existing ancestor to block symlinked parent directories
            let mut cur = candidate.parent();
            while let Some(dir) = cur {
                if dir.exists() {
                    let canon_dir = fs::canonicalize(dir)
                        .with_context(|| format!("Cannot resolve parent for: {rel_path}"))?;
                    if !canon_dir.starts_with(&canon_vault) {
                        anyhow::bail!("Parent symlink escapes memory directory: {rel_path}");
                    }
                    break;
                }
                cur = dir.parent();
            }
        }
    }
    Ok(candidate)
}

pub fn read_vault_file(vault_path: &Path, rel_path: &str) -> Result<String> {
    let full = safe_vault_join(vault_path, rel_path)?;
    fs::read_to_string(&full).with_context(|| format!("Failed to read {}", full.display()))
}

/// Token-bounded reader supporting Markdown heading extraction (`section`) or line ranges (`"1-45"`).
/// Slice already-loaded Markdown by section heading or line range while preserving
/// non-default lifecycle/epistemic metadata (`superseded`, `hypothesis`, `confirmed` + `evidence`).
pub fn slice_vault_markdown(
    raw: &str,
    rel_path: &str,
    section: Option<&str>,
    lines_range: Option<&str>,
    max_chars: usize,
) -> String {
    let is_sliced = section.map(|s| !s.trim().is_empty()).unwrap_or(false)
        || lines_range.map(|s| !s.trim().is_empty()).unwrap_or(false);

    let meta_banner = if is_sliced {
        let (fm_opt, _) = parse_frontmatter(raw);
        if let Some(fm) = fm_opt {
            let status = fm
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("active")
                .trim();
            let superseded_by = fm
                .get("superseded_by")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let confidence = fm
                .get("confidence")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let evidence = fm
                .get("evidence")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();

            let mut parts: Vec<String> = Vec::new();
            if status == "superseded" {
                parts.push("status=superseded".to_string());
                if !superseded_by.is_empty() {
                    parts.push(format!("superseded_by={superseded_by}"));
                }
            }
            if confidence == "hypothesis" || confidence == "confirmed" {
                parts.push(format!("confidence={confidence}"));
                if !evidence.is_empty() {
                    let clean_ev: String = evidence
                        .replace(['\r', '\n'], " ")
                        .chars()
                        .take(160)
                        .collect();
                    parts.push(format!("evidence={:?}", clean_ev));
                }
            }
            if parts.is_empty() {
                None
            } else {
                Some(format!("[meta: {}]\n", parts.join(" ")))
            }
        } else {
            None
        }
    } else {
        None
    };

    let mut slice = if let Some(sec) = section.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let sec_lower = sec.to_lowercase();
        let all_lines: Vec<&str> = raw.lines().collect();
        let mut start_idx = None;
        let mut heading_level = 0usize;
        let mut in_fence = false;
        let mut fence_marker: Option<char> = None;

        fn parse_atx_heading(trimmed: &str) -> Option<(usize, &str)> {
            let lvl = trimmed.bytes().take_while(|b| *b == b'#').count();
            if (1..=6).contains(&lvl) {
                let rest = &trimmed[lvl..];
                if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                    return Some((lvl, rest.trim()));
                }
            }
            None
        }

        for (i, line) in all_lines.iter().enumerate() {
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                let ch = trimmed.chars().next().unwrap_or('`');
                if !in_fence {
                    in_fence = true;
                    fence_marker = Some(ch);
                } else if fence_marker == Some(ch) {
                    in_fence = false;
                    fence_marker = None;
                }
                continue;
            }
            if in_fence {
                continue;
            }
            if let Some((lvl, title)) = parse_atx_heading(trimmed) {
                if title.to_lowercase().contains(&sec_lower) {
                    start_idx = Some(i);
                    heading_level = lvl;
                    break;
                }
            }
        }
        if let Some(s) = start_idx {
            let mut end = all_lines.len();
            let mut sec_in_fence = false;
            let mut sec_fence_ch: Option<char> = None;
            for i in (s + 1)..all_lines.len() {
                let trimmed = all_lines[i].trim_start();
                if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                    let ch = trimmed.chars().next().unwrap_or('`');
                    if !sec_in_fence {
                        sec_in_fence = true;
                        sec_fence_ch = Some(ch);
                    } else if sec_fence_ch == Some(ch) {
                        sec_in_fence = false;
                        sec_fence_ch = None;
                    }
                    continue;
                }
                if sec_in_fence {
                    continue;
                }
                if let Some((lvl, _)) = parse_atx_heading(trimmed) {
                    if lvl <= heading_level {
                        end = i;
                        break;
                    }
                }
            }
            all_lines[s..end].join("\n")
        } else {
            format!("Section '{sec}' not found in {rel_path}.")
        }
    } else if let Some(lr) = lines_range.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let all_lines: Vec<&str> = raw.lines().collect();
        let parts: Vec<&str> = lr.split('-').collect();
        let s = parts
            .first()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(1)
            .max(1)
            .saturating_sub(1)
            .min(all_lines.len());
        let e = parts
            .get(1)
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(all_lines.len())
            .min(all_lines.len());
        if s >= e {
            String::new()
        } else {
            all_lines[s..e].join("\n")
        }
    } else {
        raw.to_string()
    };

    if let Some(banner) = meta_banner {
        if !slice.starts_with("---") {
            slice = format!("{banner}{slice}");
        }
    }

    if max_chars > 0 && slice.chars().count() > max_chars {
        let total = slice.chars().count();
        let truncated: String = slice.chars().take(max_chars).collect();
        slice = format!(
            "{truncated}\n...[truncated at {max_chars}/{total} chars; pass section or lines to inspect more]"
        );
    }
    slice
}

/// Preserves non-default lifecycle/epistemic metadata (`superseded`, `hypothesis`, `confirmed` + `evidence`)
/// as a compact banner on sliced reads so agents never blindly trust a superseded or unverified excerpt.
pub fn read_vault_section_or_lines(
    vault_path: &Path,
    rel_path: &str,
    section: Option<&str>,
    lines_range: Option<&str>,
    max_chars: usize,
) -> Result<String> {
    let raw = read_vault_file(vault_path, rel_path)?;
    Ok(slice_vault_markdown(&raw, rel_path, section, lines_range, max_chars))
}

pub fn write_vault_file(vault_path: &Path, rel_path: &str, content: &str) -> Result<()> {
    let full = safe_vault_join(vault_path, rel_path)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&full, content).with_context(|| format!("Failed to write {}", full.display()))
}

/// Strictly validate and delete a user-authored Markdown note (`02_memory/`, `06_sources/`, `05_journals/`)
/// after taking a timestamped backup under `backup_root` so every deletion is reversible.
pub fn delete_vault_note_with_backup_root(
    vault_path: &Path,
    rel_path: &str,
    backup_root: &Path,
) -> Result<String> {
    let clean = rel_path.trim().trim_start_matches("./");
    if clean.is_empty() || clean.contains('\0') || clean.contains('\\') {
        anyhow::bail!("Invalid memory path");
    }
    if !clean.ends_with(".md") {
        anyhow::bail!("Only Markdown (.md) notes can be deleted");
    }
    for c in Path::new(clean).components() {
        match c {
            Component::Normal(seg) => {
                if seg.to_string_lossy().starts_with('.') {
                    anyhow::bail!("Hidden files cannot be deleted");
                }
            }
            _ => anyhow::bail!("Illegal memory relative path: {clean}"),
        }
    }

    let allowed = (clean.starts_with("02_memory/") && !clean.starts_with("02_memory/templates/"))
        || clean.starts_with("06_sources/")
        || clean.starts_with("05_journals/");
    if !allowed {
        anyhow::bail!(
            "Protected file '{clean}' cannot be deleted (only 02_memory/, 06_sources/, and 05_journals/ notes are deletable)"
        );
    }

    let full = vault_path.join(clean);
    let meta = fs::symlink_metadata(&full)
        .with_context(|| format!("Note not found: {clean}"))?;
    if meta.file_type().is_symlink() {
        anyhow::bail!("Refusing to delete symlink '{clean}'");
    }
    if !meta.is_file() {
        anyhow::bail!("Target '{clean}' is not a regular file");
    }

    let canon_vault = fs::canonicalize(vault_path).context("Failed to canonicalize memory root")?;
    let canon_target = fs::canonicalize(&full).context("Failed to canonicalize target note")?;
    if !canon_target.starts_with(&canon_vault) {
        anyhow::bail!("Target escapes memory root");
    }

    let stem = full
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("note");
    let mut session = crate::backup::BackupSession::with_root(
        backup_root.to_path_buf(),
        &format!("delete_{stem}"),
    );
    let backed_up = session
        .backup_target(&full)
        .with_context(|| format!("Failed to back up {clean} before deletion"))?;
    if !backed_up {
        anyhow::bail!("Refused to delete {clean}: backup snapshot was not created");
    }

    fs::remove_file(&full).with_context(|| format!("Failed to delete {}", full.display()))?;
    Ok(session.id)
}

pub fn delete_vault_note(vault_path: &Path, rel_path: &str) -> Result<String> {
    delete_vault_note_with_backup_root(vault_path, rel_path, &crate::config::backups_root())
}

/// Strictly validate and delete a skill folder under `03_skills/<skill_dir_name>` after backing up
/// all contained files under `backup_root` so every deletion is 100% reversible via Undo.
pub fn delete_vault_skill_with_backup_root(
    vault_path: &Path,
    skill_dir_name: &str,
    backup_root: &Path,
) -> Result<String> {
    let clean = skill_dir_name.trim();
    if clean.is_empty()
        || clean.len() > 120
        || clean.contains('\0')
        || clean.contains('/')
        || clean.contains('\\')
        || clean == "."
        || clean == ".."
        || clean.starts_with('.')
    {
        anyhow::bail!("Invalid skill name");
    }
    let comps: Vec<Component<'_>> = Path::new(clean).components().collect();
    if comps.len() != 1 || !matches!(comps[0], Component::Normal(_)) {
        anyhow::bail!("Illegal skill directory name: {clean}");
    }

    let skills_root = vault_path.join("03_skills");
    let skill_dir = skills_root.join(clean);
    let meta = fs::symlink_metadata(&skill_dir)
        .with_context(|| format!("Skill not found: {clean}"))?;
    if meta.file_type().is_symlink() {
        anyhow::bail!("Refusing to delete symlinked skill '{clean}'");
    }
    if !meta.is_dir() {
        anyhow::bail!("Target '{clean}' is not a skill directory");
    }

    let canon_vault = fs::canonicalize(vault_path).context("Failed to canonicalize memory root")?;
    let canon_skills_root =
        fs::canonicalize(&skills_root).context("Failed to canonicalize 03_skills directory")?;
    let canon_target =
        fs::canonicalize(&skill_dir).context("Failed to canonicalize skill directory")?;
    if !canon_skills_root.starts_with(&canon_vault)
        || !canon_target.starts_with(&canon_skills_root)
        || canon_target == canon_skills_root
    {
        anyhow::bail!("Skill directory escapes 03_skills/");
    }

    let mut session = crate::backup::BackupSession::with_root(
        backup_root.to_path_buf(),
        &format!("delete_skill_{clean}"),
    );
    let mut found_entries = 0usize;
    for entry in WalkDir::new(&skill_dir).follow_links(false).into_iter() {
        let entry = entry.with_context(|| format!("Failed reading skill folder '{clean}'"))?;
        if entry.path() == skill_dir {
            continue;
        }
        let ft = entry.file_type();
        if ft.is_file() || ft.is_symlink() {
            found_entries += 1;
            session
                .backup_target(entry.path())
                .with_context(|| format!("Failed to back up {}", entry.path().display()))?;
        }
    }
    if found_entries > 0 && session.entry_count() == 0 {
        anyhow::bail!("Refused to delete skill '{clean}': backup snapshot was not created");
    }
    // Also snapshot agents.manifest.yaml in the same BackupSession so Undo restores disabled toggle state
    let manifest_file = vault_path.join("registry/agents.manifest.yaml");
    if manifest_file.is_file() {
        let _ = session.backup_target(&manifest_file);
    }

    fs::remove_dir_all(&skill_dir)
        .with_context(|| format!("Failed to delete skill directory {}", skill_dir.display()))?;
    Ok(session.id)
}

pub fn delete_vault_skill(vault_path: &Path, skill_dir_name: &str) -> Result<String> {
    delete_vault_skill_with_backup_root(vault_path, skill_dir_name, &crate::config::backups_root())
}

/// First-run zero-config open-source shared memory initializer.
/// Creates a clean, generic Markdown memory folder when `~/agent_memory` does not exist yet.
pub fn bootstrap_fresh_vault(vault_path: &Path, hostname: &str) -> Result<bool> {
    if vault_path.join("registry/agents.manifest.yaml").is_file() {
        return Ok(false);
    }

    for sub in [
        "00_inbox/processed",
        "01_context/projects",
        "02_memory/decisions",
        "02_memory/facts",
        "02_memory/lessons",
        "02_memory/templates",
        "03_skills/memorydeck-memory-hygiene",
        "03_skills/memorydeck-source-ingest",
        "04_progress/claims",
        &format!("05_journals/{hostname}/memorydeck"),
        "06_sources",
        "registry",
        "scripts",
        ".obsidian",
    ] {
        fs::create_dir_all(vault_path.join(sub))?;
    }

    let now = Local::now().to_rfc3339();
    let write_if_missing = |rel: &str, content: &str| -> Result<()> {
        let p = vault_path.join(rel);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent)?;
        }
        if !p.exists() {
            fs::write(&p, content)?;
        }
        Ok(())
    };

    write_if_missing(
        "AGENTS.md",
        "# Global Agent Operating Contract\n\n\
         Shared rules and memory synced across all AI agents via **MemoryDeck** (`~/agent_memory`).\n\n\
         ## 1. Shared Memory Protocol\n\
         - **Search first:** Call `memorydeck_find` before scanning raw files; fetch excerpts via `memorydeck_read(path, section|lines)`.\n\
         - **Store salience:** Save non-obvious decisions, tested rules, and subtle traps not readable from code or git; never hoard ephemeral state.\n\
         - **Close the loop:** Tag untested ideas `confidence=\"hypothesis\"`; once verified, update with `confidence=\"confirmed\"` and `evidence`.\n\
         - **Keep folders clean:** `memorydeck_write` for `02_memory/` (`supersedes` replaces ADRs), `kind=\"source\"` for `06_sources/`, `kind=\"journal\"` for logs, `memorydeck_claim` for parallel locks.\n\
         - **Tiny root context:** Keep `MEMORY.md` a lean pointer map (`## Hermes Compact Summary <= 2,200` chars; `USER.md <= 1,375`). See `memorydeck-memory-hygiene`.\n\n\
         ## 2. Engineering Discipline\n\
         - State assumptions upfront; write minimal surgical code; verify checks before reporting success.\n",
    )?;

    write_if_missing(
        "MEMORY.md",
        "# Shared Agent Memory\n\n\
         > Canonical root memory shared across all coding agents. Keep `## Hermes Compact Summary` under 2,200 characters.\n\n\
         ## Hermes Compact Summary\n\n\
         Shared Memory Bank (MemoryDeck): Canonical rules, skills, memory, and claims live in `~/agent_memory`.\n\
         Query `memorydeck-memory` MCP (`memorydeck_find`) first. Store durable notes in `02_memory/`, reference sources in `06_sources/`, and scoped logs in `05_journals/<hostname>/<agent>/`.\n\n\
         ## Deeper Knowledge Pointers\n\n\
         - [[01_context/system_patterns]]\n\
         - [[02_memory/decisions/ADR-001-unified-agent-memory]]\n\
         - [[04_progress/active_context]]\n",
    )?;

    write_if_missing(
        "USER.md",
        "# User Profile\n\n\
         > Canonical profile synced across all agents. Keep `## Hermes Compact Summary` under 1,375 characters.\n\n\
         ## Hermes Compact Summary\n\n\
         Preferences: Local-first, privacy-preserving tools and crisp, verifiable engineering output.\n\
         Update this file in MemoryDeck -> Rules & Skills with your name, timezone, stack, and active projects.\n",
    )?;

    write_if_missing(
        "01_context/system_patterns.md",
        "# System Patterns\n\n\
         - **Zero-Token OS Wiring:** MemoryDeck links `AGENTS.md`, `03_skills/`, and `memorydeck-memory` MCP via symlinks and backup-first surgical config merges.\n\
         - **Local Hybrid Search:** Machine-local SQLite FTS5 + optional Ollama embeddings live strictly in `~/.memorydeck/index/`, never inside synced folders.\n\
         - **Multi-Mac Safety:** `.stignore` excludes `.git` and `*.db` so Syncthing syncs plain Markdown cleanly without lock corruption.\n",
    )?;

    write_if_missing(
        "02_memory/templates/memory_note.md",
        "---\nid: \"NOTE-000-slug\"\ntitle: \"Title\"\ntype: \"decision\"\nstatus: \"active\"\nsuperseded_by: \"\"\nupdated_at: \"2026-01-01T00:00:00Z\"\nupdated_by: \"agent\"\nmachine: \"mac\"\ntags:\n  - memory\n---\n\n# Title\n\n## Context\n\n## Details\n",
    )?;

    write_if_missing(
        "02_memory/decisions/ADR-001-unified-agent-memory.md",
        &format!(
            "---\nid: \"ADR-001-unified-agent-memory\"\ntitle: \"Adopt MemoryDeck Unified Local Memory\"\ntype: \"decision\"\nstatus: \"active\"\nsuperseded_by: \"\"\nupdated_at: \"{now}\"\nupdated_by: \"memorydeck\"\nmachine: \"{hostname}\"\ntags:\n  - architecture\n  - memorydeck\n---\n\n# ADR-001: Adopt MemoryDeck Unified Local Memory\n\nUnified rules, skills, memory notes, atomic claims, and native Rust Hybrid MCP search across all local AI coding agents and chat apps via [[01_context/system_patterns]].\n"
        ),
    )?;

    write_if_missing(
        "03_skills/memorydeck-memory-hygiene/SKILL.md",
        include_str!("../../skills/memorydeck-memory-hygiene/SKILL.md"),
    )?;

    write_if_missing(
        "03_skills/memorydeck-source-ingest/SKILL.md",
        include_str!("../../skills/memorydeck-source-ingest/SKILL.md"),
    )?;

    write_if_missing(
        "04_progress/active_context.md",
        &format!("# Active Context\n\n_Initialized by MemoryDeck on `{hostname}` ({now})._\n\n- Connected local agents share rules, skills, and local Hybrid MCP search.\n"),
    )?;

    write_if_missing(
        ".obsidian/app.json",
        "{\n  \"useMarkdownLinks\": false,\n  \"newLinkFormat\": \"shortest\",\n  \"showFrontmatter\": true,\n  \"alwaysUpdateLinks\": true\n}\n",
    )?;

    write_if_missing(
        ".gitignore",
        ".DS_Store\n.obsidian/workspace*.json\n.obsidian/cache/\n.trash/\n*.db\n*.db-shm\n*.db-wal\n*.sqlite*\n.index/\n*.sync-conflict-*\n*.tmp\n.memorydeck-lock\n04_progress/devices/\n",
    )?;

    write_if_missing(
        ".stignore",
        ".git\n.git/**\n.obsidian/workspace*.json\n.obsidian/cache\n.obsidian/cache/**\n.trash\n.trash/**\n.DS_Store\n*.db\n*.db-shm\n*.db-wal\n*.sqlite*\n.index\n.index/**\n*.tmp\n.syncthing.*\n",
    )?;

    let manifest = crate::manifest::default_open_source_manifest();
    crate::manifest::save_manifest(vault_path, &manifest)?;

    Ok(true)
}

/// Ensure existing vaults ignore ephemeral device presence files in `.gitignore`
/// (so Syncthing syncs live Mac presence peer-to-peer without dirtying Git or leaking Device IDs)
/// and always have a complete `.stignore` before registering with Syncthing.
pub fn ensure_vault_ignore_rules(vault_path: &Path) {
    if !vault_path.is_dir() {
        return;
    }

    let gitignore_path = vault_path.join(".gitignore");
    let existing_gi = fs::read_to_string(&gitignore_path).unwrap_or_default();
    // If `.gitignore` is missing or empty, always write the complete default rule set rather than
    // a 3-line stub (prevents Companion Macs from clobbering the full `.gitignore` over Syncthing).
    let required_gi: &[&str] = if existing_gi.trim().is_empty() {
        &[
            ".DS_Store",
            ".obsidian/workspace*.json",
            ".obsidian/cache/",
            ".trash/",
            "*.db",
            "*.db-shm",
            "*.db-wal",
            "*.sqlite*",
            ".index/",
            "*.sync-conflict-*",
            "*.tmp",
            ".memorydeck-lock",
            "04_progress/devices/",
        ]
    } else {
        &["04_progress/devices/", "*.tmp", ".memorydeck-lock"]
    };
    let missing_gi: Vec<&str> = required_gi
        .iter()
        .copied()
        .filter(|rule| !existing_gi.lines().any(|l| l.trim() == *rule))
        .collect();
    if !missing_gi.is_empty() {
        let mut updated = existing_gi;
        if !updated.is_empty() && !updated.ends_with('\n') {
            updated.push('\n');
        }
        for rule in &missing_gi {
            updated.push_str(rule);
            updated.push('\n');
        }
        let _ = fs::write(&gitignore_path, updated);
    }

    // Untrack any previously staged device presence files so Syncthing IDs never enter Git history
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    if vault_path.join(".git").exists() {
        let git = crate::config::resolve_binary_abs("git")
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "/usr/bin/git".to_string());
        let _ = std::process::Command::new(&git)
            .current_dir(vault_path)
            .args([
                "rm",
                "-r",
                "--cached",
                "--ignore-unmatch",
                "--quiet",
                "04_progress/devices",
            ])
            .output();
    }

    let stignore_path = vault_path.join(".stignore");
    if !stignore_path.is_file() {
        let _ = fs::write(
            &stignore_path,
            ".git\n.git/**\n.obsidian/workspace*.json\n.obsidian/cache\n.obsidian/cache/**\n.trash\n.trash/**\n.DS_Store\n*.db\n*.db-shm\n*.db-wal\n*.sqlite*\n.index\n.index/**\n*.tmp\n.syncthing.*\n",
        );
    } else {
        let existing_st = fs::read_to_string(&stignore_path).unwrap_or_default();
        let required_st = [".git", ".git/**", "*.tmp", ".syncthing.*"];
        let missing_st: Vec<&str> = required_st
            .iter()
            .copied()
            .filter(|rule| !existing_st.lines().any(|l| l.trim() == *rule))
            .collect();
        if !missing_st.is_empty() {
            let mut updated = existing_st;
            if !updated.is_empty() && !updated.ends_with('\n') {
                updated.push('\n');
            }
            for rule in &missing_st {
                updated.push_str(rule);
                updated.push('\n');
            }
            let _ = fs::write(&stignore_path, updated);
        }
    }
}

/// Prepare a clean empty vault directory on a Companion Mac containing ONLY `.stignore`
/// (no conflicting starter Markdown files and no `.git`), ready to receive peer sync from the Primary Host.
pub fn prepare_companion_vault_dir(vault_path: &Path) -> Result<()> {
    fs::create_dir_all(vault_path)?;
    let stignore_path = vault_path.join(".stignore");
    if !stignore_path.is_file() {
        fs::write(
            &stignore_path,
            ".git\n.git/**\n.obsidian/workspace*.json\n.obsidian/cache\n.obsidian/cache/**\n.trash\n.trash/**\n.DS_Store\n*.db\n*.db-shm\n*.db-wal\n*.sqlite*\n.index\n.index/**\n*.tmp\n.syncthing.*\n",
        )?;
    }
    Ok(())
}

/// Create a valid `agentskills.io` skill cleanly inside `03_skills/<slug>/SKILL.md`
/// with properly YAML-quoted frontmatter so special characters (like colons) never break validation.
pub fn create_vault_skill(
    vault_path: &Path,
    raw_slug: &str,
    description: &str,
    body: &str,
) -> Result<String> {
    let mut slug = String::new();
    let mut prev_dash = false;
    for c in raw_slug.trim().to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let slug = slug.trim_matches('-').to_string();

    if slug.is_empty() || slug.len() > 64 {
        anyhow::bail!("Skill name must be 1 to 64 lowercase letters, digits, or hyphens.");
    }
    let clean_desc = description.trim();
    if clean_desc.len() < 12 {
        anyhow::bail!("Add a brief description (at least 12 characters) explaining when agents should use this skill.");
    }
    if clean_desc.chars().count() > 1024 {
        anyhow::bail!("Skill description cannot exceed 1,024 characters.");
    }

    let rel_path = format!("03_skills/{slug}/SKILL.md");
    let target = safe_vault_join(vault_path, &rel_path)?;
    if target.exists() {
        anyhow::bail!("Skill '{slug}' already exists.");
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }

    let title = slug
        .split('-')
        .filter(|s| !s.is_empty())
        .map(|w| {
            let mut ch = w.chars();
            match ch.next() {
                Some(first) => first.to_uppercase().to_string() + ch.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ");

    let quoted_desc = serde_json::to_string(clean_desc)?;
    let clean_body = if body.trim().is_empty() {
        format!("# {title}\n\n## When to Use\n- {clean_desc}\n\n## Steps\n1. Search existing memory notes with `memorydeck_find` first.\n2. Carry out the task cleanly and verify outputs.\n3. Save durable findings via `memorydeck_write`.\n")
    } else {
        body.trim().to_string() + "\n"
    };

    let content = format!(
        "---\nname: {slug}\ndescription: {quoted_desc}\n---\n\n{clean_body}"
    );
    fs::write(&target, content)?;
    Ok(rel_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::default_open_source_manifest;
    use tempfile::tempdir;

    #[test]
    fn test_extract_hermes_compact() {
        let md = "# Memory\n\nIntro\n\n## Hermes Compact Summary\n\nFact A.\n§\nFact B.\n\n## Deeper Vault Pointers\n\n- [[link]]\n";
        let compact = extract_hermes_compact(md);
        assert_eq!(compact, "Fact A.\n§\nFact B.");
    }

    #[test]
    fn test_bootstrapped_skills_pass_yaml_validation() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();
        let manifest = default_open_source_manifest();
        let skills = scan_skills(&vault, &manifest).unwrap();
        assert!(skills.len() >= 2);
        for s in &skills {
            assert!(
                s.validation.valid,
                "Skill '{}' failed validation: {:?}",
                s.dir_name, s.validation.errors
            );
        }

        // Invariant: memorydeck-source-ingest must be 100% portable over MemoryDeck MCP with zero local disk path coupling
        let ingest_skill = include_str!("../../skills/memorydeck-source-ingest/SKILL.md");
        assert!(!ingest_skill.contains("~/agent_memory"));
        assert!(!ingest_skill.contains("/Users/"));
        assert!(!ingest_skill.contains("00_inbox/processed"));
        assert!(ingest_skill.contains("memorydeck_find"));
        assert!(ingest_skill.contains("memorydeck_read"));
        assert!(ingest_skill.contains("memorydeck_write"));

        // Verify colon-containing descriptions are quoted safely by create_vault_skill
        let rel = create_vault_skill(
            &vault,
            "My Custom: Skill",
            "Organize notes cleanly: extract thesis, key claims, and links.",
            "",
        )
        .unwrap();
        assert_eq!(rel, "03_skills/my-custom-skill/SKILL.md");
        let skills2 = scan_skills(&vault, &manifest).unwrap();
        let created = skills2.iter().find(|s| s.rel_path == rel).unwrap();
        assert!(created.validation.valid, "{:?}", created.validation.errors);
    }

    #[test]
    fn test_delete_vault_note_creates_backup_and_blocks_protected_files() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let backups = dir.path().join("backups");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();

        // Protected core files and templates must be rejected
        assert!(delete_vault_note_with_backup_root(&vault, "MEMORY.md", &backups).is_err());
        assert!(delete_vault_note_with_backup_root(&vault, "AGENTS.md", &backups).is_err());
        assert!(delete_vault_note_with_backup_root(&vault, "registry/agents.manifest.yaml", &backups).is_err());
        assert!(delete_vault_note_with_backup_root(&vault, "02_memory/templates/memory_note.md", &backups).is_err());
        assert!(delete_vault_note_with_backup_root(&vault, "03_skills/memorydeck-memory-hygiene/SKILL.md", &backups).is_err());
        assert!(delete_vault_note_with_backup_root(&vault, "../outside.md", &backups).is_err());

        // Allowed memory note deletes cleanly after creating a restorable backup
        let note_rel = "02_memory/decisions/ADR-001-unified-agent-memory.md";
        let orig = fs::read_to_string(vault.join(note_rel)).unwrap();
        let backup_id = delete_vault_note_with_backup_root(&vault, note_rel, &backups).unwrap();
        assert!(!vault.join(note_rel).exists());

        let list = crate::backup::list_backups_in(&backups).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, backup_id);

        // Restoring the backup brings back the exact original file
        let restored = crate::backup::restore_backup_from(&backups, &backup_id).unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(fs::read_to_string(vault.join(note_rel)).unwrap(), orig);
    }

    #[test]
    fn test_security_claim_traversal_yaml_quoting_and_symlink_escape() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let outside = dir.path().join("outside_secret.md");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();
        fs::write(&outside, "secret outside vault").unwrap();

        // C1: path traversal in release_claim MUST be rejected (cannot delete AGENTS.md or outside files)
        assert!(release_claim(&vault, "../../AGENTS", true).is_err());
        assert!(release_claim(&vault, "../../../outside_secret", true).is_err());
        assert!(vault.join("AGENTS.md").is_file());
        assert!(outside.is_file());

        // M4: control chars / quotes in create_claim metadata must be JSON-quoted safely
        let claim = create_claim(
            &vault,
            "sec-check",
            "agent\"\nstatus: \"released",
            "mac\nline2",
            "main\"\nevil: true",
            "notes",
        )
        .unwrap();
        let raw_claim = fs::read_to_string(vault.join(&claim.rel_path)).unwrap();
        assert!(!raw_claim.contains("\nevil: true"));
        assert!(!raw_claim.contains("\nstatus: \"released"));
        assert!(release_claim(&vault, "sec-check", true).is_ok());

        // H4: symlink inside vault pointing outside vault MUST be rejected by safe_vault_join
        #[cfg(unix)]
        {
            let link_path = vault.join("02_memory/facts/escape_link.md");
            std::os::unix::fs::symlink(&outside, &link_path).unwrap();
            assert!(safe_vault_join(&vault, "02_memory/facts/escape_link.md").is_err());
        }
    }

    #[test]
    fn test_delete_vault_skill_backs_up_restores_and_blocks_traversal() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let backups = dir.path().join("backups");
        let outside_dir = dir.path().join("outside_skill");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();
        fs::create_dir_all(&outside_dir).unwrap();
        fs::write(outside_dir.join("SKILL.md"), "outside").unwrap();

        // Reject traversal, slashes, hidden names, and symlinks
        assert!(delete_vault_skill_with_backup_root(&vault, "", &backups).is_err());
        assert!(delete_vault_skill_with_backup_root(&vault, "..", &backups).is_err());
        assert!(delete_vault_skill_with_backup_root(&vault, "../02_memory", &backups).is_err());
        assert!(delete_vault_skill_with_backup_root(&vault, "a/b", &backups).is_err());
        assert!(delete_vault_skill_with_backup_root(&vault, ".hidden", &backups).is_err());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside_dir, vault.join("03_skills/linked-skill")).unwrap();
            assert!(delete_vault_skill_with_backup_root(&vault, "linked-skill", &backups).is_err());
            assert!(outside_dir.join("SKILL.md").is_file());
        }

        // Create a multi-file skill, delete it, confirm backup + exact restore
        let rel = create_vault_skill(
            &vault,
            "temp-skill",
            "Temporary skill created to verify reversible deletion.",
            "# Temp Skill\nBody.",
        )
        .unwrap();
        let helper_rel = "03_skills/temp-skill/references/guide.md";
        fs::create_dir_all(vault.join("03_skills/temp-skill/references")).unwrap();
        fs::write(vault.join(helper_rel), "Helper reference").unwrap();
        let orig_skill = fs::read_to_string(vault.join(&rel)).unwrap();

        let backup_id =
            delete_vault_skill_with_backup_root(&vault, "temp-skill", &backups).unwrap();
        assert!(!vault.join("03_skills/temp-skill").exists());

        let restored = crate::backup::restore_backup_from(&backups, &backup_id).unwrap();
        assert_eq!(restored.len(), 3);
        assert_eq!(fs::read_to_string(vault.join(&rel)).unwrap(), orig_skill);
        assert_eq!(
            fs::read_to_string(vault.join(helper_rel)).unwrap(),
            "Helper reference"
        );
    }

    #[test]
    fn test_slice_markdown_ignores_fenced_comments_and_atomic_claim_lock() {
        let md = "## Architecture\n\n```bash\n# This is a bash comment, NOT an H1 heading\necho ok\n```\n\n```rust\n#[derive(Debug)]\nstruct Foo;\n```\n\nStill inside Architecture.\n\n## Next Section\nOutside.\n";
        let sliced = slice_vault_markdown(md, "note.md", Some("Architecture"), None, 2400);
        assert!(sliced.contains("Still inside Architecture."));
        assert!(sliced.contains("#[derive(Debug)]"));
        assert!(!sliced.contains("Outside."));

        // Atomic case-insensitive claim lock: second lock with different case MUST fail until released
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        bootstrap_fresh_vault(&vault, "test-mac").unwrap();
        assert!(create_claim(&vault, "auth-fix", "codex", "mac", "main", "first").is_ok());
        assert!(
            create_claim(&vault, "Auth-Fix", "claude", "mac", "main", "steal").is_err(),
            "Case-mismatched claim must NOT overwrite active lock"
        );
        assert!(release_claim(&vault, "auth-fix", false).is_ok());
        assert!(
            create_claim(&vault, "Auth-Fix", "claude", "mac", "main", "reclaim").is_ok(),
            "Released claim should be cleanly re-claimable"
        );
    }
}
