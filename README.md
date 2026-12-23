<div align="center">

<img src="docs/assets/hero-banner.png" alt="MemoryDeck — One Local Memory Bank for Every AI Coding Agent" width="100%" />

# MemoryDeck

### **One Local Memory Bank for Every AI Coding Agent.**

*A blazing-fast, local-first macOS Dashboard, Menu Bar app & native Rust Hybrid MCP engine that unifies memory, skills, global rules, atomic task locks, and multi-Mac sync across Codex, Claude Code, Google Antigravity, Hermes, Cursor, Pi, OpenCode, Windsurf — and any agent you install tomorrow.*

[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%2F%20Intel-111827?style=for-the-badge&logo=apple&logoColor=white)](#quickstart)
[![Tauri v2 + Rust](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust-6366f1?style=for-the-badge&logo=rust&logoColor=white)](#architecture)
[![MCP Native](https://img.shields.io/badge/MCP-Hybrid%20FTS5%20%2B%20Ollama%20RRF-0284c7?style=for-the-badge)](#native-rust-hybrid-mcp-memorydeck-mcp)
[![Zero Cloud](https://img.shields.io/badge/Privacy-100%25%20Local%20%26%20Zero--Token%20Sync-10b981?style=for-the-badge)](#safety--privacy-guarantees)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)](LICENSE)

[Quickstart](#quickstart) · [Why MemoryDeck?](#why-memorydeck) · [Supported Agents](#supported-agents) · [Native Rust Hybrid MCP](#native-rust-hybrid-mcp-memorydeck-mcp) · [Multi-Mac Sync](#multi-mac-sync-mac-mini--macbook) · [Contributing](CONTRIBUTING.md)

</div>

---

## The Problem

If you code with **more than one AI agent** (Codex, Claude Code, Antigravity, Cursor, Hermes, Pi, OpenCode, Windsurf), your context is fractured:

- You duplicate `AGENTS.md`, `CLAUDE.md`, and custom instructions in five different dotfiles.
- Skills (`SKILL.md`) drift out of sync across `~/.codex`, `~/.claude`, `~/.gemini`, and `~/.hermes`.
- A lesson learned in Claude Code is invisible to Codex five minutes later.
- Cloud "AI memory" SaaS tools charge monthly fees, lock your knowledge in proprietary databases, and send your private code patterns off-device.
- Running parallel agents across a **Mac mini** and **MacBook** corrupts `.git` locks and SQLite databases over sync folders.

## The Solution: **MemoryDeck**

**MemoryDeck** turns a plain, human-readable **Obsidian-compatible Markdown folder (`~/agent_vault`)** into a **unified, zero-token operating layer** for every AI coding agent you use:

- **1-Click Sync All Setup & Auto-Discovery:** Install Claude Code, Pi, Cursor, or Windsurf tomorrow -> MemoryDeck detects it automatically and offers a **1-click "Connect & Sync"** button in both the Dashboard and macOS Menu Bar.
- **Native Rust Hybrid MCP (`memorydeck-mcp`):** Zero Python, zero `uvx` lag, zero cloud lock-in. Combines **SQLite FTS5 BM25** + **local Ollama embeddings** (`nomic-embed-text`) via **Reciprocal Rank Fusion (RRF)** in a single self-contained native binary. Never mutates your Markdown files.
- **Interactive Knowledge Graph & `⌘K` Command Palette:** Explore `[[wikilinks]]`, `ADR` supersession lineages, live agent telemetry, and run hybrid search without even needing Obsidian.app installed (though `~/agent_vault` opens directly in Obsidian anytime you want!).
- **Multi-Mac Safe by Design:** Peer-to-peer Markdown sync over Syncthing (LAN / Tailscale) with `.stignore` guarding `.git` and SQLite files, single `primary_historian` Git snapshots, and a 1-command MacBook bootstrapper.

---

## Why MemoryDeck?

| Capability | Scattered Dotfiles | Cloud AI Memory SaaS | **MemoryDeck** |
|---|:---:|:---:|:---:|
| **100% Local Plain Markdown (`~/agent_vault`)** | Partial | ❌ Proprietary DB | ✅ **Obsidian-native** |
| **Zero-Token OS Wiring (Symlinks + Surgical Config Merge)** | ❌ Manual | ❌ LLM prompt tax | ✅ **Deterministic Rust** |
| **1-Click Auto-Discover New Agents** | ❌ | ❌ | ✅ **Dashboard & Menu Bar** |
| **Native Hybrid Search (FTS5 + Local Ollama Vectors)** | ❌ | Cloud only | ✅ **Built-in Rust RRF** |
| **Surgical JSON / TOML / YAML Preservation + Backups** | ❌ | N/A | ✅ **1-Click Restore** |
| **Hermes Character Budget Guard (`2,200` / `1,375`)** | ❌ Silent truncation | ❌ | ✅ **Live Gauges & Compiler** |
| **Multi-Agent Atomic Task Locks & Scoped Journals** | ❌ Merge conflicts | ❌ | ✅ **Conflict-Free Design** |
| **Multi-Mac Safe (Mac mini Historian + MacBook Node)** | ❌ Corrupts `.git`/DB | Cloud | ✅ **Syncthing + 1-Liner** |
| **Cost** | Free | $20–$50/mo | ✅ **Free & Open Source (MIT)** |

---

## Architecture

```mermaid
flowchart LR
    subgraph Agents["AI Coding Agents (Auto-Detected)"]
        A1["OpenAI Codex"]
        A2["Claude Code & Desktop"]
        A3["Google Antigravity"]
        A4["Nous Hermes Agent"]
        A5["Cursor · Pi · OpenCode · Windsurf · Custom"]
    end

    subgraph Engine["MemoryDeck Native macOS App (Tauri v2 + Rust)"]
        AD["Declarative Adapter Engine<br/>(agents.manifest.yaml)<br/>Backup-First JSON/TOML/YAML Merge"]
        MCP["memorydeck-mcp (Rust)<br/>SQLite FTS5 BM25 + Local Ollama RRF<br/>10 Structured Vault Tools"]
        UI["macOS Dashboard + Menu Bar<br/>⌘K Palette · Knowledge Graph · Watcher"]
    end

    subgraph LocalState["Machine-Local State (~/.memorydeck)"]
        IDX["~/.memorydeck/index/<br/>memorydeck_fts5.db (Never Synced)"]
        BKP["~/.memorydeck/backups/<br/>Timestamped 1-Click Restore"]
    end

    subgraph Vault["Unified Markdown Memory Bank (~/agent_vault)"]
        V1["AGENTS.md · MEMORY.md · USER.md"]
        V2["02_memory/{decisions,facts,lessons}"]
        V3["03_skills/<skill>/SKILL.md"]
        V4["04_progress/claims/ · 05_journals/<host>/<agent>/"]
    end

    subgraph Sync["Multi-Mac Topology"]
        M1["Primary Historian (Mac mini)<br/>Owns .git Commits & LaunchAgent"]
        M2["Secondary Node (MacBook)<br/>Syncthing Markdown · Local Index"]
    end

    Agents <-->|"Symlinks + Surgical Configs"| AD
    Agents <-->|"Stdio JSON-RPC 2.0"| MCP
    AD --> BKP
    AD <--> Vault
    MCP <--> IDX
    MCP <--> Vault
    UI <--> AD
    UI <--> Vault
    Vault <-->|"Syncthing (.stignore blocks .git & *.db)"| Sync
```

---

## Supported Agents

MemoryDeck is **never hardcoded**. Every agent lives declaratively in `~/agent_vault/registry/agents.manifest.yaml` — and you can register any future agent in seconds via YAML or the **+ Add Custom Agent** modal.

| Agent | Rules Sync | Skills Sync | Memory Hook | Surgical MCP Config |
|---|---|---|---|---|
| **OpenAI Codex** | `~/.codex/AGENTS.md` (symlink) | `~/.codex/skills/*` | MCP | `~/.codex/config.toml` (`toml_edit`, comments preserved) |
| **Claude Code** | `~/.claude/CLAUDE.md` (symlink) | `~/.claude/skills/*` | Vault pointer note | `~/.claude.json` (`mcpServers` deep merge) |
| **Claude Desktop** | — | — | MCP | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| **Google Antigravity** | `~/.gemini/AGENTS.md` + `config/AGENTS.md` | `~/.gemini/config/skills/*` + `~/.agents/skills/*` | MCP | `~/.gemini/config/mcp_config.json` + `antigravity/mcp_config.json` |
| **Nous Hermes Agent** | — | `skills.external_dirs` YAML inject *(bundled skills intact!)* | Compact compiler (`2,200` / `1,375` char guard) | `~/.hermes/config.yaml` (comment-preserving YAML merge) |
| **Cursor** | `~/.cursor/AGENTS.md` | `~/.cursor/skills/*` | MCP | `~/.cursor/mcp.json` |
| **Pi Coding Agent** | `~/.pi/agent/AGENTS.md` | `~/.pi/agent/skills/*` | MCP | `~/.pi/agent/mcp.json` |
| **OpenCode** | `~/.config/opencode/AGENTS.md` | `~/.config/opencode/skills/*` | MCP | `~/.config/opencode/opencode.jsonc` (`mcp` local schema) |
| **Windsurf IDE** | `~/.codeium/windsurf/memories/global_rules.md` | `~/.codeium/windsurf/skills/*` | MCP | `~/.codeium/windsurf/mcp_config.json` |
| **Cline · Zed · Continue · Custom** | 1-Click Template / Custom | `per_skill_symlink` / `dir_symlink` / `yaml_array_inject` | Optional | JSON / JSONC / TOML / YAML |

---

## Native Rust Hybrid MCP (`memorydeck-mcp`)

No Python environments, no `uvx` cold-start delays, no surprise frontmatter mutations. `memorydeck-mcp` is compiled into a single native binary bundled inside `MemoryDeck.app`:

- **Instant Keyword Precision:** SQLite FTS5 (`porter unicode61`) with weighted BM25 (5× title boost + `AND`-first with `OR` backfill).
- **Local Semantic Recall:** Automatically detects local **Ollama** (`nomic-embed-text`, `bge-m3`, `mxbai-embed-large`, etc.), incrementally caches normalized `f32` vectors by content hash, and fuses rankings via **Reciprocal Rank Fusion (RRF)**. Falls back seamlessly to sub-5ms FTS5 when Ollama is off.
- **10 Built-In MCP Tools:**

| Tool | Purpose |
|---|---|
| `vault_search` | Hybrid FTS5 BM25 + local Ollama semantic search with `folder` / `status` filters |
| `vault_read_note` | Bounded line-range note reads (`start_line` / `end_line`) to save context tokens |
| `vault_write_memory` | Promote verified `decision`, `fact`, or `lesson` notes with automatic atomic `supersedes` |
| `vault_backlinks` | Traverse incoming/outgoing `[[wikilinks]]` and `superseded_by` lineage |
| `vault_list_notes` | Inventory structured memory metadata without dumping full note bodies |
| `vault_claim_task` | Create collision-guarded atomic locks in `04_progress/claims/<task_id>.md` |
| `vault_release_claim` | Release or delete completed locks |
| `vault_list_claims` | Inspect active locks across all agents and Macs |
| `vault_write_journal` | Write write-isolated `05_journals/<hostname>/<agent_id>/YYYY_MM_DD_<topic>.md` logs |
| `vault_status` | Refresh hybrid index and inspect vector counts + Hermes character budgets |

*(Prefer `basic-memory` via `uvx`? You can still toggle between **Native Rust Hybrid** and **`basic-memory`** anytime inside Agent Registry.)*

---

## Inside the macOS App

- **Menu Bar Tray Popover:** Instant glance at connected agents, newly detected agents ready for 1-click connect, Hermes character budgets, and 1-click Sync / MCP Probe / Git Snapshot.
- **6 Native Views + `⌘K` Command Palette:**
  1. **Overview & Telemetry:** Live agent health cards, "New Agent Detected!" spotlight banner, token/Hermes character budget meters, and interactive Hybrid Search tester.
  2. **Knowledge Graph & Memory Studio:** Interactive SVG topology of `[[wikilinks]]` and `supersedes` edges + structured memory note promoter.
  3. **Dynamic Agent Registry:** Enable/disable adapters, switch MCP engines, inspect target config paths, restore timestamped backups in 1 click, or add custom agents.
  4. **Skills & Rules Matrix:** Validate `agentskills.io` frontmatter (`name`, `description`, relative paths), toggle skills globally or per agent, and edit `AGENTS.md` / `MEMORY.md` / `USER.md` live.
  5. **Live Activity & Atomic Claims:** Real-time Rust `notify` stream of journals & memory notes + stale lock release.
  6. **Multi-Mac Sync & Git Historian:** Live Syncthing REST status, visual side-by-side `*.sync-conflict-*` diff resolver, Git commit timeline, LaunchAgent background snapshot scheduler, and MacBook bootstrapper.

---

## Quickstart

### Prerequisites
- macOS 12+ (Apple Silicon or Intel)
- [Rust](https://rustup.rs/) (`rustup`) & Node.js 20+
- *(Optional)* [Ollama](https://ollama.com/) with `ollama pull nomic-embed-text` for local semantic hybrid search

### Build, Install & Launch from Source

```bash
git clone https://github.com/lucaswychan/MemoryDeck.git
cd MemoryDeck
npm install

# Run in hot-reload dev mode
npm run tauri:dev

# Or build the standalone macOS .app + drag-to-Applications .dmg
npm run build:dmg
```

Open `MemoryDeck.app` -> click **"1-Click Setup: Initialize Vault & Sync All Detected Agents"**. Done in under 5 seconds.

### CLI Usage

```bash
memorydeck-cli status           # Live agent telemetry & budget check
memorydeck-cli auto-sync        # Auto-discover & wire every detected agent in 1 command
memorydeck-cli sync             # Repair currently enabled agents
memorydeck-cli reindex          # Refresh local SQLite FTS5 + Ollama embeddings
memorydeck-cli health-check     # Probe stdio MCP JSON-RPC handshake & tools/list
memorydeck-cli search "query"   # Run live Hybrid RRF search from terminal
memorydeck-cli snapshot         # Commit vault snapshot on primary_historian
memorydeck-cli export-bootstrap # Export ~/agent_vault/scripts/bootstrap_secondary_mac.sh
```

---

## Multi-Mac Sync (Mac mini + MacBook)

1. Sync `~/agent_vault` peer-to-peer between your Macs with **Syncthing** over LAN or Tailscale.
   - Pre-configured `.stignore` automatically blocks `.git`, `.obsidian/workspace*.json`, and `*.db`/`*.sqlite*`.
   - Your primary Mac (`primary_historian`) owns Git history; secondary Macs (`secondary_node`) never touch `.git`.
2. Copy `MemoryDeck.app` to `/Applications` on your secondary Mac and run the 1-command bootstrapper:

```bash
bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh
```

In ~10 seconds, your MacBook configures `secondary_node`, builds its own local SQLite hybrid index in `~/.memorydeck/index/`, backs up existing dotfiles, and wires every detected agent cleanly.

---

## Safety & Privacy Guarantees

- **Backup Before Every Touch:** Every file overwrite or symlink replacement first writes a timestamped snapshot + manifest under `~/.memorydeck/backups/<timestamp>/` with 1-click restore in the UI.
- **Surgical Config Merging:** Uses `toml_edit` (CST/AST comment-preserving TOML), `serde_json` deep merges (JSON/JSONC), and an indentation-aware comment-preserving YAML updater verified by `serde_yaml` round-trip assertions so your existing MCP servers and settings are never wiped.
- **Zero Telemetry, Zero Cloud:** Everything stays on your local disk and LAN/Tailscale mesh.

---

## Contributing

Adding support for a new AI coding agent takes ~15 lines of YAML in `src-tauri/src/manifest.rs` — see [CONTRIBUTING.md](CONTRIBUTING.md)!

## License

MIT © 2026 Lucas Chan
