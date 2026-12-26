<div align="center">

<img src="docs/assets/hero-banner.png" alt="MemoryDeck: One local memory bank and knowledge base for all AI agents and chat apps" width="100%" />

# MemoryDeck

**One local memory bank and knowledge base for all AI agents and chat apps.**

An 11.5 MB native macOS app, iPhone companion, and 2.6 MB Rust search server that keeps your shared memory (`02_memory/`), rules & skills (`03_skills/`), and organized research sources (`06_sources/`) in one plain Markdown folder, synced across **Claude Desktop**, **Gemini App**, **ChatGPT**, **Claude Code**, **Codex**, **Antigravity**, **Cursor**, **Hermes**, **Pi**, and **Zed**.

[Demo Video (45s)](docs/assets/memorydeck-demo.mp4) · [Illustrated Guide (PDF)](docs/assets/memorydeck-intro.pdf) · [Product Page](https://lucaswychan.github.io/memory-deck/) · [Full Reference](docs/reference.md)

</div>

---

## Install in 10 Seconds (Apple Silicon macOS)

**Homebrew:**

```bash
brew tap lucaswychan/memory-deck https://github.com/lucaswychan/memory-deck
brew install --cask memorydeck
```

**Or 1-line installer (automatically clears macOS Gatekeeper quarantine):**

```bash
curl -fsSL https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh | bash
```

**Or via `npx`:**

```bash
npx github:lucaswychan/memory-deck install
```

*(Keyword search works instantly out of the box with zero extra downloads; local Ollama vectors are completely optional. Install the official skills standalone with `npx skills add lucaswychan/memory-deck`. See [Reference Guide](docs/reference.md) for Intel/source builds and CLI usage.)*

---

## Walkthrough & Guide

<div align="center">
  <a href="docs/assets/memorydeck-demo.mp4">
    <img src="docs/assets/demo-poster.png" alt="Watch the 45-second MemoryDeck product walkthrough" width="88%" />
  </a>
  <p>
    <a href="docs/assets/memorydeck-demo.mp4"><strong>Watch 45s Walkthrough (MP4)</strong></a>
    &nbsp;·&nbsp;
    <a href="docs/assets/memorydeck-intro.pdf"><strong>Read 4-Page Illustrated Introduction (PDF)</strong></a>
  </p>
</div>

---

## Why MemoryDeck

* **Coding Agents + Daily Chat Apps, Unified:** Automatically wires 12+ coding agents (Claude Code, Codex, Antigravity, Gemini CLI, Cursor, Hermes, Pi, Zed, OpenCode, Windsurf, VS Code Copilot) AND manages **Claude Desktop**, **Gemini App**, and **ChatGPT** personality instructions (with exact character limits and drift tracking), live memory connectors, and inbound memory imports.
* **Memory & Research, Cleanly Separated:** Distilled decisions, facts, lessons, rules, and journals stay lean in `02_memory/`, while organized papers, PDFs, reports, and docs live in `06_sources/` connected via `[[note-links]]`. Opens in Obsidian anytime with zero lock-in.
* **Sub-45 ms Local Hybrid Search:** Four unified MCP tools (`memorydeck_find`, `memorydeck_read`, `memorydeck_write`, `memorydeck_claim`) fuse local SQLite FTS5 keyword search with optional Ollama semantic vectors, plus built-in **OAuth 2.1 + Streamable HTTP** for Gemini, ChatGPT, and iPhone `/app`.
* **Backup-First Safety & Multi-Mac Sync:** Every config change and note deletion creates a timestamped backup with 1-click Undo, and Direct Mac Sync keeps your Mac mini and MacBook in lockstep with zero terminal setup.

---

## Measured Efficiency (Apple Silicon)

Benchmarked locally against a standard 16-tool Python Markdown MCP (`basic-memory`) on the same knowledge base:

| Metric | Typical 16-Tool MCP | **MemoryDeck v1.0** | Improvement |
|---|---:|---:|---:|
| MCP tool schema tax / turn | ~2,150 tok | **476 tok** | **-78%** |
| Warm hybrid query (`k=5`) | 1,839 ms | **41 ms** | **44x faster** |
| Cold MCP handshake | 8,283 ms | **64 ms** | **129x faster** |
| macOS app footprint | ~180 MB (Electron) | **11.5 MB** | **16x lighter** |

---

## Official Skills

Both `agentskills.io` playbooks install automatically with MemoryDeck (or via `npx skills add lucaswychan/memory-deck`):

* **`memorydeck-vault-hygiene`:** Token-minimal recall, atomic task locks, scoped journals, and compact summary discipline.
* **`memorydeck-source-ingest`:** Turns raw papers, PDFs, reports, blog posts, or transcripts into cited Markdown in `06_sources/` with zero fabrication.

---

## Documentation & License

* [Full Reference Guide](docs/reference.md): 12-agent config paths, Chat Apps & Gemini/ChatGPT OAuth setup, Multi-Mac sync, and CLI commands.
* [Architecture](docs/architecture.md): Sync safety, SQLite FTS5 + Ollama RRF, and surgical config merging.
* **100% Local & Open Source:** Zero telemetry, MIT licensed Core (free forever).

MIT © 2026 Lucas Chan
