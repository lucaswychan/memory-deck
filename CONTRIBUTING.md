# Contributing to MemoryDeck

Contributions are welcome — especially new agent adapters, MCP retrieval improvements, and macOS UX polish!

## Adding a New AI Coding Agent Adapter

Most new agents only need a single declarative entry in `builtin_agent_catalog()` inside [`src-tauri/src/manifest.rs`](src-tauri/src/manifest.rs):

```rust
AgentAdapter {
    id: "my-agent".to_string(),
    display_name: "My AI Agent".to_string(),
    icon: "terminal".to_string(),
    enabled: false, // New adapters default to disabled until auto-discovered / connected
    detect_paths: vec!["~/.my-agent".to_string()],
    detect_cli: Some("my-agent".to_string()),
    rules_mapping: RulesMapping {
        mode: "symlink".to_string(),
        source: "AGENTS.md".to_string(),
        targets: vec!["~/.my-agent/AGENTS.md".to_string()],
    },
    skills_mapping: SkillsMapping {
        mode: "per_skill_symlink".to_string(),
        targets: vec!["~/.my-agent/skills".to_string()],
        yaml_path: None,
        disabled_skills: vec![],
    },
    memory_mapping: MemoryMapping::default(),
    mcp_mapping: McpMapping {
        targets: vec![McpTarget {
            config_path: "~/.my-agent/mcp.json".to_string(),
            format: "json".to_string(), // "json" | "jsonc" | "toml" | "yaml"
            root_key: "mcpServers".to_string(),
            entry_style: "standard".to_string(), // "standard" | "opencode"
        }],
    },
}
```

## Running Tests Locally

```bash
# TypeScript & Vite frontend check
npm run build

# Rust unit & integration tests (JSON/TOML/YAML merges, backups, graph, FTS5)
cd src-tauri && cargo test --lib
```

## Guidelines
- Never break comment/key preservation in `config_merge.rs`; add a unit test for every new config format or entry style.
- Keep `AGENTS.md` templates lean (< 100 lines) and never write machine-local SQLite files inside `~/agent_memory`.
- Always create a backup via `BackupSession` before mutating or symlinking user dotfiles.
