---
name: memorydeck-vault-hygiene
description: "Maintain MemoryDeck (~/agent_vault) cleanly with minimal tokens: query memorydeck_find before raw reads, fetch bounded sections via memorydeck_read, lock parallel tasks with memorydeck_claim, log scoped journals, and promote verified notes via memorydeck_write without exceeding Hermes character limits."
---

# MemoryDeck Vault Hygiene (`memorydeck-vault-hygiene`)

Keep the shared MemoryDeck vault (`~/agent_vault`) fast, clean, and token efficient across every AI coding agent.

1. **Search first:** Call `memorydeck_find(q="...", k=5)` before opening vault files. Fetch only needed sections with `memorydeck_read(path, section="...")` or `lines="1-40"`. Never bulk-dump `02_memory/`, `05_journals/`, or `06_sources/`.
2. **Atomic task claims:** Check `memorydeck_claim(op="list")` before parallel work. Lock with `memorydeck_claim(op="lock", id="<slug>", agent="<id>", branch="main")` and release via `op="release"` when finished.
3. **Scoped journals:** Log session work exclusively via `memorydeck_write(kind="journal", slug="<topic>", agent="<id>", body="...")`, which writes `05_journals/<hostname>/<agent>/YYYY_MM_DD_<topic>.md` with zero Syncthing collisions.
4. **Separate memory from sources:**
   - Save your own durable decisions, facts, and lessons via `memorydeck_write(kind="decision"|"fact"|"lesson", slug, title, body, tags, supersedes?)` into `02_memory/`. Never delete superseded decisions; link them via `supersedes`.
   - Save organized external papers, reports, blog posts, and reference docs via `memorydeck_write(kind="source", ...)` into `06_sources/` (see `memorydeck-source-ingest`).
5. **Respect budgets:** Keep `AGENTS.md` under 300 tokens and `## Hermes Compact Summary` within `MEMORY.md <= 2,200` chars and `USER.md <= 1,375` chars.
6. **Sync safety:** Never store `*.db`, `*.sqlite*`, or `.obsidian/workspace*.json` inside `~/agent_vault`. Only the Primary Host (`primary_historian`) commits `.git`.
