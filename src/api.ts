import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AgentAdapter,
  AgentsManifest,
  AppConfig,
  BudgetMetrics,
  CloudConnectOutcome,
  CloudMcpStatus,
  CloudSyncReport,
  DashboardSnapshot,
  DevicesOverview,
  DirectTunnelStatus,
  DreamAgentModelsResult,
  DreamApplyResult,
  DreamBrief,
  DreamHunk,
  DreamProposal,
  GitHistorianStatus,
  HybridIndexStats,
  ImportChatMemoriesReport,
  McpHealthReport,
  McpSearchResponse,
  SyncAllDevicesReport,
  SyncReport,
  SyncthingStatus,
  TaskClaim,
  TraySnapshot,
  UpdateInfo,
  UpdateInstallResult,
  UpdateProgress,
  UrlMetadata,
  VaultChangeEvent,
} from "./types";

export const api = {
  getSnapshot: () => invoke<DashboardSnapshot>("get_dashboard_snapshot"),
  getTraySnapshot: () => invoke<TraySnapshot>("get_tray_snapshot_cmd"),
  bootstrapFreshVault: (selectedAgentIds?: string[] | null) =>
    invoke<SyncReport>("bootstrap_fresh_vault_cmd", {
      selectedAgentIds: selectedAgentIds ?? null,
    }),
  saveChatAppTone: (appId: string, toneOverride: string) =>
    invoke<void>("save_chat_app_tone_cmd", { appId, toneOverride }),
  markChatAppSynced: (appId: string, compiledHash: string) =>
    invoke<void>("mark_chat_app_synced_cmd", { appId, compiledHash }),
  importChatMemories: (appId: string, rawText: string) =>
    invoke<ImportChatMemoriesReport>("import_chat_memories_cmd", { appId, rawText }),
  syncAll: (onlyAgentId?: string | null) =>
    invoke<SyncReport>("sync_all_cmd", { onlyAgentId: onlyAgentId ?? null }),
  autoDiscoverSyncAll: () => invoke<SyncReport>("auto_discover_sync_all_cmd"),
  connectAgentOneClick: (agentId: string) =>
    invoke<SyncReport>("connect_agent_one_click_cmd", { agentId }),
  checkMcpHealth: () => invoke<McpHealthReport>("check_mcp_health_cmd"),
  searchMcp: (query: string) => invoke<McpSearchResponse>("search_mcp_cmd", { query }),
  reindexHybrid: () => invoke<HybridIndexStats>("reindex_hybrid_cmd"),
  pullOllamaModel: (model: string) => invoke<string>("pull_ollama_model_cmd", { model }),
  setMcpEngine: (engine: string) => invoke<AgentsManifest>("set_mcp_engine_cmd", { engine }),
  toggleAgent: (agentId: string, enabled: boolean) =>
    invoke<AgentsManifest>("toggle_agent_cmd", { agentId, enabled }),
  upsertAgent: (adapter: AgentAdapter) => invoke<AgentsManifest>("upsert_agent_cmd", { adapter }),
  deleteAgent: (agentId: string) => invoke<AgentsManifest>("delete_agent_cmd", { agentId }),
  toggleSkill: (skillName: string, agentId: string | null, enabled: boolean) =>
    invoke<SyncReport>("toggle_skill_cmd", { skillName, agentId, enabled }),
  createSkill: (slug: string, description: string, body: string) =>
    invoke<string>("create_skill_cmd", { slug, description, body }),
  deleteSkill: (skillDirName: string) =>
    invoke<string>("delete_skill_cmd", { skillDirName }),
  restoreBackup: (backupId: string) => invoke<string[]>("restore_backup_cmd", { backupId }),
  readVaultFile: (relPath: string) => invoke<string>("read_vault_file_cmd", { relPath }),
  writeVaultFile: (relPath: string, content: string) =>
    invoke<BudgetMetrics>("write_vault_file_cmd", { relPath, content }),
  deleteVaultFile: (relPath: string) => invoke<string>("delete_vault_file_cmd", { relPath }),
  writeMemoryNote: (params: {
    noteType: string;
    slug: string;
    title: string;
    body: string;
    agentId: string;
    tags: string[];
    supersedesId?: string | null;
    confidence?: string | null;
    evidence?: string | null;
  }) =>
    invoke<string>("write_memory_note_cmd", {
      noteType: params.noteType,
      slug: params.slug,
      title: params.title,
      body: params.body,
      agentId: params.agentId,
      tags: params.tags,
      supersedesId: params.supersedesId ?? null,
      confidence: params.confidence ?? null,
      evidence: params.evidence ?? null,
    }),
  createClaim: (taskId: string, agentId: string, branch: string, notes: string) =>
    invoke<TaskClaim>("create_claim_cmd", { taskId, agentId, branch, notes }),
  releaseClaim: (taskId: string, deleteFile: boolean) =>
    invoke<void>("release_claim_cmd", { taskId, deleteFile }),
  getSyncthingStatus: () => invoke<SyncthingStatus>("get_syncthing_status_cmd"),
  getDevicesOverview: () => invoke<DevicesOverview>("get_devices_overview_cmd"),
  syncAllDevices: () => invoke<SyncAllDevicesReport>("sync_all_devices_cmd"),
  enablePeerSync: () => invoke<string>("enable_peer_sync_cmd"),
  prepareCompanionMac: () => invoke<string>("prepare_companion_mac_cmd"),
  pairSyncthingDevice: (peerDeviceId: string, peerName: string) =>
    invoke<string>("pair_syncthing_device_cmd", { peerDeviceId, peerName }),
  unpairDevice: (deviceId: string, syncthingDeviceId?: string | null) =>
    invoke<string>("unpair_device_cmd", {
      deviceId,
      syncthingDeviceId: syncthingDeviceId ?? null,
    }),
  revokeCloudClient: (clientName: string) =>
    invoke<string>("revoke_cloud_client_cmd", { clientName }),
  setVaultGitRemote: (remoteUrl: string) =>
    invoke<string>("set_vault_git_remote_cmd", { remoteUrl }),
  resolveConflict: (
    conflictRelPath: string,
    originalRelPath: string,
    resolution: "keep_local" | "keep_conflict" | "save_merged",
    mergedContent?: string | null
  ) =>
    invoke<string>("resolve_conflict_cmd", {
      conflictRelPath,
      originalRelPath,
      resolution,
      mergedContent: mergedContent ?? null,
    }),
  gitSnapshot: (agentTag: string, summary?: string | null) =>
    invoke<string>("git_snapshot_cmd", { agentTag, summary: summary ?? null }),
  toggleAutoSnapshot: (enabled: boolean, intervalMinutes: number) =>
    invoke<GitHistorianStatus>("toggle_auto_snapshot_cmd", { enabled, intervalMinutes }),
  getDreamBrief: () => invoke<DreamBrief>("get_dream_brief_cmd"),
  applyDreamHunks: (hunks: DreamHunk[]) =>
    invoke<DreamApplyResult>("apply_dream_hunks_cmd", { hunks }),
  applyStagedProposal: (proposalId: string, hunkIds?: string[] | null) =>
    invoke<DreamApplyResult>("apply_staged_proposal_cmd", {
      proposalId,
      hunkIds: hunkIds ?? null,
    }),
  dismissStagedProposal: (proposalId: string) =>
    invoke<void>("dismiss_staged_proposal_cmd", { proposalId }),
  draftDreamOllama: (model?: string | null) =>
    invoke<DreamProposal>("draft_dream_ollama_cmd", { model: model ?? null }),
  listDreamAgentModels: (agentId: string, forceRefresh = false) =>
    invoke<DreamAgentModelsResult>("list_dream_agent_models_cmd", {
      agentId,
      forceRefresh,
    }),
  draftDreamWithAgent: (agentId?: string | null, model?: string | null, deep = false) =>
    invoke<DreamProposal>("draft_dream_with_agent_cmd", {
      agentId: agentId ?? null,
      model: model ?? null,
      deep,
    }),
  cancelDreamRun: () => invoke<boolean>("cancel_dream_run_cmd"),
  setDreamAgent: (agentId: string) =>
    invoke<string>("set_dream_agent_cmd", { agentId }),
  setDreamAgentModel: (agentId: string, model: string) =>
    invoke<string>("set_dream_agent_model_cmd", { agentId, model }),
  toggleAutoDream: (enabled: boolean, hour?: number, minute?: number) =>
    invoke<boolean>("toggle_auto_dream_cmd", {
      enabled,
      hour: hour ?? null,
      minute: minute ?? null,
    }),
  getBootstrapScript: () => invoke<string>("get_bootstrap_script_cmd"),
  exportBootstrapScript: () => invoke<string>("export_bootstrap_script_cmd"),
  updateAppConfig: (config: AppConfig) => invoke<AppConfig>("update_app_config_cmd", { config }),
  saveKeybindings: (keybindings: Record<string, string>) =>
    invoke<AppConfig>("save_keybindings_cmd", { keybindings }),
  togglePinNote: (relPath: string) => invoke<string[]>("toggle_pin_note_cmd", { relPath }),
  openVaultPathInDashboard: (relPath: string) =>
    invoke<void>("open_vault_path_in_dashboard_cmd", { relPath }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url_cmd", { url }),
  fetchUrlMetadata: (url: string) => invoke<UrlMetadata>("fetch_url_metadata_cmd", { url }),
  openMainDashboard: () => invoke<void>("open_main_dashboard_cmd"),
  hideTrayPopover: () => invoke<void>("hide_tray_popover_cmd"),
  setAppTheme: (dark: boolean) => invoke<void>("set_app_theme_cmd", { dark }),
  setLiquidGlass: (style: string, transparency: number, persist = true) =>
    invoke<void>("set_liquid_glass_cmd", { style, transparency, persist }),
  getCloudMcpStatus: () => invoke<CloudMcpStatus>("get_cloud_mcp_status_cmd"),
  connectCloudMcp: (
    url: string,
    token: string,
    migrateAgents = true,
    runInitialSync = true
  ) =>
    invoke<CloudConnectOutcome>("connect_cloud_mcp_cmd", {
      url,
      token,
      migrateAgents,
      runInitialSync,
    }),
  disconnectCloudMcp: () => invoke<SyncReport>("disconnect_cloud_mcp_cmd"),
  syncCloudBidirectional: () => invoke<CloudSyncReport>("sync_cloud_bidirectional_cmd"),
  getDirectTunnelStatus: () => invoke<DirectTunnelStatus>("get_direct_tunnel_status_cmd"),
  setupCloudflareNamedTunnel: (hostname: string, token: string) =>
    invoke<DirectTunnelStatus>("setup_cloudflare_named_tunnel_cmd", { hostname, token }),
  setupTailscaleFunnel: () => invoke<DirectTunnelStatus>("setup_tailscale_funnel_cmd"),
  disconnectDirectTunnel: () => invoke<DirectTunnelStatus>("disconnect_direct_tunnel_cmd"),
  checkForUpdates: (force = false) =>
    invoke<UpdateInfo>("check_for_updates_cmd", { force }),
  installAppUpdate: () => invoke<UpdateInstallResult>("install_app_update_cmd"),
  quitApp: () => invoke<void>("quit_app_cmd"),
  onVaultChanged: (cb: (ev: VaultChangeEvent) => void): Promise<UnlistenFn> =>
    listen<VaultChangeEvent>("vault-changed", (e) => cb(e.payload)),
  onOpenVaultPath: (cb: (relPath: string) => void): Promise<UnlistenFn> =>
    listen<string>("open-vault-path", (e) => cb(e.payload)),
  onTrayOpened: (cb: () => void): Promise<UnlistenFn> =>
    listen("tray-popover-opened", () => cb()),
  onTraySyncComplete: (cb: () => void): Promise<UnlistenFn> =>
    listen("tray-sync-complete", () => cb()),
  onGlassSettingsChanged: (
    cb: (ev: { style: string; transparency: number }) => void
  ): Promise<UnlistenFn> =>
    listen<{ style: string; transparency: number }>("glass-settings-changed", (e) => cb(e.payload)),
  onUpdateProgress: (cb: (progress: UpdateProgress) => void): Promise<UnlistenFn> =>
    listen<UpdateProgress>("update-progress", (e) => cb(e.payload)),
};
