# Official MemoryDeck Agent Skills

These official `agentskills.io` playbooks ship automatically inside `~/agent_vault/03_skills/` whenever you install and initialize **MemoryDeck**, and can also be installed directly from GitHub into any compatible coding agent:

```bash
npx skills add lucaswychan/memory-deck
```

## Included Skills

| Skill | Purpose | MCP Tools Used |
| :--- | :--- | :--- |
| **`memorydeck-vault-hygiene`** | Teaches agents token-minimal recall, atomic task claims, scoped journals, Hermes budget safety, and clean separation between `02_memory/` and `06_sources/`. | `memorydeck_find`, `memorydeck_read`, `memorydeck_write`, `memorydeck_claim` |
| **`memorydeck-source-ingest`** | Turns raw papers, PDFs, reports, blog posts, docs, transcripts, or book notes into structured, graph-linked Obsidian Markdown references inside `06_sources/` with strict zero-fabrication rules. | `memorydeck_find`, `memorydeck_read`, `memorydeck_write` |
