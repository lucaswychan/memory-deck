<div align="center">

<img src="docs/assets/hero-banner.png" alt="MemoryDeck — One local memory bank and knowledge base for all AI agents" width="100%" />

# MemoryDeck

**One local memory bank and knowledge base for all AI agents.**

An 11 MB native macOS app, menu bar utility, and zero-dependency Rust Hybrid MCP server that unifies your **shared agent memory** (`02_memory/`, rules, skills, task claims, journals) and your **structured research knowledge base** (`06_sources/` for papers, reports, articles, and docs) in plain `~/agent_vault` Markdown — wired automatically across Claude Code, Codex, Antigravity, Gemini CLI, Gemini Web & Mobile, Hermes, Cursor, Pi, Zed, OpenCode, Windsurf, and VS Code Copilot.

[Product Page](https://lucaswychan.github.io/memory-deck/) · [Install in 10s](#install-in-10-seconds) · [Memory + Knowledge Base](#memory-bank--knowledge-base) · [Official Skills](#official-built-in-agent-skills-skills) · [Benchmarks](#measured-token--latency-savings) · [Gemini App Guide](#connecting-the-gemini-web--mobile-app)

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

Downloads `MemoryDeck.app` (11 MB), links `memorydeck` + `memorydeck-mcp` into your `PATH`, initializes `~/agent_vault` with official skills, connects every detected agent with automatic backups, and launches the app.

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

## Memory Bank + Knowledge Base

When you work across multiple AI agents, both your **working memory** and your **research knowledge** fragment across isolated chat histories and dotfiles.

**MemoryDeck keeps everything in one local, Obsidian-compatible Markdown folder (`~/agent_vault`) cleanly separated by purpose:**

| Layer | Vault Directory | What Lives Here |
|---|---|---|
| **Global Contract & Root Context** | `AGENTS.md`, `MEMORY.md`, `USER.md`, `01_context/` | Shared engineering rules, user profile, and system patterns synced to every agent. |
| **Agent Memory Bank** | `02_memory/{decisions,facts,lessons}/` | Distilled architectural decisions (with atomic `supersedes`), verified facts, and lessons learned. |
| **Portable Agent Skills** | `03_skills/<skill>/SKILL.md` | Reusable `agentskills.io` playbooks synced across every connected agent with zero duplication. |
| **Live Coordination & Presence** | `04_progress/claims/`, `04_progress/devices/` | Atomic per-task agent locks and multi-Mac presence manifests. |
| **Scoped Session Journals** | `05_journals/<host>/<agent>/` | Collision-free worklogs written per machine and agent. |
| **Research Knowledge Base** | `06_sources/` | Dedicated library of organized papers, PDFs, reports, blog posts, docs, and book notes cited from memory via `[[06_sources/<slug>]]`. |

### Why Teams & Builders Switch to MemoryDeck

- **Silent Auto-Discovery & Zero-Token Wiring:** Install a new AI agent tomorrow — MemoryDeck detects it, backs up existing dotfiles to `~/.memorydeck/backups/`, and merges JSON, JSONC, TOML, or YAML without touching your other MCP servers.
- **Ultra-Lean 11 MB Native macOS App:** Built in Rust + Tauri v2 with zero-dependency loopback HTTP, LTO-stripped binaries, and code-split React views. 7 focused tabs (`Home`, `Agents`, `Playbooks`, `Memory`, `Sources`, `Devices`, `Sync`) + `⌘K` palette and `⌘1`–`⌘7` shortcuts.
- **Native Rust Hybrid MCP (`memorydeck-mcp`, 2.6 MB):** Runs both **stdio JSON-RPC 2.0** (for desktop/CLI agents) and **Streamable HTTP with built-in OAuth 2.1 + PKCE + Dynamic Client Registration** (`--http --port 7842`, for the Gemini web/mobile app). Combines **SQLite FTS5 BM25** with **local Ollama vectors** via Reciprocal Rank Fusion (RRF), without ever mutating your Markdown files.
- **One-Click Multi-Mac Sync (`Devices` Tab):** Pair your Mac mini and MacBook with zero terminal commands, sync every linked device in one click, and view connected cloud apps alongside linked Macs.
- **Obsidian Optional:** `~/agent_vault` opens directly in Obsidian for Graph View and Bases whenever you want, while MemoryDeck runs completely standalone without Obsidian installed.

---

## Measured Token & Latency Savings

Benchmarked locally on Apple Silicon against a standard 16-tool Python Markdown MCP server (`basic-memory`) on the same vault:

| Metric | Typical 16-Tool MCP | **MemoryDeck v1.0 (4 Unified Tools)** | Improvement |
|---|---:|---:|---:|
| **MCP Tool Schema Tax / Turn** | ~2,150 tok | **476 tok** | **−78%** |
| **Root `AGENTS.md` / Turn** | ~610 tok | **293 tok** | **−52%** |
| **Search Payload (`k=5`)** | 862 tok | **271 tok** | **−69%** |
| **Warm Hybrid Query (FTS5 + Ollama RRF)** | 1,839 ms | **41 ms** | **44× faster** |
| **Cold MCP Handshake** | 8,283 ms | **64 ms** | **129× faster** |
| **macOS App Bundle Size** | Electron (~180 MB) | **11 MB (2.6 MB MCP binary)** | **16× lighter** |

### 4 Unified Multiplexed MCP Tools

| Tool | Capabilities |
|---|---|
| `memorydeck_find` | `mode`: `search` (Hybrid FTS5 + Ollama RRF), `list`, `backlinks`, `status` across both `02_memory/` and `06_sources/` |
| `memorydeck_read` | Token-bounded note reader with `section` heading extraction, `lines="1-45"`, and `max_chars` cap |
| `memorydeck_write` | Save distilled `decision`, `fact`, `lesson` (`02_memory/`, with atomic `supersedes`), reference `source` (`06_sources/`), or scoped `journal` |
| `memorydeck_claim` | Atomic per-task locks in `04_progress/claims/` (`op`: `list \| lock \| release \| rm`) |

*(Legacy `vault_find` / `vault_read` / `vault_write` / `vault_claim` aliases remain accepted for backwards compatibility.)*

### Official Built-In Agent Skills (`skills/`)

Installing MemoryDeck automatically seeds and links both official `agentskills.io` playbooks across every connected agent, or you can install them directly from GitHub:

```bash
npx skills add lucaswychan/memory-deck
```

| Skill | Purpose |
|---|---|
| **`memorydeck-vault-hygiene`** | Teaches agents token-minimal recall, atomic task claims, scoped journals, Hermes budget safety, and clean separation of `02_memory/` vs `06_sources/`. |
| **`memorydeck-source-ingest`** | Turns any raw paper, PDF, research report, blog post, doc, transcript, or book note into a graph-linked Obsidian Markdown reference in `06_sources/` with strict zero-fabrication rules. |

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

The consumer **Gemini app** (`gemini.google.com` & mobile) connects to custom MCP servers over **Streamable HTTP + OAuth 2.1**. MemoryDeck ships zero-dependency **OAuth 2.1 (PKCE S256 + RFC 7591 Dynamic Client Registration)** built directly into `memorydeck-mcp`:

1. Start the local HTTP MCP server locked by your private passcode:
   ```bash
   TOKEN="$(openssl rand -hex 24)"
   echo "Save your MemoryDeck passcode: $TOKEN"
   memorydeck-mcp --http --port 7842 --token "$TOKEN"
   ```
2. Expose `127.0.0.1:7842` over HTTPS via Cloudflare Tunnel or Tailscale Funnel:
   ```bash
   cloudflared tunnel --url http://127.0.0.1:7842
   # or: tailscale funnel 7842
   ```
3. In Gemini (**Settings → Connected Apps → Custom apps → Add**):
   - **Endpoint URL:** `https://<your-tunnel-host>/mcp`
   - Complete the MemoryDeck OAuth consent page in your browser using your private passcode. Connected cloud apps appear automatically in MemoryDeck's **Devices** tab with one-click revocation.

*(Using standalone **Gemini CLI** in the terminal instead? Enable **Gemini CLI** in MemoryDeck's **Agents** tab — it wires `~/.gemini/settings.json` and `~/.gemini/GEMINI.md` automatically over local stdio.)*

---

## Multi-Mac Sync (Zero CLI)

1. On your primary Mac, open MemoryDeck → **Devices** and click **Enable Peer Sync**, then copy its Pairing ID.
2. On your second Mac, open MemoryDeck and click **Link to an existing Mac instead**, exchange Pairing IDs, and wait for `~/agent_vault` to sync cleanly (local agents wire automatically with zero file conflicts).
3. Click **Sync all devices** anytime from the **Devices** tab, Menu Bar popover, or `⌘K`.
   - `.stignore` keeps `.git` and `*.db` isolated per Mac automatically; your Primary Host owns Git snapshots while Companion Macs stay conflict-free.
   - Prefer headless SSH setup? An optional `bootstrap_secondary_mac.sh` export is available under **Sync → Advanced**.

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
memorydeck mcp --http --port 7842  # Start Streamable HTTP + OAuth 2.1 MCP endpoint
```

---

## Open-Core Editions

- **Core (MIT — Free Forever):** Complete 11 MB local macOS app, native Rust Hybrid MCP (stdio + Streamable HTTP + OAuth 2.1), dedicated `02_memory/` + `06_sources/` knowledge base, official skills, 12+ agent adapters, one-click multi-Mac Peer Sync, and dotfile backup/restore.
- **Pro (Early Access — $29 one-time):** Apple-notarized builds with silent auto-updates, zero-config end-to-end encrypted iCloud/S3 Mac sync, and encrypted vault snapshots.
- **Teams (Early Access — $12/seat/mo):** Shared team vaults and research libraries, signed company playbooks, audit trails, and Linux/Windows CLI parity.

---

## Safety & Privacy

- **Backup Before Every Write:** Every touched file or symlink is snapshotted under `~/.memorydeck/backups/<timestamp>/` with 1-click restore.
- **Surgical Config Merging:** Comment-preserving `toml_edit` (TOML), deep JSON/JSONC merges, and round-trip-verified YAML updates preserve all your existing settings.
- **100% Local:** Zero telemetry, zero analytics, zero cloud lock-in.

## License

MIT © 2026 Lucas Chan
