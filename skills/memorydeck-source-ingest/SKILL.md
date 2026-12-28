---
name: memorydeck-source-ingest
description: "Ingest any raw source (paper, PDF, research report, blog post, essay, technical doc, transcript, book notes, URL, or pasted text) into a concise, graph-linked Markdown reference note exclusively via MemoryDeck MCP tools (memorydeck_find, memorydeck_read, memorydeck_write), keeping sources in 06_sources/ separate from 02_memory/ with zero local filesystem dependency and zero fabrication."
---

# MemoryDeck Source Ingest (`memorydeck-source-ingest`)

Turn any raw material the user shares (pasted text, attached PDF or document, URL, paper, research report, blog post, transcript, or book notes) into a clean, reusable reference note in **`06_sources/`** using **MemoryDeck MCP tools only**, separated from distilled agent memory in `02_memory/`.

## Portable MCP-Only Contract
- **Use MemoryDeck MCP exclusively:** Perform every search, read, create, append, and supersede operation through `memorydeck_find`, `memorydeck_read`, and `memorydeck_write`.
- **Zero local filesystem dependency:** Never read, write, or move files on local disk (such as `00_inbox/` or local memory folders) to manage MemoryDeck notes. The MemoryDeck MCP server may run on a different machine or in the cloud (e.g. local desktop MCP, remote HTTPS OAuth MCP, or Cloud Run MCP), and the host client (Claude Desktop/Web/Mobile, Gemini App, ChatGPT, Antigravity Remote Agents, Codex, Cursor, Hermes, Pi, Zed) may have no local filesystem access at all.
- **If MemoryDeck MCP is unavailable:** Do not write arbitrary local files as a fallback. Output the structured Markdown card directly in chat and ask the user to connect or approve their MemoryDeck MCP server.

## Why `06_sources/` is Separate from `02_memory/`
- **`06_sources/` (Reference Library):** Organized external knowledge (papers, reports, blogs, docs, talks, books) preserved faithfully as cited reference material for future research and development.
- **`02_memory/` (Distilled Agent Memory):** Your own verified `decisions/`, atomic `facts/`, and `lessons/` learned, which cite sources via `[[06_sources/<slug>]]` and track verification via `confidence` (`confirmed` | `hypothesis`) and `evidence`.

## Ground Rules
1. **Zero fabrication:** Never invent numbers, citations, dates, quotes, authors, benchmarks, or claims absent from the source. If key metadata or evidence is missing, write `Not stated in source` and list it under `## Open Questions & Gaps`.
2. **Search via MCP before writing:** Always call `memorydeck_find(q="<topic or title>", k=6)` first to detect duplicates, discover related notes in `02_memory/` or `06_sources/` for `[[wikilinks]]`, and check whether an existing source should be updated (`mode="append"`) or superseded (`supersedes`). When checking existing entries in the library, you may also call `memorydeck_find(mode="list", folder="06_sources")` or inspect bounded excerpts with `memorydeck_read(path="06_sources/<slug>.md", lines="1-60")`.
3. **Preserve original intent:** Separate what the source explicitly claims (`## Core Ideas & Evidence`) from synthesis or follow-up hypotheses (`## Actionable Takeaways` / `## Open Questions & Gaps`).
4. **Stay concise & respect search budgets:** Keep organized source notes under **12,000 chars** (and any distilled memory note under **6,000 chars**) so semantic and keyword indexing covers the full note without truncation. Prefer tight bullets, exact figures, and clear headings so future agents can fetch targeted slices via `memorydeck_read(path, section="...")`.
5. **Math formatting:** Use standard LaTeX math (`$...$` inline, `$$...$$` display blocks) for formulas and equations—MemoryDeck renders KaTeX natively while leaving plain currency strings (like `$29` or `HK$30k`) intact.

## Step 1: Identify Source Type & Route via `memorydeck_write`
| Raw Input | `memorydeck_write` Kind | Logical Destination | Focus Sections |
| :--- | :--- | :--- | :--- |
| Academic paper, whitepaper, technical report, benchmark, macro note | `source` | `06_sources/<slug>.md` | Citation & Scope, Core Thesis, Method, Evidence & Numbers, Limitations, Practical Takeaways |
| Blog post, essay, article, documentation, book chapter, talk, transcript | `source` | `06_sources/<slug>.md` | Source & Context, Core Thesis, Key Ideas & Mental Models, Examples, Actionable Takeaways |
| Distilled decision or architecture call inspired by a source | `decision` | `02_memory/decisions/<slug>.md` | Decision, Rationale, Tradeoffs, Citations (`evidence="[[06_sources/<slug>]]"`) |
| Postmortem, failure analysis, or personal takeaway rule | `lesson` | `02_memory/lessons/<slug>.md` | Context, Root Cause / Pattern, Rule to Remember, Citations |
| Session reflection or worklog | `journal` | `05_journals/...` | Summary, Key Notes, Follow-Ups |

## Step 2: Structure the Reference Source Note
Write clean Markdown for the `body` argument of `memorydeck_write` (adapt headings to fit the source):

```markdown
> **Source:** <Title> — <Author / Publication> (<Date or Not stated in source>)
> **Link / Origin:** <URL or citation label, or Not stated in source>
> **Type:** <paper | report | blog | doc | book | transcript>

## TL;DR
2–3 concise sentences capturing the main point and why it matters for future R&D.

## Core Ideas & Evidence
- Bullet points grounded strictly in the source (preserve exact metrics, LaTeX formulas, or quotes when relevant).

## Actionable Takeaways
- Concrete ways this informs future research, strategy, or engineering work.

## Open Questions & Gaps
- Missing data (`Not stated in source`), weak assumptions, or claims worth verifying later.

## Related Notes
- [[path/to/related-note]] — brief reason for the link (paths verified via `memorydeck_find`; omit if none exist and add tag `needs-linking`).
```

## Step 3: Save, Update, or Link Purely via MemoryDeck MCP
1. Pick a short, lowercase, hyphenated `slug` (e.g. `attention-is-all-you-need`, `stripe-idempotency-patterns`).
2. **Create a new source:** Call:
   ```text
   memorydeck_write(kind="source", slug="<slug>", title="<Title>", body="<markdown>", tags=["<type>", ...])
   ```
   Include 2–5 lowercase tags (including the source type such as `paper`, `report`, `blog`, `doc`, `book`, or `transcript`).
3. **Update or supersede an existing source:**
   - To add follow-up errata or annotations to an existing card: `memorydeck_write(mode="append", path="06_sources/<slug>.md", body="...")`.
   - To replace an older edition/version without losing history: `memorydeck_write(kind="source", slug="<new-slug>", title="<Title>", body="...", tags=[...], supersedes="06_sources/<old-slug>.md")`.
4. **Optional distilled takeaway in `02_memory/`:** Only when a durable rule, fact, or decision emerges from the source, save a separate concise note via `memorydeck_write(kind="decision"|"fact"|"lesson", ...)` with `confidence="confirmed"` (plus `evidence="[[06_sources/<slug>]]"`) if empirically verified, or `confidence="hypothesis"` if it still needs testing.
5. **Do not modify root context automatically:** Only append a concise pointer to `MEMORY.md` via `memorydeck_read` + `memorydeck_write(mode="append", path="MEMORY.md", body="...")` if the user explicitly requests it, respecting the `<= 2,200` char compact summary budget.

## Step 4: Report Back
Reply briefly with:
1. **Saved logical path** (`06_sources/<slug>.md`) and action taken (`created`, `appended`, or `superseded`).
2. **Connected notes** linked via `[[wikilinks]]` (or whether `needs-linking` was added).
3. **Top 3 takeaways** in plain language.
4. **Missing or unverified gaps** flagged from the source (if any).
