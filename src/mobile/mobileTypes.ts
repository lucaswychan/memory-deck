export interface MobileNoteSummary {
  rel_path: string;
  title: string;
  folder: "root" | "memory" | "journal" | "source" | "skill" | "context" | string;
  note_type: string;
  status: string;
  superseded_by: string;
  confidence?: string;
  evidence?: string;
  tags: string[];
  updated_at: string;
  mtime_unix: number;
  content_hash: string;
  snippet: string;
  dirty: boolean;
  is_conflict: boolean;
}

export interface MobileDeviceSummary {
  device_name: string;
  role: string;
  platform: string;
  last_seen_at: string;
  notes_count: number;
}

export interface MobileOAuthClientSummary {
  client_name: string;
  active_tokens: number;
  scope: string;
}

export interface MobileEngineStatus {
  ollama_running: boolean;
  model_ready: boolean;
  active_model: string | null;
  preferred_model: string;
  installed_models: string[];
  indexed_notes: number;
  indexed_vectors: number;
}

export interface MobileBudgetMetrics {
  agents_md_lines: number;
  agents_md_tokens_est: number;
  mcp_schema_tokens_est: number;
  total_per_turn_tokens_est: number;
  hermes_memory_chars: number;
  hermes_memory_limit: number;
  hermes_memory_over_budget: boolean;
  hermes_user_chars: number;
  hermes_user_limit: number;
  hermes_user_over_budget: boolean;
}

export interface MobileSnapshot {
  server_time: number;
  hostname: string;
  vault_ready: boolean;
  engine: MobileEngineStatus;
  budgets: MobileBudgetMetrics | null;
  notes: MobileNoteSummary[];
  devices: MobileDeviceSummary[];
  oauth_clients: MobileOAuthClientSummary[];
  dirty_count: number;
  conflict_count: number;
}

export interface MobileSearchHit {
  rel_path: string;
  title: string;
  snippet: string;
  score: number;
  match_mode: string;
  semantic_sim: number | null;
}

export interface MobileSearchResponse {
  mode: string;
  query: string;
  latency_ms: number;
  hits: MobileSearchHit[];
}

export interface MobileBacklinks {
  rel_path: string;
  incoming: string[];
  outgoing: string[];
  superseded_by: string | null;
  supersedes: string[];
}

export interface MobileNotePayload {
  rel_path: string;
  content: string;
  content_hash: string;
  mtime_unix: number;
  writable: boolean;
  backlinks: MobileBacklinks;
}

export interface MobileSaveRequest {
  mode: "create" | "put";
  kind?: "fact" | "decision" | "lesson" | "source";
  title?: string;
  slug?: string;
  body?: string;
  tags?: string[];
  rel_path?: string;
  content?: string;
  expected_hash?: string | null;
  on_conflict?: "reject" | "preserve_both";
  confidence?: "confirmed" | "hypothesis" | null;
  evidence?: string | null;
}

export interface MobileSaveOutcome {
  ok: boolean;
  rel_path: string;
  content_hash: string;
  mtime_unix: number;
  conflict: boolean;
  conflict_rel_path: string | null;
  current_hash: string | null;
  current_content: string | null;
}

export interface MobileDeleteOutcome {
  ok: boolean;
  rel_path: string;
  backup_id: string;
}

export interface BundleManifestEntry {
  rel_path: string;
  content_hash: string;
  mtime_unix: number;
}

export interface BundleFileEntry {
  rel_path: string;
  content: string;
  content_hash: string;
  mtime_unix: number;
}

export interface MobileBundle {
  server_time: number;
  hostname: string;
  manifest: BundleManifestEntry[];
  files: BundleFileEntry[];
}

export interface IosSyncConfig {
  server_url: string;
  bearer_token: string;
  linked_mac_name: string;
  last_sync_server_time: number;
  last_sync_at: string;
}

export interface IosDirtyNote {
  rel_path: string;
  base_hash: string;
  local_hash: string;
  content: string;
}

export interface IosApplyBundleReport {
  files_written: number;
  files_removed: number;
  total_indexed: number;
  index_ms: number;
  server_time: number;
}

export interface MobileSyncSummary {
  pushed: number;
  conflicts_created: number;
  pulled: number;
  removed: number;
  total_indexed: number;
  index_ms: number;
}
