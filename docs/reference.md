# MemoryDeck Reference Guide

Full configuration details, agent adapter paths, Gemini Web & Mobile OAuth setup, Multi-Mac Peer Sync, and CLI commands.

---

## Built-In Agent Adapters (12 + Custom YAML)

Every adapter lives in `~/agent_vault/registry/agents.manifest.yaml` and can be toggled or extended inside the **Agents** tab:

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

## Vault Folder Layout (`~/agent_vault`)

| Layer | Directory | Purpose |
|---|---|---|
| **Root Contract** | `AGENTS.md`, `MEMORY.md`, `USER.md`, `01_context/` | Shared engineering rules, user profile, and system patterns synced to every agent. |
| **Agent Memory Bank** | `02_memory/{decisions,facts,lessons}/` | Distilled architectural decisions (with atomic `supersedes`), verified facts, and lessons learned. |
| **Portable Agent Skills** | `03_skills/<skill>/SKILL.md` | Reusable `agentskills.io` playbooks synced across every connected agent. |
| **Live Coordination** | `04_progress/claims/`, `04_progress/devices/` | Atomic per-task locks and multi-Mac presence manifests. |
| **Scoped Journals** | `05_journals/<host>/<agent>/` | Collision-free session logs written per machine and agent. |
| **Research Knowledge Base** | `06_sources/` | Dedicated library of organized papers, PDFs, reports, blog posts, docs, and book notes cited via `[[06_sources/<slug>]]`. |

---

## 4 Unified MCP Tools

| Tool | Capabilities |
|---|---|
| `memorydeck_find` | `mode`: `search` (Hybrid FTS5 + Ollama RRF), `list`, `backlinks`, `status` across both `02_memory/` and `06_sources/`. |
| `memorydeck_read` | Token-bounded note reader with `section` heading extraction, `lines="1-45"`, and `max_chars` cap. |
| `memorydeck_write` | Save distilled `decision`, `fact`, `lesson` (`02_memory/`, with atomic `supersedes`), reference `source` (`06_sources/`), or scoped `journal`. |
| `memorydeck_claim` | Atomic per-task locks in `04_progress/claims/` (`op`: `list \| lock \| release \| rm`). |

*(Legacy `vault_find`, `vault_read`, `vault_write`, and `vault_claim` names remain accepted as aliases for backwards compatibility.)*

---

## Connecting the Gemini Web & Mobile App

The consumer **Gemini app** (`gemini.google.com` & mobile) connects to custom MCP servers over **Streamable HTTP + OAuth 2.1**. MemoryDeck includes zero-dependency **OAuth 2.1 (PKCE S256 + RFC 7591 Dynamic Client Registration)** directly inside `memorydeck-mcp`:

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
   - Complete the MemoryDeck OAuth consent page in your browser using your private passcode. Connected cloud apps appear in MemoryDeck's **Devices** tab with one-click revocation.

*(For standalone **Gemini CLI** in the terminal, enable **Gemini CLI** in MemoryDeck's **Agents** tab — it wires `~/.gemini/settings.json` and `~/.gemini/GEMINI.md` automatically over local stdio.)*

---

## Multi-Mac Sync (Zero CLI)

1. On your primary Mac, open **MemoryDeck → Devices**, click **Enable Peer Sync**, and copy its Pairing ID.
2. On your second Mac, open MemoryDeck and click **Link to an existing Mac instead**, exchange Pairing IDs, and wait for `~/agent_vault` to sync. Local agents wire automatically with zero conflicts.
3. Click **Sync all devices** anytime from the **Devices** tab, Menu Bar popover, or `⌘K`.

`.stignore` isolates `.git` and `*.db` per Mac automatically so your Primary Host owns Git snapshots while Companion Macs stay conflict-free. Headless SSH bootstrapping (`bootstrap_secondary_mac.sh`) is also available under **Sync → Advanced**.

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

## Build from Source & Optional Vectors

```bash
git clone https://github.com/lucaswychan/memory-deck.git
cd memory-deck
npm install
npm run build:dmg
```

To enable local semantic vector search alongside SQLite FTS5 BM25:

```bash
ollama pull nomic-embed-text
```

---

## Safety & Privacy

- **Backup Before Every Write:** Every touched file or symlink is snapshotted under `~/.memorydeck/backups/<timestamp>/` with 1-click restore.
- **Surgical Config Merging:** Comment-preserving `toml_edit` (TOML), deep JSON/JSONC merges, and round-trip-verified YAML updates preserve all existing settings.
- **100% Local:** Zero telemetry, zero analytics, zero cloud lock-in.
