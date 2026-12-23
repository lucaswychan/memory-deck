# MemoryDeck

Local-first macOS Dashboard & Menu Bar application (Tauri v2 + Rust + React + Tailwind) that manages a shared Obsidian Markdown Memory Vault (`~/agent_vault`), Skills, Global Rules, Atomic Task Claims, and Local MCP wiring dynamically across multiple AI coding agents and multiple Macs.

## Architecture

- **Obsidian Vault (`~/agent_vault`)**: Plain Markdown synced peer-to-peer via Syncthing (`.stignore` excludes `.git`, Obsidian workspace JSON, and all SQLite files).
- **Dynamic Adapter Registry (`~/agent_vault/registry/agents.manifest.yaml`)**: Declarative adapters for OpenAI Codex, Google Antigravity, Nous Research Hermes Agent, Claude Code, Pi, Cursor, OpenCode, and any custom agent added via YAML or the UI.
- **Backup-First Surgical Config Engine**: Takes timestamped backups under `~/.memorydeck/backups/<timestamp>/` before every write or symlink replacement; uses `serde_json`, `toml_edit`, and comment-preserving surgical YAML merges so existing user MCP servers and settings remain intact.
- **Local Isolated MCP Index (`~/.memorydeck/index/`)**: Runs `basic-memory` via absolute `uvx` path (outside synced folders) with a built-in Rust SQLite FTS5 MCP binary (`memorydeck-mcp`) fallback.

## Development & Release Builds

```bash
# Development mode (hot reload UI + Rust backend)
npm run tauri:dev

# Run Rust unit & integration tests (JSON/TOML/YAML merges, backups, compact compiler)
cd src-tauri && cargo test

# Build standalone macOS .app bundle
npm run tauri:build

# Build both standalone .app and headless-safe drag-to-Applications .dmg
npm run build:dmg
```

The standalone macOS bundle is emitted at:
- `src-tauri/target/release/bundle/macos/MemoryDeck.app`
- `src-tauri/target/release/bundle/dmg/MemoryDeck_0.1.0_aarch64.dmg`

## CLI Utilities

```bash
memorydeck-cli status
memorydeck-cli sync
memorydeck-cli health-check
memorydeck-cli search "Notion API pitfalls"
memorydeck-cli snapshot --agent memorydeck
memorydeck-cli export-bootstrap
```
