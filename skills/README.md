# Official MemoryDeck Agent Skills

These official `agentskills.io` playbooks ship automatically inside `~/agent_memory/03_skills/` whenever you install and initialize **MemoryDeck**, and can also be installed directly from GitHub into any compatible coding agent:

```bash
npx skills add lucaswychan/memory-deck
```

## Included Skills

| Skill | Purpose | MCP Tools Used |
| :--- | :--- | :--- |
| **`memorydeck-memory-hygiene`** | Teaches agents token-minimal recall, epistemic confidence & evidence tracking, atomic task claims, scoped journals, Dream consolidation, search-window size discipline, and clean separation between `02_memory/` and `06_sources/`. | `memorydeck_find`, `memorydeck_read`, `memorydeck_write`, `memorydeck_claim` |
| **`memorydeck-source-ingest`** | Portable, 100% MCP-native source ingestion (works across local, remote, web, mobile, and Cloud MCP clients with zero local filesystem dependency). Turns raw papers, PDFs, reports, blog posts, docs, transcripts, or URLs into concise, graph-linked Markdown references in `06_sources/` with LaTeX math, epistemic citations, and zero fabrication. | `memorydeck_find`, `memorydeck_read`, `memorydeck_write` |
