<div align="center">

<img src="docs/assets/hero-banner.png" alt="MemoryDeck: One local memory bank and knowledge base for all AI agents" width="100%" />

# MemoryDeck

**One local memory bank and knowledge base for all AI agents.**

An 11 MB native macOS app and 2.6 MB Rust Hybrid MCP server that keeps your agent memory (`02_memory/`), portable skills (`03_skills/`), and organized research sources (`06_sources/`) in one plain Markdown folder (`~/agent_vault`), wired automatically across Claude Code, Codex, Antigravity, Gemini, Cursor, Hermes, Pi, and Zed.

[Demo Video (45s)](docs/assets/memorydeck-demo.mp4) · [Illustrated Guide (PDF)](docs/assets/memorydeck-intro.pdf) · [Product Page](https://lucaswychan.github.io/memory-deck/) · [Full Reference](docs/reference.md)

</div>

---

## Install in 10 Seconds

**Homebrew (macOS Apple Silicon):**

```bash
brew tap lucaswychan/memory-deck https://github.com/lucaswychan/memory-deck
brew install --cask memorydeck
```

**Or 1-line installer:**

```bash
curl -fsSL https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh | bash
```

*(Install the official skills standalone: `npx skills add lucaswychan/memory-deck`. See [Reference Guide](docs/reference.md) for `npx`, source builds, and optional Ollama vectors.)*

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

* **Memory & Research, Cleanly Separated:** Distilled engineering decisions, facts, lessons, rules, and journals stay lean in `02_memory/`, while organized papers, PDFs, reports, and docs live in `06_sources/` and connect via `[[wikilinks]]`. Opens in Obsidian anytime, with zero lock-in.
* **Zero-Config Wiring for 12+ Agents:** Detects Claude Code, Claude Desktop, Codex, Antigravity, Gemini CLI, Cursor, Hermes, Pi, OpenCode, Windsurf, Zed, and VS Code Copilot. Always backs up existing dotfiles to `~/.memorydeck/backups/` before surgical JSON/TOML/YAML merges.
* **41 ms Local Hybrid Search (Rust MCP):** Four unified tools (`memorydeck_find`, `memorydeck_read`, `memorydeck_write`, `memorydeck_claim`) fuse SQLite FTS5 BM25 with local Ollama vectors, plus built-in **OAuth 2.1 + Streamable HTTP** for the Gemini web and mobile app.
* **One-Click Multi-Mac Sync:** Pair your Mac mini and MacBook inside the **Devices** tab with zero terminal commands and sync every linked Mac and cloud app in one click.

---

## Measured Efficiency (Apple Silicon)

Benchmarked locally against a standard 16-tool Python Markdown MCP (`basic-memory`) on the same vault:

| Metric | Typical 16-Tool MCP | **MemoryDeck v1.0** | Improvement |
|---|---:|---:|---:|
| MCP tool schema tax / turn | ~2,150 tok | **476 tok** | **-78%** |
| Warm hybrid query (`k=5`) | 1,839 ms | **41 ms** | **44x faster** |
| Cold MCP handshake | 8,283 ms | **64 ms** | **129x faster** |
| macOS app footprint | ~180 MB (Electron) | **11 MB** | **16x lighter** |

---

## Official Skills

Both `agentskills.io` playbooks install automatically with MemoryDeck (or via `npx skills add lucaswychan/memory-deck`):

* **`memorydeck-vault-hygiene`:** Token-minimal recall, atomic task locks, scoped journals, and Hermes budget safety.
* **`memorydeck-source-ingest`:** Turns raw papers, PDFs, reports, blog posts, or transcripts into cited Obsidian Markdown in `06_sources/` with zero fabrication.

---

## Documentation & License

* [Full Reference Guide](docs/reference.md): 12-agent config paths, Gemini Web & Mobile OAuth setup, Multi-Mac sync, and CLI commands.
* [Architecture](docs/architecture.md): Sync safety, SQLite FTS5 + Ollama RRF, and surgical config merging.
* **100% Local & Open Source:** Zero telemetry, MIT licensed Core (free forever).

MIT © 2026 Lucas Chan
