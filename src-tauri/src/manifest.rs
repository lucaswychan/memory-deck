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
    pub engine: String, // "memorydeck-fts5" | "basic-memory" | "remote-http"
    #[serde(default = "default_fallback_engine")]
    pub fallback_engine: String,
    #[serde(default = "default_project_name")]
    pub project_name: String,
    #[serde(default)]
    pub uvx_path: Option<String>,
    #[serde(default)]
    pub remote_url: Option<String>,
    #[serde(default = "default_index_dir_str")]
    pub index_dir: String,
    #[serde(default = "default_ollama_url")]
    pub ollama_url: String,
    #[serde(default = "default_embedding_model")]
    pub embedding_model: String,
    #[serde(default)]
    pub extra_env: BTreeMap<String, String>,
}

fn default_server_id() -> String {
    "memorydeck-memory".to_string()
}

fn default_engine() -> String {
    "memorydeck-fts5".to_string()
}

fn default_fallback_engine() -> String {
    "memorydeck-fts5".to_string()
}

fn default_project_name() -> String {
    "memory".to_string()
}

fn default_index_dir_str() -> String {
    "~/.memorydeck/index".to_string()
}

fn default_ollama_url() -> String {
    "http://127.0.0.1:11434".to_string()
}

fn default_embedding_model() -> String {
    "nomic-embed-text".to_string()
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

/// Built-in catalog of 21 popular AI coding agents (all generic `~` paths for zero-config open-source use).
pub fn builtin_agent_catalog() -> Vec<AgentAdapter> {
    vec![
        AgentAdapter {
            id: "codex".to_string(),
            display_name: "OpenAI Codex".to_string(),
            icon: "terminal".to_string(),
            enabled: true,
            detect_paths: vec!["~/.codex".to_string()],
            detect_cli: Some("codex".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.codex/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.codex/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.codex/config.toml".to_string(),
                    format: "toml".to_string(),
                    root_key: "mcp_servers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "antigravity".to_string(),
            display_name: "Google Antigravity".to_string(),
            icon: "sparkles".to_string(),
            enabled: true,
            detect_paths: vec![
                "~/.gemini".to_string(),
                "/Applications/Antigravity.app".to_string(),
            ],
            detect_cli: Some("agy".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec![
                    "~/.gemini/AGENTS.md".to_string(),
                    "~/.gemini/config/AGENTS.md".to_string(),
                ],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec![
                    "~/.gemini/config/skills".to_string(),
                    "~/.agents/skills".to_string(),
                ],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![
                    McpTarget {
                        config_path: "~/.gemini/config/mcp_config.json".to_string(),
                        format: "json".to_string(),
                        root_key: "mcpServers".to_string(),
                        entry_style: "standard".to_string(),
                    },
                    McpTarget {
                        config_path: "~/.gemini/antigravity/mcp_config.json".to_string(),
                        format: "json".to_string(),
                        root_key: "mcpServers".to_string(),
                        entry_style: "standard".to_string(),
                    },
                ],
            },
        },
        AgentAdapter {
            id: "hermes".to_string(),
            display_name: "Nous Hermes Agent".to_string(),
            icon: "feather".to_string(),
            enabled: true,
            detect_paths: vec!["~/.hermes".to_string()],
            detect_cli: Some("hermes".to_string()),
            rules_mapping: RulesMapping::default(),
            skills_mapping: SkillsMapping {
                mode: "yaml_array_inject".to_string(),
                targets: vec!["~/.hermes/config.yaml".to_string()],
                yaml_path: Some("skills.external_dirs".to_string()),
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping {
                mode: "hermes_compact".to_string(),
                memory_target: Some("~/.hermes/memories/MEMORY.md".to_string()),
                user_target: Some("~/.hermes/memories/USER.md".to_string()),
                memory_char_limit: Some(2200),
                user_char_limit: Some(1375),
            },
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.hermes/config.yaml".to_string(),
                    format: "yaml".to_string(),
                    root_key: "mcp_servers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "claude-code".to_string(),
            display_name: "Claude Code".to_string(),
            icon: "cpu".to_string(),
            enabled: true,
            detect_paths: vec!["~/.claude".to_string(), "~/.claude.json".to_string()],
            detect_cli: Some("claude".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.claude/CLAUDE.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.claude/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping {
                mode: "pointer_note".to_string(),
                memory_target: Some("~/.claude/MEMORYDECK_POINTER.md".to_string()),
                user_target: None,
                memory_char_limit: None,
                user_char_limit: None,
            },
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.claude.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "claude-desktop".to_string(),
            display_name: "Claude Desktop".to_string(),
            icon: "bot".to_string(),
            enabled: false,
            detect_paths: vec![
                "/Applications/Claude.app".to_string(),
                "~/Library/Application Support/Claude".to_string(),
            ],
            detect_cli: None,
            rules_mapping: RulesMapping::default(),
            skills_mapping: SkillsMapping::default(),
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/Library/Application Support/Claude/claude_desktop_config.json"
                        .to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "pi".to_string(),
            display_name: "Pi Coding Agent".to_string(),
            icon: "code".to_string(),
            enabled: false,
            detect_paths: vec!["~/.pi".to_string()],
            detect_cli: Some("pi".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.pi/agent/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.pi/agent/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.pi/agent/mcp.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "cursor".to_string(),
            display_name: "Cursor".to_string(),
            icon: "layers".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.cursor".to_string(),
                "/Applications/Cursor.app".to_string(),
            ],
            detect_cli: Some("cursor".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.cursor/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.cursor/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.cursor/mcp.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "grok-build".to_string(),
            display_name: "Grok Build".to_string(),
            icon: "sparkles".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.grok".to_string(),
                "~/.grok/bin/grok".to_string(),
                "/Applications/Grok Build.app".to_string(),
            ],
            detect_cli: Some("grok".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.grok/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.grok/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.grok/config.toml".to_string(),
                    format: "toml".to_string(),
                    root_key: "mcp_servers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "opencode".to_string(),
            display_name: "OpenCode".to_string(),
            icon: "box".to_string(),
            enabled: false,
            detect_paths: vec!["~/.config/opencode".to_string()],
            detect_cli: Some("opencode".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.config/opencode/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.config/opencode/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.config/opencode/opencode.jsonc".to_string(),
                    format: "jsonc".to_string(),
                    root_key: "mcp".to_string(),
                    entry_style: "opencode".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "gemini-cli".to_string(),
            display_name: "Gemini CLI".to_string(),
            icon: "sparkles".to_string(),
            enabled: false,
            detect_paths: vec!["~/.gemini/settings.json".to_string()],
            detect_cli: Some("gemini".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.gemini/GEMINI.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.gemini/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.gemini/settings.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "windsurf".to_string(),
            display_name: "Windsurf".to_string(),
            icon: "sparkles".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.codeium/windsurf".to_string(),
                "/Applications/Windsurf.app".to_string(),
            ],
            detect_cli: Some("windsurf".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.codeium/windsurf/memories/global_rules.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.codeium/windsurf/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.codeium/windsurf/mcp_config.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "zed".to_string(),
            display_name: "Zed".to_string(),
            icon: "layers".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.config/zed".to_string(),
                "/Applications/Zed.app".to_string(),
            ],
            detect_cli: Some("zed".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.config/zed/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping::default(),
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.config/zed/settings.json".to_string(),
                    format: "jsonc".to_string(),
                    root_key: "context_servers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "vscode-copilot".to_string(),
            display_name: "VS Code Copilot".to_string(),
            icon: "code".to_string(),
            enabled: false,
            detect_paths: vec![
                "/Applications/Visual Studio Code.app".to_string(),
                "~/Library/Application Support/Code".to_string(),
            ],
            detect_cli: Some("code".to_string()),
            rules_mapping: RulesMapping::default(),
            skills_mapping: SkillsMapping::default(),
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/Library/Application Support/Code/User/mcp.json".to_string(),
                    format: "json".to_string(),
                    root_key: "servers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "copilot-cli".to_string(),
            display_name: "GitHub Copilot CLI".to_string(),
            icon: "terminal".to_string(),
            enabled: false,
            detect_paths: vec!["~/.copilot".to_string()],
            detect_cli: Some("copilot".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.copilot/copilot-instructions.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.copilot/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.copilot/mcp-config.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "openclaw".to_string(),
            display_name: "OpenClaw".to_string(),
            icon: "bot".to_string(),
            enabled: false,
            detect_paths: vec!["~/.openclaw".to_string()],
            detect_cli: Some("openclaw".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.openclaw/workspace/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.openclaw/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.openclaw/openclaw.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcp/servers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "cline".to_string(),
            display_name: "Cline".to_string(),
            icon: "code".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.cline".to_string(),
                "~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev"
                    .to_string(),
                "~/Library/Application Support/Cursor/User/globalStorage/saoudrizwan.claude-dev"
                    .to_string(),
            ],
            detect_cli: Some("cline".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.cline/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.cline/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "roo-code".to_string(),
            display_name: "Roo Code".to_string(),
            icon: "layers".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.roo".to_string(),
                "~/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline"
                    .to_string(),
                "~/Library/Application Support/Cursor/User/globalStorage/rooveterinaryinc.roo-cline"
                    .to_string(),
            ],
            detect_cli: None,
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.roo/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.roo/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "kiro".to_string(),
            display_name: "AWS Kiro".to_string(),
            icon: "sparkles".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.kiro".to_string(),
                "/Applications/Kiro.app".to_string(),
            ],
            detect_cli: Some("kiro".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.kiro/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.kiro/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.kiro/settings/mcp.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "amp".to_string(),
            display_name: "Sourcegraph Amp".to_string(),
            icon: "cpu".to_string(),
            enabled: false,
            detect_paths: vec!["~/.config/amp".to_string()],
            detect_cli: Some("amp".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.config/amp/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec![
                    "~/.config/agents/skills".to_string(),
                    "~/.agents/skills".to_string(),
                ],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.config/amp/settings.json".to_string(),
                    format: "json".to_string(),
                    root_key: "amp.mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "goose".to_string(),
            display_name: "Block Goose".to_string(),
            icon: "feather".to_string(),
            enabled: false,
            detect_paths: vec![
                "~/.config/goose".to_string(),
                "/Applications/Goose.app".to_string(),
            ],
            detect_cli: Some("goose".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.config/goose/.goosehints".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.config/goose/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.config/goose/config.yaml".to_string(),
                    format: "yaml".to_string(),
                    root_key: "extensions".to_string(),
                    entry_style: "goose".to_string(),
                }],
            },
        },
        AgentAdapter {
            id: "factory-droid".to_string(),
            display_name: "Factory Droid".to_string(),
            icon: "box".to_string(),
            enabled: false,
            detect_paths: vec!["~/.factory".to_string()],
            detect_cli: Some("droid".to_string()),
            rules_mapping: RulesMapping {
                mode: "symlink".to_string(),
                source: "AGENTS.md".to_string(),
                targets: vec!["~/.factory/AGENTS.md".to_string()],
            },
            skills_mapping: SkillsMapping {
                mode: "per_skill_symlink".to_string(),
                targets: vec!["~/.factory/skills".to_string()],
                yaml_path: None,
                disabled_skills: vec![],
            },
            memory_mapping: MemoryMapping::default(),
            mcp_mapping: McpMapping {
                targets: vec![McpTarget {
                    config_path: "~/.factory/mcp.json".to_string(),
                    format: "json".to_string(),
                    root_key: "mcpServers".to_string(),
                    entry_style: "standard".to_string(),
                }],
            },
        },
    ]
}

pub fn default_open_source_manifest() -> AgentsManifest {
    let mut extra_env = BTreeMap::new();
    extra_env.insert(
        "BASIC_MEMORY_ENSURE_FRONTMATTER_ON_SYNC".to_string(),
        "false".to_string(),
    );
    extra_env.insert(
        "BASIC_MEMORY_CLOUD_PROMO_OPT_OUT".to_string(),
        "true".to_string(),
    );
    extra_env.insert("BASIC_MEMORY_AUTO_UPDATE".to_string(), "false".to_string());

    AgentsManifest {
        schema_version: 1,
        global_disabled_skills: vec![],
        mcp_server: McpServerSpec {
            server_id: default_server_id(),
            engine: default_engine(),
            fallback_engine: default_fallback_engine(),
            project_name: default_project_name(),
            uvx_path: None,
            remote_url: None,
            index_dir: default_index_dir_str(),
            ollama_url: default_ollama_url(),
            embedding_model: default_embedding_model(),
            extra_env,
        },
        // Start with all adapters disabled until the user explicitly connects them (zero false red errors on fresh init)
        agents: builtin_agent_catalog()
            .into_iter()
            .map(|mut a| {
                a.enabled = false;
                a
            })
            .collect(),
    }
}

pub fn manifest_path(vault_path: &Path) -> PathBuf {
    vault_path.join("registry").join("agents.manifest.yaml")
}

pub fn load_manifest(vault_path: &Path) -> Result<AgentsManifest> {
    let path = manifest_path(vault_path);
    let raw = fs::read_to_string(&path)
        .with_context(|| format!("Failed to read agents manifest at {}", path.display()))?;
    let mut manifest: AgentsManifest = serde_yaml::from_str(&raw)
        .with_context(|| format!("Failed to parse YAML manifest at {}", path.display()))?;

    // Merge any newly added built-in adapters (disabled by default) if not yet present in user's YAML
    let mut changed = false;
    for builtin in builtin_agent_catalog() {
        if !manifest.agents.iter().any(|a| a.id == builtin.id) {
            let mut template = builtin;
            template.enabled = false;
            manifest.agents.push(template);
            changed = true;
        }
    }
    // Migrate v1.0.11 `rules/*` / `cursor_mdc` mappings cleanly to single global AGENTS.md symlinks
    // and move Grok Build to its native `~/.grok/` root (AGENTS.md, skills, config.toml).
    for agent in &mut manifest.agents {
        if agent.id == "cursor"
            && agent.rules_mapping.mode == "cursor_mdc"
            && agent.rules_mapping.targets == vec!["~/.cursor/rules/memorydeck-agents.mdc".to_string()]
        {
            agent.rules_mapping.mode = "symlink".to_string();
            agent.rules_mapping.targets = vec!["~/.cursor/AGENTS.md".to_string()];
            changed = true;
        }
        if agent.id == "grok-build"
            && (agent.rules_mapping.mode == "cursor_mdc"
                || agent.rules_mapping.targets == vec!["~/.cursor/rules/memorydeck-agents.mdc".to_string()]
                || agent.mcp_mapping.targets.iter().any(|t| t.config_path == "~/.cursor/mcp.json"))
        {
            agent.detect_paths = vec![
                "~/.grok".to_string(),
                "~/.grok/bin/grok".to_string(),
                "/Applications/Grok Build.app".to_string(),
            ];
            agent.rules_mapping.mode = "symlink".to_string();
            agent.rules_mapping.targets = vec!["~/.grok/AGENTS.md".to_string()];
            agent.skills_mapping.targets = vec!["~/.grok/skills".to_string()];
            agent.mcp_mapping.targets = vec![McpTarget {
                config_path: "~/.grok/config.toml".to_string(),
                format: "toml".to_string(),
                root_key: "mcp_servers".to_string(),
                entry_style: "standard".to_string(),
            }];
            changed = true;
        }
        if agent.id == "cline"
            && agent.rules_mapping.targets == vec!["~/Documents/Cline/Rules/memorydeck-agents.md".to_string()]
        {
            agent.rules_mapping.targets = vec!["~/.cline/AGENTS.md".to_string()];
            changed = true;
        }
        if agent.id == "roo-code"
            && agent.rules_mapping.targets == vec!["~/.roo/rules/memorydeck-agents.md".to_string()]
        {
            agent.rules_mapping.targets = vec!["~/.roo/AGENTS.md".to_string()];
            changed = true;
        }
        if agent.id == "kiro"
            && agent.rules_mapping.targets == vec!["~/.kiro/steering/memorydeck-agents.md".to_string()]
        {
            agent.rules_mapping.targets = vec!["~/.kiro/AGENTS.md".to_string()];
            changed = true;
        }
    }
    if changed {
        let _ = save_manifest(vault_path, &manifest);
    }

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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use tempfile::tempdir;

    #[test]
    fn test_builtin_catalog_invariants_and_global_agents_md_migration() {
        let catalog = builtin_agent_catalog();
        assert!(catalog.len() >= 21);

        let mut ids = HashSet::new();
        for a in &catalog {
            assert!(!a.id.trim().is_empty());
            assert!(ids.insert(a.id.clone()), "Duplicate builtin agent id: {}", a.id);
            assert!(!a.display_name.trim().is_empty());
            assert!(matches!(
                a.rules_mapping.mode.as_str(),
                "" | "none" | "symlink" | "copy"
            ));
            for rt in &a.rules_mapping.targets {
                assert!(
                    !rt.contains("/rules/") && !rt.contains("/Rules/"),
                    "Agent {} must not store global AGENTS.md under a rules/ directory: {rt}",
                    a.id
                );
            }
            assert!(matches!(
                a.skills_mapping.mode.as_str(),
                "" | "none" | "per_skill_symlink" | "dir_symlink" | "yaml_array_inject"
            ));
            for t in &a.mcp_mapping.targets {
                assert!(matches!(t.format.as_str(), "json" | "jsonc" | "toml" | "yaml"));
                assert!(!t.root_key.trim().is_empty());
            }
        }
        for required in [
            "grok-build",
            "cursor",
            "openclaw",
            "copilot-cli",
            "cline",
            "roo-code",
            "kiro",
            "amp",
            "goose",
            "factory-droid",
        ] {
            assert!(ids.contains(required), "Missing required built-in adapter: {required}");
        }

        // Verify load_manifest migrates v1.0.11 `cursor_mdc` / `rules/` entries to native root AGENTS.md symlinks
        // and moves Grok Build to `~/.grok/AGENTS.md`, `~/.grok/skills`, and `~/.grok/config.toml`.
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        let reg = vault.join("registry");
        fs::create_dir_all(&reg).unwrap();
        let legacy_yaml = r#"schema_version: 1
global_disabled_skills: []
mcp_server:
  server_id: memorydeck-memory
  engine: memorydeck-fts5
  fallback_engine: memorydeck-fts5
  project_name: memory
  index_dir: ~/.memorydeck/index
  ollama_url: http://127.0.0.1:11434
  embedding_model: nomic-embed-text
agents:
- id: cursor
  display_name: Cursor
  icon: layers
  enabled: true
  detect_paths:
  - ~/.cursor
  detect_cli: cursor
  rules_mapping:
    mode: cursor_mdc
    source: AGENTS.md
    targets:
    - ~/.cursor/rules/memorydeck-agents.mdc
  skills_mapping:
    mode: per_skill_symlink
    targets:
    - ~/.cursor/skills
  memory_mapping:
    mode: none
  mcp_mapping:
    targets:
    - config_path: ~/.cursor/mcp.json
      format: json
      root_key: mcpServers
      entry_style: standard
- id: grok-build
  display_name: Grok Build
  icon: sparkles
  enabled: true
  detect_paths:
  - /Applications/Grok Build.app
  - ~/.grok
  detect_cli: grok
  rules_mapping:
    mode: cursor_mdc
    source: AGENTS.md
    targets:
    - ~/.cursor/rules/memorydeck-agents.mdc
  skills_mapping:
    mode: per_skill_symlink
    targets:
    - ~/.grok/skills
    - ~/.cursor/skills
  memory_mapping:
    mode: none
  mcp_mapping:
    targets:
    - config_path: ~/.cursor/mcp.json
      format: json
      root_key: mcpServers
      entry_style: standard
"#;
        fs::write(reg.join("agents.manifest.yaml"), legacy_yaml).unwrap();

        let loaded = load_manifest(&vault).unwrap();
        let cursor = loaded.agents.iter().find(|a| a.id == "cursor").unwrap();
        assert!(cursor.enabled);
        assert_eq!(cursor.rules_mapping.mode, "symlink");
        assert_eq!(cursor.rules_mapping.targets, vec!["~/.cursor/AGENTS.md".to_string()]);

        let grok = loaded.agents.iter().find(|a| a.id == "grok-build").unwrap();
        assert!(grok.enabled);
        assert_eq!(grok.rules_mapping.mode, "symlink");
        assert_eq!(grok.rules_mapping.targets, vec!["~/.grok/AGENTS.md".to_string()]);
        assert_eq!(grok.skills_mapping.targets, vec!["~/.grok/skills".to_string()]);
        assert_eq!(grok.mcp_mapping.targets[0].config_path, "~/.grok/config.toml");
        assert_eq!(grok.mcp_mapping.targets[0].format, "toml");
        assert_eq!(grok.mcp_mapping.targets[0].root_key, "mcp_servers");
    }
}
