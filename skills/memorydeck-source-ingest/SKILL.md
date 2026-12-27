---
name: memorydeck-source-ingest
description: "Organize any raw source (academic paper, PDF, research report, blog post, essay, technical doc, journal entry, transcript, book notes, or pasted text) into a concise, graph-linked Markdown reference note in MemoryDeck (~/agent_memory/06_sources/) separated from distilled agent memory, with structured takeaways, LaTeX math, [[wikilinks]], epistemic citations, and zero fabrication."
---

# MemoryDeck Source Ingest (`memorydeck-source-ingest`)

Turn any raw material the user gives you (a pasted article, paper, PDF, URL, research report, transcript, book notes, or file in `~/agent_memory/00_inbox/`) into a clean, reusable reference note stored in **`06_sources/`**, separated from distilled agent memory in `02_memory/`.

## Why `06_sources/` is Separate from `02_memory/`
- **`06_sources/` (Reference Library):** Organized external knowledge (papers, reports, blogs, docs, talks, books) preserved faithfully as reference material for future research and development.
- **`02_memory/` (Distilled Agent Memory):** Your own verified `decisions/`, atomic `facts/`, and `lessons/` learned, which cite sources via `[[06_sources/<slug>]]` and track verification via `confidence` (`confirmed` | `hypothesis`) and `evidence`.

## Ground Rules
1. **Zero fabrication:** Never invent numbers, citations, dates, quotes, authors, benchmarks, or claims not present in the source. If key metadata or evidence is absent, write `Not stated in source` and note it under `## Open Questions & Gaps`.
2. **Search before writing:** Always call `memorydeck_find(q="<topic or title>", k=6)` first to detect duplicates, find related notes in `02_memory/` or `06_sources/` for `[[wikilinks]]`, and check whether an existing source edition should be superseded rather than duplicated.
3. **Preserve original intent:** Separate what the source explicitly claims (`## Core Ideas & Evidence`) from synthesis or follow-up hypotheses (`## Actionable Takeaways` / `## Open Questions & Gaps`).
4. **Stay concise & respect search budgets:** Keep organized source cards under **12,000 chars** (and any distilled memory note under **6,000 chars** so semantic search embeds the entire note without truncation). Avoid copying raw prose walls; prefer tight bullets, exact figures, and clean headings so future agents can retrieve targeted slices via `memorydeck_read(path, section="...")`.
5. **Math formatting:** Use standard LaTeX math (`$...$` inline, `$$...$$` display blocks) for formulas and equations—MemoryDeck renders KaTeX natively on both macOS and iPhone while preserving plain currency strings (like `$29` or `HK$30k`).

## Step 1: Identify Source Type & Route
Pick the right MemoryDeck destination and `memorydeck_write` kind:

| Raw Input | `memorydeck_write` Kind | Destination | Focus Sections |
| :--- | :--- | :--- | :--- |
| Academic paper, whitepaper, technical report, benchmark, macro note | `source` | `06_sources/` | Citation & Scope, Core Thesis, Method, Evidence & Numbers, Limitations, Practical Takeaways |
| Blog post, essay, article, documentation, book chapter, talk, transcript | `source` | `06_sources/` | Source & Context, Core Thesis, Key Ideas & Mental Models, Examples, Actionable Takeaways |
| Distilled personal decision or architecture call inspired by a source | `decision` | `02_memory/decisions/` | Decision, Rationale, Tradeoffs, Citations (`evidence="[[06_sources/<slug>]]"`) |
| Postmortem, failure analysis, or personal takeaway rule | `lesson` | `02_memory/lessons/` | Context, Root Cause / Pattern, Rule to Remember, Citations |
| Raw daily journal, worklog, or session reflection | `journal` | `05_journals/<host>/<agent>/` | Summary, Key Notes, Follow-Ups |

## Step 2: Structure the Reference Source Note
Write clean Markdown with this layout (adapt headings to match the source):

```markdown
> **Source:** <Title> — <Author / Publication> (<Date or Not stated in source>)
> **Link / File:** <URL or original path, or Not stated in source>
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
- [[path/to/related-note]] — brief reason for the link (from `memorydeck_find`; omit if none exist and add tag `needs-linking`).
```

## Step 3: Save & Link Cleanly
1. Choose a short, lowercase, hyphenated `slug` (e.g. `attention-is-all-you-need`, `stripe-idempotency-patterns`).
2. Save organized reference sources via `memorydeck_write(kind="source", slug="...", title="...", body="...", tags=[...], supersedes="...")` so they land in `06_sources/<slug>.md`. Include 2–5 lowercase tags (including the source type such as `paper`, `report`, `blog`, or `book`).
3. When also promoting a distilled rule or hypothesis into `02_memory/`, pass `confidence="confirmed"` (with `evidence="[[06_sources/<slug>]]"`) if empirically verified, or `confidence="hypothesis"` if it still needs testing.
4. If the raw input came from `~/agent_memory/00_inbox/<file>`, move the original file to `~/agent_memory/00_inbox/processed/<file>` instead of deleting it.
5. Only touch `MEMORY.md` or `01_context/` if the user explicitly asks to promote a durable root pointer, keeping `## Hermes Compact Summary` within `MEMORY.md <= 2,200` chars.

## Step 4: Report Back
Reply briefly with:
1. **Saved source path** (`06_sources/<slug>.md`).
2. **Connected notes** linked via `[[wikilinks]]` (or whether `needs-linking` was added).
3. **Top 3 takeaways** in plain language.
4. **Missing or unverified gaps** flagged from the source (if any).
