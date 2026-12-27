# MemoryDeck Technical Architecture

## Design Principles

1. **Zero-Token OS Synchronization:** Agents shouldn't burn context tokens or API spend syncing rules and skills. MemoryDeck uses native POSIX symlinks, backup-first surgical config mergers, and local file watchers.
2. **Strict Separation of Synced Markdown vs. Machine-Local State:**
   - `~/agent_memory` contains **only** plain UTF-8 Markdown, YAML manifests, and `.obsidian/app.json`.
   - `~/.memorydeck/` contains machine-local state (`config.json`, `index/memorydeck_fts5.db`, `backups/<ts>/`, `bin/`).
   - `.stignore` guarantees Syncthing never replicates `.git` or SQLite WAL/SHM files across machines.
3. **Single Git Historian (`primary_historian` vs. `secondary_node`):**
   - Only one designated Mac commits/pushes `~/agent_memory/.git` (optionally scheduled via `~/Library/LaunchAgents/dev.memorydeck.historian.plist`).
   - Secondary Macs sync Markdown peer-to-peer and build their own local SQLite hybrid index.
4. **Native Hybrid Search (FTS5 + Local Ollama RRF):**
   - `memorydeck-mcp` builds a SQLite FTS5 (`porter unicode61`) full-text index plus an incremental `notes_embeddings` table keyed by FNV-1a content hash.
   - At query time, `AND`-first weighted BM25 (`bm25(notes_fts, 1.0, 5.0, 1.0)`) is fused with local Ollama cosine similarity via Reciprocal Rank Fusion (`k = 60`).
   - If Ollama is stopped or has no embedding model installed, queries degrade transparently to sub-5ms FTS5 BM25 with zero errors.
5. **Surgical Config Merger (`src-tauri/src/config_merge.rs`):**
   - **JSON / JSONC:** Comment-safe JSONC stripping + tree merge preserving every sibling key and server.
   - **TOML:** `toml_edit::DocumentMut` preserves comments, ordering, and unrelated tables.
   - **YAML:** Indentation-aware surgical block editor validated before & after via `serde_yaml` round-trip preservation checks.
