---
name: memorydeck-vault-hygiene
description: "Maintain MemoryDeck (~/agent_vault) cleanly with minimal tokens: query memorydeck_find before raw reads, fetch bounded sections via memorydeck_read, tag untested hypotheses vs confirmed evidence, lock parallel tasks with memorydeck_claim, log scoped journals, and promote concise verified notes via memorydeck_write without bloating root context."
---

# MemoryDeck Hygiene (`memorydeck-vault-hygiene`)

Keep shared MemoryDeck knowledge (`~/agent_vault`) concise, accurate, and token efficient across every AI agent.

1. **Search before acting:** Call `memorydeck_find(q="...", k=5)` before opening files. Fetch only needed sections with `memorydeck_read(path, section="...")` or `lines="1-40"`. Never bulk-dump `02_memory/`, `05_journals/`, or `06_sources/`.
2. **Store salience, not raw state:** Record non-obvious decisions, verified rules, and traps that cannot be read directly from code, git, or screen output. Keep notes under 6,000 chars so semantic search indexes the entire note without truncation.
3. **Close the epistemic loop:** Tag untested theories with `confidence="hypothesis"`. Once verified by a test, commit, or source, update the note with `confidence="confirmed"` and `evidence="..."` (e.g., commit SHA, test name, or `[[06_sources/...]]`). Never blindly trust `[?|hypothesis]` or `[status=superseded]` notes.
4. **Separate memory from sources:**
   - Save durable decisions, facts, and lessons via `memorydeck_write(kind="decision"|"fact"|"lesson", slug, title, body, tags, supersedes?, confidence?, evidence?)` into `02_memory/`. Never delete superseded decisions; link them via `supersedes`.
   - Save organized external papers, reports, blog posts, and reference docs via `memorydeck_write(kind="source", ...)` into `06_sources/` (see `memorydeck-source-ingest`).
5. **Atomic locks & scoped journals:** Check `memorydeck_claim(op="list")` before parallel work, lock with `op="lock"`, and release via `op="release"`. Log session work via `memorydeck_write(kind="journal", slug="<topic>", agent="<id>", body="...")` so parallel Macs never collide on shared files.
6. **Respect compact root budgets & sync safety:** Treat `MEMORY.md` as a lean pointer map (`## Hermes Compact Summary <= 2,200` chars; `USER.md <= 1,375` chars; `AGENTS.md < 300` tokens). Never store `*.db`, `*.sqlite*`, or `.obsidian/workspace*.json` inside `~/agent_vault`. Only the Primary Mac (`primary_historian`) commits `.git`.
