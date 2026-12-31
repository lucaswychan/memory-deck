export type MachineRole = "primary_historian" | "secondary_node";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export type LiquidGlassStyle = "clear" | "regular" | "tinted";

export interface AppConfig {
  vault_path: string;
  repo_path: string;
  machine_role: MachineRole;
  hostname: string;
  auto_snapshot_enabled: boolean;
  auto_snapshot_interval_minutes: number;
  auto_dream_enabled?: boolean;
  auto_dream_hour?: number;
  auto_dream_minute?: number;
  dream_agent?: string;
  dream_agent_models?: Record<string, string>;
  syncthing_url: string;
  pinned_paths?: string[];
  keybindings?: Record<string, string>;
  glass_style?: LiquidGlassStyle | string;
  glass_transparency?: number;
  dark_mode?: boolean | null;
}

export interface McpServerSpec {
  server_id: string;
  engine: string;
  fallback_engine: string;
  project_name: string;
  uvx_path?: string | null;
  remote_url?: string | null;
  index_dir: string;
  ollama_url: string;
  embedding_model: string;
  extra_env: Record<string, string>;
}

export interface RulesMapping {
  mode: "symlink" | "copy" | "none" | string;
  source: string;
  targets: string[];
}

export interface SkillsMapping {
  mode: "per_skill_symlink" | "dir_symlink" | "yaml_array_inject" | "none" | string;
  targets: string[];
  yaml_path?: string | null;
  disabled_skills: string[];
}

export interface MemoryMapping {
  mode: "none" | "hermes_compact" | "pointer_note" | string;
  memory_target?: string | null;
  user_target?: string | null;
  memory_char_limit?: number | null;
  user_char_limit?: number | null;
}

export interface McpTarget {
  config_path: string;
  format: "json" | "jsonc" | "toml" | "yaml" | string;
  root_key: string;
  entry_style: "standard" | "opencode" | string;
}

export interface McpMapping {
  targets: McpTarget[];
}

export interface AgentAdapter {
  id: string;
  display_name: string;
  icon: string;
  enabled: boolean;
  detect_paths: string[];
  detect_cli?: string | null;
  rules_mapping: RulesMapping;
  skills_mapping: SkillsMapping;
  memory_mapping: MemoryMapping;
  mcp_mapping: McpMapping;
}

export interface AgentsManifest {
  schema_version: number;
  global_disabled_skills: string[];
  mcp_server: McpServerSpec;
  agents: AgentAdapter[];
}

export interface AgentHealthCard {
  id: string;
  display_name: string;
  icon: string;
  enabled: boolean;
  detected: boolean;
  detected_paths_found: string[];
  cli_path?: string | null;
  rules_status: "ok" | "warn" | "error" | "na" | string;
  rules_detail: string;
  rules_targets: string[];
  skills_status: "ok" | "warn" | "error" | "na" | string;
  skills_detail: string;
  skills_targets: string[];
  linked_skills_count: number;
  memory_status: "ok" | "warn" | "error" | "na" | string;
  memory_detail: string;
  mcp_status: "ok" | "warn" | "error" | "na" | string;
  mcp_detail: string;
  mcp_targets: string[];
  last_journal_at?: string | null;
  overall_status: "green" | "amber" | "red" | "disabled" | string;
}

export interface OllamaEmbeddingStatus {
  ollama_running: boolean;
  model_ready: boolean;
  active_model?: string | null;
  preferred_model: string;
  installed_models: string[];
  indexed_notes: number;
  indexed_vectors: number;
}

export interface HybridIndexStats {
  total_notes: number;
  embedded_now: number;
  total_vectors: number;
  active_embedding_model?: string | null;
}

export interface GraphNode {
  id: string;
  rel_path: string;
  label: string;
  category: "root" | "context" | "decision" | "fact" | "lesson" | "skill" | "journal" | "claim" | string;
  status: string;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: "wikilink" | "supersedes" | string;
}

export interface KnowledgeGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface BudgetMetrics {
  agents_md_lines: number;
  agents_md_chars: number;
  agents_md_tokens_est: number;
  agents_md_line_limit: number;
  agents_md_token_limit: number;
  mcp_schema_tokens_est: number;
  total_per_turn_tokens_est: number;
  baseline_verbose_per_turn_tokens: number;
  tokens_saved_per_100_turns: number;
  memory_md_chars: number;
  memory_md_tokens_est: number;
  hermes_memory_chars: number;
  hermes_memory_limit: number;
  hermes_memory_over_budget: boolean;
  user_md_chars: number;
  user_md_tokens_est: number;
  hermes_user_chars: number;
  hermes_user_limit: number;
  hermes_user_over_budget: boolean;
}

export interface SkillValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface SkillEntry {
  dir_name: string;
  name: string;
  description: string;
  rel_path: string;
  abs_path: string;
  char_count: number;
  validation: SkillValidation;
  globally_enabled: boolean;
  agent_enabled: Record<string, boolean>;
}

export interface JournalEntry {
  hostname: string;
  agent_id: string;
  filename: string;
  rel_path: string;
  title: string;
  modified_at: string;
  snippet: string;
}

export interface MemoryNote {
  id: string;
  title: string;
  note_type: "decision" | "fact" | "lesson" | string;
  status: "active" | "superseded" | string;
  superseded_by: string;
  updated_at: string;
  updated_by: string;
  machine: string;
  tags: string[];
  rel_path: string;
  snippet: string;
  confidence?: "confirmed" | "hypothesis" | "" | string;
  evidence?: string;
  char_count?: number;
  read_count?: number;
  last_read_at?: number;
}

export interface TaskClaim {
  task_id: string;
  status: string;
  claimed_by_agent: string;
  claimed_on_machine: string;
  started_at: string;
  branch: string;
  rel_path: string;
  body: string;
}

export interface BackupSummary {
  id: string;
  created_at: string;
  label: string;
  path: string;
  file_count: number;
  files: string[];
}

export interface SyncConflict {
  conflict_rel_path: string;
  original_rel_path: string;
  original_exists: boolean;
  conflict_content: string;
  original_content: string;
  modified_at: string;
}

export interface GitCommitItem {
  hash: string;
  short_hash: string;
  date: string;
  author: string;
  message: string;
}

export interface GitHistorianStatus {
  machine_role: MachineRole;
  is_git_repo: boolean;
  branch: string;
  dirty_files: string[];
  commits: GitCommitItem[];
  auto_snapshot_enabled: boolean;
  auto_snapshot_interval_minutes: number;
  launch_agent_installed: boolean;
  launch_agent_path: string;
}

export interface BrokenLink {
  source_rel: string;
  target_raw: string;
}

export interface BloatedNote {
  rel_path: string;
  char_count: number;
  reason: string;
}

export interface HighDriftNote {
  rel_path: string;
  title: string;
  read_count: number;
  age_days: number;
  confidence: string;
  reason: string;
}

export interface VaultHealthReport {
  broken_links: BrokenLink[];
  orphan_notes: string[];
  invalid_skills: string[];
  stale_claims: string[];
  bloated_notes?: BloatedNote[];
  high_drift_notes?: HighDriftNote[];
  cold_memory_pointers?: string[];
  creation_spike_warning?: string | null;
  total_issues: number;
}

export interface DuplicatePair {
  path_a: string;
  path_b: string;
  similarity: number;
}

export interface DreamHunk {
  id: string;
  action: string;
  rel_path: string;
  expected_sha256?: string | null;
  proposed_content: string;
  rationale: string;
}

export interface DreamProposal {
  id: string;
  created_at_hkt: string;
  generator: string;
  summary: string;
  hunks: DreamHunk[];
}

export interface DreamAgentOption {
  id: string;
  label: string;
  kind: "cli" | "ollama" | string;
  detail: string;
}

export interface DreamModelOption {
  id: string;
  label: string;
  detail?: string;
  is_default?: boolean;
}

export interface DreamAgentModelsResult {
  agent_id: string;
  models: DreamModelOption[];
  source: string;
  fetched_at_hkt: string;
  warning?: string | null;
}

export interface DreamBrief {
  generated_at_hkt: string;
  last_run_at?: string | null;
  last_ai_consolidation_at?: string | null;
  auto_link_fixes: DreamHunk[];
  duplicate_pairs: DuplicatePair[];
  unconsolidated_journals: string[];
  high_drift_notes: HighDriftNote[];
  cold_memory_pointers: string[];
  bloated_notes: BloatedNote[];
  dream_prompt: string;
  pending_proposals: DreamProposal[];
  ollama_available: boolean;
  ollama_chat_models: string[];
  available_dream_agents?: DreamAgentOption[];
  preferred_dream_agent?: string;
  preferred_dream_models?: Record<string, string>;
  auto_dream_enabled: boolean;
  auto_dream_hour?: number;
  auto_dream_minute?: number;
  is_primary_mac: boolean;
}

export interface DreamApplyResult {
  applied: number;
  skipped: string[];
  backup_id?: string | null;
  applied_paths: string[];
}

export interface McpEventRecord {
  ts: number;
  tool: string;
  mode: string;
  target: string;
  hits: number;
  latency_ms: number;
  chars_returned: number;
}

export interface McpTelemetrySummary {
  total_calls: number;
  avg_latency_ms: number;
  total_chars_returned: number;
  recent: McpEventRecord[];
}

export interface TraySnapshot {
  vault_initialized: boolean;
  agents: AgentHealthCard[];
  unconnected_detected: AgentHealthCard[];
  total_per_turn_tokens_est: number;
  notes_count: number;
}

export interface UrlMetadata {
  url: string;
  title: string;
  description: string;
  suggested_slug: string;
}

export interface CompiledPromptField {
  id: string;
  label: string;
  text: string;
  char_count: number;
  char_limit?: number | null;
  over_limit: boolean;
}

export interface ChatAppCard {
  id: string;
  display_name: string;
  subtitle: string;
  installed_locally: boolean;
  live_memory_mode: "local_mcp" | "remote_mcp" | string;
  live_memory_connected: boolean;
  live_memory_detail: string;
  remote_mcp_url?: string | null;
  settings_url: string;
  tone_override: string;
  fields: CompiledPromptField[];
  memory_handoff_prompt: string;
  compiled_hash: string;
  last_synced_hash: string;
  last_synced_at: string;
  needs_sync: boolean;
  setup_steps: string[];
}

export interface ImportChatMemoriesReport {
  rel_path: string;
  imported_count: number;
  skipped_duplicates: number;
}

export interface DashboardSnapshot {
  app_version?: string;
  vault_initialized: boolean;
  config: AppConfig;
  manifest: AgentsManifest;
  agents: AgentHealthCard[];
  unconnected_detected: AgentHealthCard[];
  builtin_presets: AgentAdapter[];
  ollama_status: OllamaEmbeddingStatus;
  knowledge_graph: KnowledgeGraph;
  budgets: BudgetMetrics;
  skills: SkillEntry[];
  journals: JournalEntry[];
  memory_notes: MemoryNote[];
  sources: MemoryNote[];
  claims: TaskClaim[];
  backups: BackupSummary[];
  conflicts: SyncConflict[];
  git: GitHistorianStatus;
  devices_count: number;
  vault_health: VaultHealthReport;
  mcp_telemetry: McpTelemetrySummary;
  chat_apps: ChatAppCard[];
  pending_dream_count?: number;
}

export interface SyncActionLog {
  agent_id: string;
  category: string;
  status: "ok" | "warn" | "error" | "skipped" | string;
  message: string;
}

export interface SyncReport {
  backup_id?: string | null;
  backed_up_files: number;
  synced_agents: number;
  warnings: number;
  errors: number;
  logs: SyncActionLog[];
}

export interface McpHealthReport {
  reachable: boolean;
  engine_active: string;
  command: string;
  args: string[];
  index_dir: string;
  index_outside_vault: boolean;
  tool_count: number;
  tools: string[];
  latency_ms: number;
  message: string;
  hybrid_status: OllamaEmbeddingStatus;
}

export interface VaultSearchHit {
  rel_path: string;
  title: string;
  snippet: string;
  score: number;
  match_mode: "hybrid" | "fts5" | "semantic" | string;
  semantic_sim?: number | null;
  confidence?: string;
}

export interface McpSearchResponse {
  engine_used: string;
  search_mode: string;
  query: string;
  latency_ms: number;
  raw_mcp_output?: string | null;
  hits: VaultSearchHit[];
}

export interface SyncthingFolderStatus {
  id: string;
  label: string;
  path?: string;
  state: string;
  need_bytes: number;
  global_bytes?: number;
  global_files: number;
  local_files: number;
}

export interface SyncthingStatus {
  installed: boolean;
  running: boolean;
  api_url: string;
  version?: string | null;
  device_id?: string | null;
  folders: SyncthingFolderStatus[];
  message: string;
}

export interface VaultChangeEvent {
  kind: string;
  paths: string[];
  timestamp: string;
}

export interface LinkedDevice {
  device_id: string;
  hostname: string;
  display_name: string;
  machine_role: MachineRole;
  os_arch: string;
  app_version: string;
  is_this_device: boolean;
  status: "online" | "syncing" | "offline" | "idle" | string;
  syncthing_device_id?: string | null;
  syncthing_connected: boolean;
  sync_completion_pct?: number | null;
  connected_agents: string[];
  vault_note_count: number;
  last_seen_at: string;
  transport: "syncthing" | "git" | "local" | string;
}

export interface CloudClientConnection {
  client_name: string;
  status: "connected" | "registered" | string;
  active_tokens: number;
  scope: string;
  expires_at?: number | null;
}

export interface RemoteTunnelInfo {
  http_mcp_running: boolean;
  port: number;
  tunnel_running: boolean;
  public_url?: string | null;
  oauth_enabled: boolean;
  cloud_mcp_active?: boolean;
  cloud_mcp_url?: string | null;
  mobile_app_url?: string | null;
  tunnel_kind?: string;
  allowed_host?: string | null;
}

export interface DirectTunnelStatus {
  provider: "cloudflare_named" | "tailscale_funnel" | "none" | string;
  hostname?: string | null;
  mcp_url?: string | null;
  mobile_app_url?: string | null;
  running: boolean;
  http_mcp_running: boolean;
  host_locked: boolean;
  live_verified: boolean;
  cloudflared_installed: boolean;
  tailscale_installed: boolean;
  tailscale_running: boolean;
  tailscale_dns_name?: string | null;
  security_posture: string[];
  message?: string | null;
}

export interface DevicesOverview {
  this_device_id: string;
  this_syncthing_id?: string | null;
  syncthing_installed: boolean;
  syncthing_running: boolean;
  syncthing_version?: string | null;
  vault_folder_shared: boolean;
  git_remote_url?: string | null;
  devices: LinkedDevice[];
  cloud_clients: CloudClientConnection[];
  remote_tunnel: RemoteTunnelInfo;
  direct_tunnel?: DirectTunnelStatus | null;
}

export interface SyncAllDevicesReport {
  synced_local_agents: number;
  indexed_notes: number;
  syncthing_triggered: boolean;
  syncthing_peers_online: number;
  git_result: string;
  timestamp: string;
  summary: string;
  has_errors: boolean;
  errors: string[];
}

export interface CloudMcpStatus {
  configured: boolean;
  active_in_manifest: boolean;
  url: string;
  has_token: boolean;
  token_preview: string;
  last_synced_at: string;
  last_summary: string;
}

export interface CloudProbeReport {
  reachable: boolean;
  latency_ms: number;
  tools: string[];
  status_summary: string;
  message: string;
}

export interface CloudSyncReport {
  pushed: number;
  pulled: number;
  unchanged: number;
  conflicts: number;
  skipped: number;
  errors: string[];
  summary: string;
  synced_at: string;
}

export interface CloudConnectOutcome {
  status: CloudMcpStatus;
  probe: CloudProbeReport;
  sync_report: SyncReport;
  cloud_sync?: CloudSyncReport | null;
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_name: string;
  release_notes: string;
  published_at: string;
  download_url: string;
  checksum_url: string;
  asset_name: string;
  asset_size_bytes: number;
  release_page_url: string;
  supported_arch: boolean;
  checked_at: string;
}

export interface UpdateProgress {
  stage: "checking" | "downloading" | "verifying" | "installing" | "restarting" | "done" | "error" | string;
  percent: number;
  message: string;
}

export interface UpdateInstallResult {
  installed_version: string;
  install_path: string;
  relaunch_scheduled: boolean;
}
