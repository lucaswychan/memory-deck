<div align="center">

<img src="docs/assets/hero-banner.png" alt="MemoryDeck: One local control plane for AI agent rules, skills, memory, and research sources" width="100%" />

# MemoryDeck

**One local control plane for all your AI agents' canonical rules, skills, shared memory, and research knowledge base.**

A **13.3 MB** native macOS app, iPhone companion, and **3.8 MB** Rust MCP server that syncs your canonical `AGENTS.md` rules, portable skills, verified memory, and organized research sources from one plain Markdown folder across **20+ coding agents and chat apps**: **Claude Code**, **Codex**, **Antigravity**, **Grok Build**, **Cursor**, **OpenClaw**, **Hermes**, **OpenCode**, **Windsurf**, **VS Code Copilot**, **GitHub Copilot CLI**, **Cline**, **Roo Code**, **AWS Kiro**, **Sourcegraph Amp**, **Block Goose**, **Factory Droid**, **Gemini CLI**, **Pi**, **Zed**, **Claude Desktop**, **Gemini App**, **ChatGPT**, and **Muse**.

[Demo Video (50s)](#walkthrough--guide) · [Illustrated Guide (PDF)](docs/assets/memorydeck-intro.pdf) · [Product Page](https://memorydeck.cloud.run/) · [Full Reference](docs/reference.md)

</div>

---

## Install in 10 Seconds (Apple Silicon macOS)

**Homebrew:**

```bash
brew tap lucaswychan/memory-deck https://github.com/lucaswychan/memory-deck
brew install --cask memorydeck
```

**Or one-line installer (automatically clears macOS Gatekeeper quarantine):**

```bash
curl -fsSL https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh | bash
```

**Or via `npx`:**

```bash
npx github:lucaswychan/memory-deck install
```

*(Keyword search works out of the box with zero extra downloads; local Ollama vectors are optional. Install the official skills standalone with `npx skills add lucaswychan/memory-deck`. See [Reference Guide](docs/reference.md) for Intel/source builds and CLI commands.)*

---

## Walkthrough & Guide

https://github.com/user-attachments/assets/1374c222-be7c-4b2e-b33b-5ea3e62c18e2

<p align="center">
  <a href="docs/assets/memorydeck-intro.pdf"><strong>Read 4-Page Illustrated Introduction (PDF)</strong></a>
</p>

---

## Why MemoryDeck (and Why Not Just Obsidian?)

Obsidian is a great note editor for humans — and because MemoryDeck stores everything in plain Markdown, you can open the exact same folder in Obsidian anytime. **MemoryDeck is the local operating layer for your AI agents** on top of those files:

| Capability | Pure Obsidian | **MemoryDeck v1.0** |
|---|---|---|
| Sync canonical `AGENTS.md` rules & skills across 12+ agents | Manual copy & paste | **One-click sync + timestamped backups & Undo** |
| Shared research library (papers, blogs, PDFs) readable by all AIs | Human reading folder | **MCP source ingest, cross-linked & cited by every agent** |
| Fast agent retrieval & low token overhead | No native Rust MCP | **0.13–0.23 ms hot cache · 15–41 ms hybrid search · 476 tok/turn** |
| Remote chat apps (Gemini, ChatGPT, Claude, Muse) & iPhone | Paid cloud sync | **10s Direct Mac Tunnel (0 open ports, OAuth 2.1 + PKCE)** |
| Consolidate stale notes & catch contradictions overnight | Manual gardening | **Nightly Dream & Deep Dream reviewable diff proposals** |
| Plain local Markdown files you own forever | Yes | **Yes (100% Obsidian compatible, zero lock-in)** |

---

## Core Capabilities

* **Canonical Rules (`AGENTS.md`) & Skills Sync:** Edit your engineering rules, style guidelines, and reusable playbooks once. MemoryDeck syncs them across 20+ local coding agents (including always-applied `.mdc` global rules for Cursor & Grok Build, per-agent skill toggles, and backup-first surgical config merging) while aligning custom personality instructions and memory imports for **Claude Desktop**, **Gemini App**, **ChatGPT**, and **Muse**.
* **Unified Memory Bank + Ingestible Research Knowledge Base:** Feed papers, blog posts, PDFs, reports, or transcripts into your Sources library so every connected coding agent and chat app can read, cite, and synthesize them into new work — kept strictly separate from verified decisions (`confirmed` vs `hypothesis`), lessons, and agent journals.
* **Sub-Millisecond Rust `HotMcpEngine`:** Four unified MCP tools (`memorydeck_find`, `memorydeck_read`, `memorydeck_write`, `memorydeck_claim`) serve in-memory status, reads, lists, and backlinks in **0.13–0.23 ms**, fuse SQLite FTS5 + optional Ollama vectors in **15–41 ms**, and cut per-turn schema tax by **78%**.
* **Nightly Dream & Deep Dream Consolidation:** Schedule overnight consolidation at any local time using your preferred installed CLI and model (Claude, Codex, Antigravity, Ollama). Dream reviews new agent journals, catches contradictions, duplicates, bloat, and broken links, and stages clean diff proposals with automatic backups and 1-click Undo.
* **10-Second Direct Mac Tunnel & Upgraded iPhone Companion:** Expose your local Mac securely over Cloudflare Named Tunnel or Tailscale Funnel with **zero open inbound ports**, OAuth 2.1 + PKCE S256, server-issued CSRF nonces, and strict Host allowlisting. Manage notes on iPhone with a draggable Liquid Glass dock, structured YAML-free composer with live KaTeX math, swipe Edit/Delete, quick append, and agent journals.

---

## Measured Efficiency (Apple Silicon)

Benchmarked locally against a standard 16-tool Python Markdown MCP (`basic-memory`) on the same knowledge base:

| Metric | Typical 16-Tool MCP | **MemoryDeck v1.0** | Improvement |
|---|---:|---:|---:|
| MCP tool schema tax / turn | ~2,150 tok | **476 tok** | **−78%** |
| In-memory hot cache (status / read / backlinks) | ~30–100 ms | **0.13–0.23 ms** | **~400x faster** |
| Hybrid search (SQLite FTS5 + Ollama RRF) | 1,839 ms | **15–41 ms** | **44–120x faster** |
| Cold MCP handshake | 8,283 ms | **64 ms** | **129x faster** |
| macOS app footprint | ~180 MB (Electron) | **13.3 MB (3.8 MB MCP)** | **14x lighter** |

---

## Official Skills

Both `agentskills.io` playbooks install automatically with MemoryDeck (or via `npx skills add lucaswychan/memory-deck`):

* **`memorydeck-memory-hygiene`:** Token-minimal recall, epistemic verification, atomic task locks, scoped journals, Dream consolidation, and compact summary discipline.
* **`memorydeck-source-ingest`:** Portable MCP-native skill that turns raw papers, PDFs, reports, blog posts, or transcripts into cited Markdown notes in your Sources library with zero fabrication.

---

## Documentation & License

* [Full Reference Guide](docs/reference.md): 12-agent config paths, Chat Apps & Gemini/ChatGPT OAuth setup, Direct Mac Tunnel, Multi-Mac sync, and CLI commands.
* [Architecture](docs/architecture.md): Sync safety, HotMcpEngine, SQLite FTS5 + Ollama RRF, and surgical config merging.
* **100% Local & Open Source:** Zero telemetry, MIT licensed Core (free forever).

MIT © 2026 Lucas Chan
