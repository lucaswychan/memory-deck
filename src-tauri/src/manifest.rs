use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentsManifest {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub global_disabled_skills: Vec<String>,
    pub mcp_server: McpServerSpec,
    #[serde(default)]
    pub agents: Vec<AgentAdapter>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerSpec {
    #[serde(default = "default_server_id")]
    pub server_id: String,
    #[serde(default = "default_engine")]
    pub engine: String, // "basic-memory" | "memorydeck-fts5"
    #[serde(default = "default_fallback_engine")]
    pub fallback_engine: String,
    #[serde(default = "default_project_name")]
    pub project_name: String,
    #[serde(default)]
    pub uvx_path: Option<String>,
    #[serde(default = "default_index_dir_str")]
    pub index_dir: String,
    #[serde(default)]
    pub extra_env: BTreeMap<String, String>,
}

fn default_server_id() -> String {
    "memorydeck-memory".to_string()
}

fn default_engine() -> String {
    "basic-memory".to_string()
}

fn default_fallback_engine() -> String {
    "memorydeck-fts5".to_string()
}

fn default_project_name() -> String {
    "vault".to_string()
}

fn default_index_dir_str() -> String {
    "~/.memorydeck/index".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentAdapter {
    pub id: String,
    pub display_name: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub detect_paths: Vec<String>,
    #[serde(default)]
    pub detect_cli: Option<String>,
    #[serde(default)]
    pub rules_mapping: RulesMapping,
    #[serde(default)]
    pub skills_mapping: SkillsMapping,
    #[serde(default)]
    pub memory_mapping: MemoryMapping,
    #[serde(default)]
    pub mcp_mapping: McpMapping,
}

fn default_icon() -> String {
    "terminal".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RulesMapping {
    #[serde(default = "default_none")]
    pub mode: String, // "symlink" | "copy" | "none"
    #[serde(default = "default_rules_source")]
    pub source: String,
    #[serde(default)]
    pub targets: Vec<String>,
}

fn default_none() -> String {
    "none".to_string()
}

fn default_rules_source() -> String {
    "AGENTS.md".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SkillsMapping {
    #[serde(default = "default_none")]
    pub mode: String, // "per_skill_symlink" | "dir_symlink" | "yaml_array_inject" | "none"
    #[serde(default)]
    pub targets: Vec<String>,
    #[serde(default)]
    pub yaml_path: Option<String>,
    #[serde(default)]
    pub disabled_skills: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MemoryMapping {
    #[serde(default = "default_none")]
    pub mode: String, // "none" | "hermes_compact" | "pointer_note"
    #[serde(default)]
    pub memory_target: Option<String>,
    #[serde(default)]
    pub user_target: Option<String>,
    #[serde(default)]
    pub memory_char_limit: Option<usize>,
    #[serde(default)]
    pub user_char_limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct McpMapping {
    #[serde(default)]
    pub targets: Vec<McpTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpTarget {
    pub config_path: String,
    pub format: String, // "json" | "jsonc" | "toml" | "yaml"
    pub root_key: String,
    #[serde(default = "default_entry_style")]
    pub entry_style: String, // "standard" | "opencode"
}

fn default_entry_style() -> String {
    "standard".to_string()
}

pub fn manifest_path(vault_path: &Path) -> PathBuf {
    vault_path.join("registry").join("agents.manifest.yaml")
}

pub fn load_manifest(vault_path: &Path) -> Result<AgentsManifest> {
    let path = manifest_path(vault_path);
    let raw = fs::read_to_string(&path)
        .with_context(|| format!("Failed to read agents manifest at {}", path.display()))?;
    let manifest: AgentsManifest = serde_yaml::from_str(&raw)
        .with_context(|| format!("Failed to parse YAML manifest at {}", path.display()))?;
    Ok(manifest)
}

pub fn save_manifest(vault_path: &Path, manifest: &AgentsManifest) -> Result<()> {
    let path = manifest_path(vault_path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let yaml = serde_yaml::to_string(manifest)?;
    fs::write(&path, yaml)?;
    Ok(())
}

pub fn upsert_agent(vault_path: &Path, adapter: AgentAdapter) -> Result<AgentsManifest> {
    let mut manifest = load_manifest(vault_path)?;
    if let Some(existing) = manifest.agents.iter_mut().find(|a| a.id == adapter.id) {
        *existing = adapter;
    } else {
        manifest.agents.push(adapter);
    }
    save_manifest(vault_path, &manifest)?;
    Ok(manifest)
}

pub fn delete_agent(vault_path: &Path, agent_id: &str) -> Result<AgentsManifest> {
    let mut manifest = load_manifest(vault_path)?;
    manifest.agents.retain(|a| a.id != agent_id);
    save_manifest(vault_path, &manifest)?;
    Ok(manifest)
}

pub fn set_agent_enabled(vault_path: &Path, agent_id: &str, enabled: bool) -> Result<AgentsManifest> {
    let mut manifest = load_manifest(vault_path)?;
    let agent = manifest
        .agents
        .iter_mut()
        .find(|a| a.id == agent_id)
        .with_context(|| format!("Agent '{agent_id}' not found in manifest"))?;
    agent.enabled = enabled;
    save_manifest(vault_path, &manifest)?;
    Ok(manifest)
}

pub fn set_skill_toggle(
    vault_path: &Path,
    skill_name: &str,
    agent_id: Option<&str>,
    enabled: bool,
) -> Result<AgentsManifest> {
    let mut manifest = load_manifest(vault_path)?;
    match agent_id {
        None => {
            if enabled {
                manifest.global_disabled_skills.retain(|s| s != skill_name);
            } else if !manifest.global_disabled_skills.iter().any(|s| s == skill_name) {
                manifest.global_disabled_skills.push(skill_name.to_string());
            }
        }
        Some(aid) => {
            let agent = manifest
                .agents
                .iter_mut()
                .find(|a| a.id == aid)
                .with_context(|| format!("Agent '{aid}' not found"))?;
            if enabled {
                agent.skills_mapping.disabled_skills.retain(|s| s != skill_name);
            } else if !agent
                .skills_mapping
                .disabled_skills
                .iter()
                .any(|s| s == skill_name)
            {
                agent
                    .skills_mapping
                    .disabled_skills
                    .push(skill_name.to_string());
            }
        }
    }
    save_manifest(vault_path, &manifest)?;
    Ok(manifest)
}
