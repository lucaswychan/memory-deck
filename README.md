<div align="center">

<img src="docs/assets/hero-banner.png" alt="MemoryDeck — One local memory folder for every AI coding agent" width="100%" />

# MemoryDeck

**One local Markdown memory folder for every AI coding agent.**

A native macOS app, menu bar utility, and Rust Hybrid MCP server that keeps your rules, playbooks, and project decisions in plain `~/agent_vault` Markdown — wired automatically across Claude Code, Codex, Antigravity, Gemini CLI, Hermes, Cursor, Pi, Zed, OpenCode, Windsurf, VS Code Copilot, and the Gemini web/mobile app.

[Product Page](https://lucaswychan.github.io/memory-deck/) · [Install in 10s](#install-in-10-seconds) · [Benchmarks](#measured-token--latency-savings) · [Gemini App MCP Guide](#connecting-the-gemini-web--mobile-app) · [Multi-Mac Sync](#multi-mac-sync)

</div>

---

## Install in 10 Seconds

### Homebrew (macOS Apple Silicon)

```bash
brew tap lucaswychan/memory-deck https://github.com/lucaswychan/memory-deck
brew install --cask memorydeck
```

*(Until notarized Pro builds ship, add `--no-quarantine` if macOS prompts on first launch.)*

### 1-Line Installer (`curl`)

```bash
curl -fsSL https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh | bash
```

Downloads `MemoryDeck.app`, links `memorydeck` + `memorydeck-mcp` into your `PATH`, initializes `~/agent_vault`, connects every detected agent with automatic backups, and launches the app.

### `npx` (Zero-Dependency Launcher)

```bash
npx github:lucaswychan/memory-deck install
npx github:lucaswychan/memory-deck status
```

### Build from Source

```bash
git clone https://github.com/lucaswychan/memory-deck.git
cd memory-deck
npm install
npm run build:dmg
```

*(Optional local semantic search: `ollama pull nomic-embed-text`.)*

---

## What MemoryDeck Solves

When you use more than one AI coding agent, context fragments fast: `AGENTS.md` and `CLAUDE.md` drift apart, `SKILL.md` playbooks get copied into four dotfiles, lessons learned in Claude Code vanish when you open Codex, and typical 16-tool MCP servers burn 2,000+ tokens on every turn.

**MemoryDeck keeps everything in plain Markdown (`~/agent_vault`) and wires every agent deterministically with zero LLM tokens:**

- **Silent Background Sync & Auto-Discovery:** Install a new agent tomorrow — MemoryDeck detects it, backs up existing configs to `~/.memorydeck/backups/`, and merges JSON, JSONC, TOML, or YAML without touching your other MCP servers.
- **Native Rust Hybrid MCP (`memorydeck-mcp`):** Single compiled binary bundled inside `MemoryDeck.app`. Runs both **stdio JSON-RPC 2.0** (for desktop/CLI agents) and **Streamable HTTP** (`--http --port 7842`, for the Gemini web/mobile app and remote clients). Combines **SQLite FTS5 BM25** with **local Ollama vectors** via Reciprocal Rank Fusion (RRF), without ever mutating your Markdown files.
- **Calm macOS Dashboard & Menu Bar App:** 7 focused views (`Home`, `Agents`, `Playbooks`, `Memory`, `Sources`, `Devices`, `Sync`) + `⌘K` command palette, rendered Markdown reader, interactive wikilink constellation, one-click multi-Mac sync, Hermes character budget guards (`2,200` / `1,375`), atomic task locks, and side-by-side Syncthing conflict resolution.
- **Obsidian Optional:** `~/agent_vault` is a valid Obsidian vault out of the box, but MemoryDeck works standalone without Obsidian installed.

---

## Measured Token & Latency Savings

Benchmarked locally on Apple Silicon against a standard 16-tool Python Markdown MCP server (`basic-memory`) on the same vault:

| Metric | Typical 16-Tool MCP | **MemoryDeck v1.0 (4 Multiplexed Tools)** | Savings |
|---|---:|---:|---:|
| **MCP Tool Schema Tax / Turn** | ~2,150 tok | **476 tok** | **−78%** |
| **Root `AGENTS.md` / Turn** | ~610 tok | **293 tok** | **−52%** |
| **Search Payload (`k=5`)** | 862 tok | **271 tok** | **−69%** |
| **Warm Hybrid Query (FTS5 + Ollama RRF)** | 1,839 ms | **41 ms** | **44× faster** |
| **Cold MCP Handshake** | 8,283 ms | **91 ms** | **91× faster** |

### 4 Unified Multiplexed MCP Tools

| Tool | Capabilities |
|---|---|
| `memorydeck_find` | `mode`: `search` (Hybrid FTS5 + Ollama RRF), `list`, `backlinks`, `status` |
| `memorydeck_read` | Token-bounded note reader with `section` heading extraction, `lines="1-45"`, and `max_chars` cap |
| `memorydeck_write` | Save distilled `decision`, `fact`, `lesson` (`02_memory/`, with atomic `supersedes`), reference `source` (`06_sources/`), or scoped `journal` |
| `memorydeck_claim` | Atomic per-task locks in `04_progress/claims/` (`op`: `list \| lock \| release \| rm`) |

*(Legacy `vault_find` / `vault_read` / `vault_write` / `vault_claim` aliases remain accepted for backwards compatibility.)*

### Official Built-In Agent Skills (`skills/`)

Installing MemoryDeck automatically installs and links both official `agentskills.io` playbooks across every connected agent, or you can install them directly from GitHub:

```bash
npx skills add lucaswychan/memory-deck
```

| Skill | Purpose |
|---|---|
| **`memorydeck-vault-hygiene`** | Teaches agents token-minimal recall, atomic claims, scoped journals, Hermes budget safety, and separation of `02_memory/` vs `06_sources/`. |
| **`memorydeck-source-ingest`** | Organizes raw papers, PDFs, reports, blog posts, docs, or transcripts into graph-linked Markdown reference notes in `06_sources/` with zero fabrication. |

---

## Built-In Agent Adapters (12 + Custom YAML)

Every adapter lives in `~/agent_vault/registry/agents.manifest.yaml` and can be toggled or extended in the app:

| Agent | Rules | Skills | MCP Config |
|---|---|---|---|
| **Claude Code** | `~/.claude/CLAUDE.md` | `~/.claude/skills/*` | `~/.claude.json` |
| **Claude Desktop** | — | — | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| **OpenAI Codex** | `~/.codex/AGENTS.md` | `~/.codex/skills/*` | `~/.codex/config.toml` (`toml_edit`) |
| **Google Antigravity** | `~/.gemini/AGENTS.md` | `~/.gemini/config/skills/*` | `~/.gemini/config/mcp_config.json` |
| **Gemini CLI** | `~/.gemini/GEMINI.md` | `~/.gemini/skills/*` | `~/.gemini/settings.json` |
| **Nous Hermes** | Compact compiler (`2200` / `1375` chars) | `skills.external_dirs` YAML inject | `~/.hermes/config.yaml` |
| **Cursor** | `~/.cursor/AGENTS.md` | `~/.cursor/skills/*` | `~/.cursor/mcp.json` |
| **Pi Coding Agent** | `~/.pi/agent/AGENTS.md` | `~/.pi/agent/skills/*` | `~/.pi/agent/mcp.json` |
| **OpenCode** | `~/.config/opencode/AGENTS.md` | `~/.config/opencode/skills/*` | `~/.config/opencode/opencode.jsonc` |
| **Windsurf** | `~/.codeium/windsurf/memories/global_rules.md` | `~/.codeium/windsurf/skills/*` | `~/.codeium/windsurf/mcp_config.json` |
| **Zed Editor** | `~/.config/zed/AGENTS.md` | — | `~/.config/zed/settings.json` (`context_servers`) |
| **VS Code Copilot** | — | — | `~/Library/Application Support/Code/User/mcp.json` (`servers`) |

---

## Connecting the Gemini Web & Mobile App

The consumer **Gemini app** (`gemini.google.com` & mobile) connects to custom MCP servers over **Streamable HTTP** (not local stdio). MemoryDeck ships Streamable HTTP built directly into `memorydeck-mcp`:

1. Start the local HTTP MCP server with a strong Bearer token:
   ```bash
   TOKEN="$(openssl rand -hex 24)"
   echo "Save this token: $TOKEN"
   memorydeck-mcp --http --port 7842 --token "$TOKEN"
   ```
2. Expose `127.0.0.1:7842` over HTTPS (e.g. Tailscale Funnel or Cloudflare Tunnel):
   ```bash
   tailscale funnel 7842
   # -> https://<your-mac>.<tailnet>.ts.net/mcp
   ```
3. In Gemini (`gemini.google.com/customize/connectors` → **Settings → Connected Apps → Custom apps → Add**):
   - **Endpoint URL:** `https://<your-mac>.<tailnet>.ts.net/mcp`
   - **Authentication:** Bearer token (`$TOKEN`)

*(Using standalone **Gemini CLI** in the terminal instead? Just enable **Gemini CLI** in MemoryDeck's **Agents** view — it wires `~/.gemini/settings.json` and `~/.gemini/GEMINI.md` automatically over local stdio.)*

---

## CLI Reference

```bash
memorydeck init --auto-sync        # Initialize ~/agent_vault and wire all detected agents
memorydeck status                  # Live agent status and token/Hermes budgets
memorydeck sync [agent_id]         # Repair symlinks and surgical MCP configs
memorydeck search "query"          # Run local Hybrid FTS5 + Ollama RRF search
memorydeck reindex                 # Rebuild machine-local SQLite FTS5 & vector index
memorydeck health-check            # Verify stdio MCP JSON-RPC handshake
memorydeck snapshot [message]      # Commit a Git snapshot on primary_historian
memorydeck mcp --http --port 7842  # Start Streamable HTTP MCP endpoint
```

---

## Multi-Mac Sync

1. Sync `~/agent_vault` peer-to-peer between Macs with **Syncthing** over LAN or Tailscale.
   - `.stignore` blocks `.git`, `.obsidian/workspace*.json`, and `*.db`/`*.sqlite*` automatically so SQLite indexes stay local per Mac and `.git` never collides.
   - Your primary Mac (`primary_historian`) runs scheduled Git snapshots; secondary Macs (`secondary_node`) never mutate `.git`.
2. On your MacBook, install MemoryDeck and run the 1-command bootstrapper:
   ```bash
   bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh
   ```

---

## Open-Core Editions

- **Core (MIT — Free Forever):** Complete local macOS app, native Rust Hybrid MCP (stdio + Streamable HTTP), 12+ agent adapters, Syncthing/Git Historian multi-Mac workflow, and dotfile backup/restore.
- **Pro (Early Access — $29 one-time):** Apple-notarized builds with silent auto-updates, zero-config end-to-end encrypted iCloud/S3 Mac sync, and encrypted vault snapshots.
- **Teams (Early Access — $12/seat/mo):** Shared team vaults, signed company playbooks, audit trails, and Linux/Windows CLI parity.

---

## Safety & Privacy

- **Backup Before Every Write:** Every touched file or symlink is snapshotted under `~/.memorydeck/backups/<timestamp>/` with 1-click restore.
- **Surgical Config Merging:** Comment-preserving `toml_edit` (TOML), deep JSON/JSONC merges, and round-trip-verified YAML updates preserve all your existing settings.
- **100% Local:** Zero telemetry, zero analytics, zero cloud dependency.

## License

MIT © 2026 Lucas Chan
