import React, { useEffect, useState } from "react";
import {
  Activity,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  MessageSquare,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  AgentAdapter,
  ChatAppCard,
  DashboardSnapshot,
  McpHealthReport,
  SyncReport,
  ToastAction,
} from "../types";
import { AgentIcon, StatusDot, StatusIndicator } from "./AgentIcon";
import { AddAgentModal } from "./AddAgentModal";

interface RegistryViewProps {
  snapshot: DashboardSnapshot;
  lastSyncReport: SyncReport | null;
  syncing: boolean;
  onSyncAll: (agentId?: string) => void;
  onConnectAgent?: (agentId: string) => void;
  onOpenVaultPath?: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, action?: ToastAction) => void;
}

function formatBackupTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function RegistryView({
  snapshot,
  lastSyncReport,
  syncing,
  onSyncAll,
  onConnectAgent,
  onOpenVaultPath,
  onRefresh,
  onNotify,
}: RegistryViewProps) {
  const [selectedChatAppId, setSelectedChatAppId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(
    snapshot.manifest.agents.find((a) => a.enabled && a.id !== "claude-desktop")?.id ??
      snapshot.manifest.agents.find((a) => a.id !== "claude-desktop")?.id ??
      null
  );
  const [showAdd, setShowAdd] = useState(false);
  const [showBackups, setShowBackups] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [testingMcp, setTestingMcp] = useState(false);
  const [mcpProbe, setMcpProbe] = useState<McpHealthReport | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Chat App personality override & inbound memory import state
  const [toneDraft, setToneDraft] = useState("");
  const [savingTone, setSavingTone] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importText, setImportText] = useState("");
  const [importingMem, setImportingMem] = useState(false);

  const builtInIds = new Set([
    "codex",
    "antigravity",
    "hermes",
    "claude-code",
    "claude-desktop",
    "gemini-cli",
    "pi",
    "cursor",
    "opencode",
    "windsurf",
    "zed",
    "vscode-copilot",
  ]);

  const chatApps = snapshot.chat_apps ?? [];
  const selectedChatApp: ChatAppCard | null =
    selectedChatAppId ? chatApps.find((c) => c.id === selectedChatAppId) ?? null : null;

  useEffect(() => {
    if (selectedChatApp) {
      setToneDraft(selectedChatApp.tone_override ?? "");
    }
  }, [selectedChatApp?.id, selectedChatApp?.tone_override]);

  useEffect(() => {
    if (!showBackups) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const modals = document.querySelectorAll('[data-modal="true"]');
        if (modals.length > 1) return;
        e.preventDefault();
        setShowBackups(false);
        setConfirmRestoreId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showBackups]);

  useEffect(() => {
    if (!showImportModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !importingMem) {
        e.preventDefault();
        setShowImportModal(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showImportModal, importingMem]);

  useEffect(() => {
    setConfirmDeleteId(null);
  }, [selectedId]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Copied ${label}`);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        onNotify(`Copied ${label}`);
      } catch {
        onNotify(`Could not copy ${label}`);
      }
    }
  };

  const handleToggle = async (agentId: string, nextEnabled: boolean) => {
    try {
      await api.toggleAgent(agentId, nextEnabled);
      if (nextEnabled) {
        await api.syncAll(agentId);
      }
      await onRefresh();
      onNotify(nextEnabled ? `Connected ${agentId}` : `Paused ${agentId}`);
    } catch (e) {
      onNotify(`Could not update ${agentId}: ${String(e)}`);
    }
  };

  const handleEngineSwitch = async (engine: string) => {
    try {
      await api.setMcpEngine(engine);
      await api.syncAll(null);
      await onRefresh();
      onNotify(`Switched local search engine to ${engine}`);
    } catch (e) {
      onNotify(`Engine switch failed: ${String(e)}`);
    }
  };

  const handleTestMcp = async () => {
    setTestingMcp(true);
    try {
      const rep = await api.checkMcpHealth();
      setMcpProbe(rep);
      await onRefresh();
      onNotify(
        rep.reachable
          ? `Live memory server online (${rep.tool_count} tools, ${rep.latency_ms} ms)`
          : rep.message
      );
    } catch (e) {
      onNotify(`Server health check failed: ${String(e)}`);
    } finally {
      setTestingMcp(false);
    }
  };

  const handleAddAgent = async (adapter: AgentAdapter) => {
    await api.upsertAgent(adapter);
    await api.syncAll(adapter.id);
    await onRefresh();
    setSelectedChatAppId(null);
    setSelectedId(adapter.id);
    onNotify(`Added ${adapter.display_name}`);
  };

  const handleDelete = async (agentId: string) => {
    if (confirmDeleteId !== agentId) {
      setConfirmDeleteId(agentId);
      return;
    }
    try {
      await api.deleteAgent(agentId);
      await onRefresh();
      setSelectedId(null);
      setConfirmDeleteId(null);
      onNotify(`Removed ${agentId}`);
    } catch (e) {
      onNotify(`Could not remove: ${String(e)}`);
    }
  };

  const handleRestore = async (backupId: string) => {
    if (confirmRestoreId !== backupId) {
      setConfirmRestoreId(backupId);
      return;
    }
    setRestoringId(backupId);
    try {
      const files = await api.restoreBackup(backupId);
      await onRefresh();
      setConfirmRestoreId(null);
      onNotify(`Restored ${files.length} file(s) from backup`);
    } catch (e) {
      onNotify(`Restore failed: ${String(e)}`);
    } finally {
      setRestoringId(null);
    }
  };

  const handleCopyAndMarkSynced = async (app: ChatAppCard, fieldIdx?: number) => {
    const text =
      fieldIdx !== undefined
        ? app.fields[fieldIdx]?.text ?? ""
        : app.fields.map((f) => f.text).join("\n\n");
    await copyText(
      text,
      fieldIdx !== undefined
        ? `${app.display_name} (${app.fields[fieldIdx]?.label})`
        : `${app.display_name} personality`
    );
    if (fieldIdx === undefined || app.fields.length === 1) {
      try {
        await api.markChatAppSynced(app.id, app.compiled_hash);
        await onRefresh();
      } catch {
        // non-blocking
      }
    }
  };

  const handleMarkSyncedOnly = async (app: ChatAppCard) => {
    try {
      await api.markChatAppSynced(app.id, app.compiled_hash);
      await onRefresh();
      onNotify(`Marked ${app.display_name} personality as synced`);
    } catch (e) {
      onNotify(String(e));
    }
  };

  const handleSaveTone = async () => {
    if (!selectedChatApp || savingTone) return;
    setSavingTone(true);
    try {
      await api.saveChatAppTone(selectedChatApp.id, toneDraft);
      await onRefresh();
      onNotify(`Updated ${selectedChatApp.display_name} personality style`);
    } catch (e) {
      onNotify(String(e));
    } finally {
      setSavingTone(false);
    }
  };

  const handleImportMemories = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChatApp || !importText.trim() || importingMem) return;
    setImportingMem(true);
    try {
      const rep = await api.importChatMemories(selectedChatApp.id, importText);
      setImportText("");
      setShowImportModal(false);
      await onRefresh();
      const dupMsg = rep.skipped_duplicates > 0 ? ` (${rep.skipped_duplicates} duplicate skipped)` : "";
      onNotify(
        rep.imported_count > 0
          ? `Imported ${rep.imported_count} memory item(s) from ${selectedChatApp.display_name}${dupMsg}`
          : `All pasted items were already in your memory folder`,
        rep.imported_count > 0 && onOpenVaultPath
          ? {
              label: "Open note",
              onClick: () => onOpenVaultPath(rep.rel_path),
            }
          : undefined
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setImportingMem(false);
    }
  };

  const cardById = new Map(snapshot.agents.map((a) => [a.id, a]));
  // Claude Desktop is featured directly under Chat Apps above so it isn't duplicated here
  const codingAdapters = snapshot.manifest.agents.filter((a) => a.id !== "claude-desktop");
  const sortedAdapters = [...codingAdapters].sort((a, b) => {
    const ca = cardById.get(a.id);
    const cb = cardById.get(b.id);
    const score = (x: AgentAdapter, c?: { detected: boolean }) =>
      x.enabled ? 0 : c?.detected ? 1 : 2;
    return score(a, ca) - score(b, cb) || a.display_name.localeCompare(b.display_name);
  });

  const selectedAdapter = !selectedChatApp
    ? codingAdapters.find((a) => a.id === selectedId) ?? sortedAdapters[0] ?? null
    : null;
  const selectedCard = selectedAdapter ? cardById.get(selectedAdapter.id) : undefined;
  const driftedAgents = snapshot.agents.filter((a) => a.enabled && a.overall_status !== "green");

  const renderCopyablePath = (p: string) => (
    <dd key={p}>
      <button
        type="button"
        onClick={() => copyText(p, "path")}
        title="Click to copy path"
        className="group w-full text-left font-mono text-[11px] break-all flex items-start justify-between gap-2 py-0.5 rounded hover:underline cursor-pointer"
        style={{ color: "var(--ink-3)" }}
      >
        <span>{p}</span>
        <Copy className="w-3 h-3 mt-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
      </button>
    </dd>
  );

  return (
    <div className="h-full flex overflow-hidden">
      {/* Main Roster: Chat Apps + Coding Agents */}
      <div className="flex-1 overflow-y-auto px-12 pt-8 pb-16">
        <div className="max-w-[660px] space-y-8">
          <header className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-[22px] font-semibold" style={{ color: "var(--ink)" }}>
                Apps &amp; Agents
              </h1>
              <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
                Sync your personality, rules, skills, and shared memory across daily chat apps and coding agents.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => setShowBackups(true)}
                className="h-8 px-2.5 rounded-lg text-xs font-medium btn-ghost inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArchiveRestore className="w-3.5 h-3.5" />
                <span>Backups</span>
              </button>
              <button
                onClick={() => setShowAdd(true)}
                className="h-8 px-2.5 rounded-lg text-xs font-medium btn-subtle inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
              <button
                onClick={() => onSyncAll()}
                disabled={syncing}
                className="h-8 px-3 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
                <span>Sync all</span>
              </button>
            </div>
          </header>

          {/* Drift repair banner when any enabled agent needs healing */}
          {driftedAgents.length > 0 && (
            <div
              className="px-4 py-2.5 rounded-xl flex items-center justify-between gap-3 text-xs"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              <span className="font-medium">
                {driftedAgents.length} connected tool{driftedAgents.length === 1 ? "" : "s"} out of sync (
                {driftedAgents.map((a) => a.display_name).join(", ")})
              </span>
              <button
                type="button"
                disabled={syncing}
                onClick={() => onSyncAll()}
                className="h-7 px-2.5 rounded-md btn-primary text-xs font-medium shrink-0 cursor-pointer disabled:opacity-50"
              >
                Repair now
              </button>
            </div>
          )}

          {/* Section 1: Chat Apps (Claude Desktop, Gemini App, ChatGPT) */}
          {chatApps.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-baseline justify-between">
                <h2 className="text-xs font-semibold" style={{ color: "var(--ink-2)" }}>
                  Chat apps
                </h2>
                <span className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                  Personality instructions &amp; shared memory bridge
                </span>
              </div>
              <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                {chatApps.map((app) => {
                  const isSel = selectedChatApp?.id === app.id;
                  const dotStatus = app.live_memory_connected
                    ? app.needs_sync && app.last_synced_hash
                      ? "amber"
                      : "green"
                    : app.last_synced_hash && !app.needs_sync
                    ? "green"
                    : app.installed_locally
                    ? "amber"
                    : "disabled";
                  return (
                    <div
                      key={app.id}
                      onClick={() => {
                        setSelectedChatAppId(app.id);
                        setSelectedId(null);
                      }}
                      data-selected={isSel}
                      className="row-interactive px-3 -mx-3 h-12 rounded-lg flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <StatusDot status={dotStatus} />
                        <MessageSquare className="w-4 h-4 shrink-0" style={{ color: "var(--ink-2)" }} />
                        <div className="min-w-0">
                          <span className="text-[13.5px] font-medium truncate" style={{ color: "var(--ink)" }}>
                            {app.display_name}
                          </span>
                          <span className="ml-2 text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                            {app.subtitle}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 text-xs">
                        {app.live_memory_connected && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[11px] font-medium"
                            style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
                          >
                            Live memory
                          </span>
                        )}
                        {app.needs_sync && app.last_synced_hash ? (
                          <span
                            className="px-1.5 py-0.5 rounded text-[11px] font-medium"
                            style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                          >
                            Personality updated
                          </span>
                        ) : !app.needs_sync && app.last_synced_hash ? (
                          <span className="text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                            Synced
                          </span>
                        ) : (
                          <span className="text-[11.5px]" style={{ color: "var(--accent)" }}>
                            Configure
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Section 2: Coding Agents */}
          <section className="space-y-2">
            <div className="flex items-baseline justify-between">
              <h2 className="text-xs font-semibold" style={{ color: "var(--ink-2)" }}>
                Coding agents
              </h2>
              <span className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                Automatic local rules, skills &amp; live search
              </span>
            </div>
            <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
              {sortedAdapters.map((adapter) => {
                const card = cardById.get(adapter.id);
                const isSelected = !selectedChatApp && selectedAdapter?.id === adapter.id;
                return (
                  <div
                    key={adapter.id}
                    onClick={() => {
                      setSelectedChatAppId(null);
                      setSelectedId(adapter.id);
                    }}
                    data-selected={isSelected}
                    className="row-interactive px-3 -mx-3 h-12 rounded-lg flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <StatusDot status={card?.overall_status ?? "disabled"} />
                      <AgentIcon icon={adapter.icon} className="w-4 h-4 shrink-0" />
                      <span className="text-[13.5px] font-medium truncate" style={{ color: "var(--ink)" }}>
                        {adapter.display_name}
                      </span>
                      {!adapter.enabled && card?.detected && (
                        <span
                          className="text-[11px] font-medium px-1.5 py-0.5 rounded"
                          style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                        >
                          Detected
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <span className="text-xs" style={{ color: "var(--ink-3)" }}>
                        {adapter.enabled
                          ? card?.overall_status === "green"
                            ? "Synced"
                            : "Needs repair"
                          : card?.detected
                          ? "Ready"
                          : "Not installed"}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={adapter.enabled}
                        data-checked={adapter.enabled}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggle(adapter.id, !adapter.enabled);
                        }}
                        className="switch-track"
                      >
                        <span className="switch-thumb" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {lastSyncReport && (
            <details className="pt-2 text-xs" style={{ color: "var(--ink-2)" }}>
              <summary className="cursor-pointer select-none" style={{ color: "var(--ink-3)" }}>
                Last sync log ({lastSyncReport.synced_agents} tools, {lastSyncReport.backed_up_files} backups)
              </summary>
              <div className="mt-2 space-y-1 font-mono text-[11px] pl-3 select-text">
                {lastSyncReport.logs.slice(0, 14).map((l, i) => (
                  <div key={i} className="truncate">
                    <span style={{ color: l.status === "error" ? "var(--err)" : "var(--ok)" }}>
                      [{l.status}]
                    </span>{" "}
                    {l.agent_id}: {l.message}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      </div>

      {/* Right Inspector: Chat App Personality & Memory Manager OR Coding Agent Inspector */}
      {selectedChatApp ? (
        <aside
          className="w-[400px] shrink-0 border-l overflow-y-auto px-6 pt-8 pb-10 space-y-6 text-xs"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold" style={{ color: "var(--ink)" }}>
                {selectedChatApp.display_name}
              </h2>
              <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                {selectedChatApp.subtitle}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void api.openExternalUrl(selectedChatApp.settings_url)}
              className="h-7 px-2.5 rounded-md btn-subtle font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <span>Open settings</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          {/* Live Memory Connection Box */}
          <div
            className="p-3.5 rounded-xl space-y-2.5"
            style={{ backgroundColor: "var(--surface-subtle)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-2" style={{ color: "var(--ink)" }}>
                <StatusDot status={selectedChatApp.live_memory_connected ? "green" : "amber"} />
                <span>Live shared memory</span>
              </span>
              {selectedChatApp.id === "claude-desktop" && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => {
                    if (selectedChatApp.live_memory_connected) {
                      onSyncAll("claude-desktop");
                    } else if (onConnectAgent) {
                      onConnectAgent("claude-desktop");
                    } else {
                      void handleToggle("claude-desktop", true);
                    }
                  }}
                  className="h-6 px-2.5 rounded-md btn-primary text-[11px] font-medium cursor-pointer disabled:opacity-50"
                >
                  {selectedChatApp.live_memory_connected ? "Repair link" : "Connect live memory"}
                </button>
              )}
            </div>
            <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--ink-2)" }}>
              {selectedChatApp.live_memory_detail}
            </p>
            {selectedChatApp.live_memory_mode === "remote_mcp" && selectedChatApp.remote_mcp_url && (
              <div className="flex items-center gap-1.5 pt-0.5">
                <code
                  className="flex-1 px-2 py-1 rounded border font-mono text-[10.5px] truncate select-text"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                >
                  {selectedChatApp.remote_mcp_url}
                </code>
                <button
                  type="button"
                  onClick={() => copyText(selectedChatApp.remote_mcp_url!, "connector URL")}
                  className="h-6 px-2 rounded btn-subtle text-[11px] cursor-pointer shrink-0"
                >
                  Copy
                </button>
              </div>
            )}
          </div>

          {/* Compiled Personality & Custom Instructions */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="font-semibold" style={{ color: "var(--ink)" }}>
                  Personality &amp; instructions
                </div>
                <div className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                  Compiled live from{" "}
                  <button
                    type="button"
                    onClick={() => onOpenVaultPath?.("AGENTS.md")}
                    className="underline cursor-pointer"
                  >
                    AGENTS.md
                  </button>{" "}
                  &amp;{" "}
                  <button
                    type="button"
                    onClick={() => onOpenVaultPath?.("USER.md")}
                    className="underline cursor-pointer"
                  >
                    USER.md
                  </button>
                </div>
              </div>
              {selectedChatApp.needs_sync ? (
                <button
                  type="button"
                  onClick={() => void handleMarkSyncedOnly(selectedChatApp)}
                  className="h-6 px-2 rounded-md text-[11px] font-medium cursor-pointer"
                  style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                  title="Mark current personality as pasted into this app"
                >
                  Mark synced
                </button>
              ) : (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium"
                  style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
                >
                  <Check className="w-3 h-3" />
                  <span>Synced</span>
                </span>
              )}
            </div>

            {selectedChatApp.fields.map((field, idx) => (
              <div
                key={field.id}
                className="rounded-xl border overflow-hidden"
                style={{ borderColor: "var(--hairline)" }}
              >
                <div
                  className="px-3 py-2 border-b flex items-center justify-between gap-2"
                  style={{ backgroundColor: "var(--canvas)", borderColor: "var(--hairline)" }}
                >
                  <span className="font-medium text-[11.5px] truncate" style={{ color: "var(--ink)" }}>
                    {field.label}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {field.char_limit && (
                      <span
                        className="text-[10.5px] tabular font-mono"
                        style={{ color: field.over_limit ? "var(--err)" : "var(--ink-3)" }}
                      >
                        {field.char_count} / {field.char_limit}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyAndMarkSynced(selectedChatApp, idx)}
                      className="h-6 px-2 rounded btn-subtle text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </button>
                  </div>
                </div>
                <pre
                  className="p-3 max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed select-text m-0"
                  style={{ backgroundColor: "var(--surface)", color: "var(--ink-2)" }}
                >
                  {field.text}
                </pre>
              </div>
            ))}

            {selectedChatApp.fields.length === 1 && (
              <button
                type="button"
                onClick={() => void handleCopyAndMarkSynced(selectedChatApp)}
                className="w-full h-8 rounded-lg btn-primary font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy &amp; mark personality synced</span>
              </button>
            )}

            {/* Optional Per-App Personality Override */}
            <details className="pt-1">
              <summary className="cursor-pointer font-medium" style={{ color: "var(--ink-2)" }}>
                Custom style override for {selectedChatApp.display_name}
              </summary>
              <div className="mt-2 space-y-2">
                <textarea
                  value={toneDraft}
                  onChange={(e) => setToneDraft(e.target.value)}
                  rows={3}
                  placeholder={`Optional instructions only for ${selectedChatApp.display_name} (e.g. conversational tone, avoid code unless asked)…`}
                  className="w-full p-2.5 rounded-lg border text-xs"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
                <button
                  type="button"
                  disabled={savingTone || toneDraft.trim() === (selectedChatApp.tone_override ?? "").trim()}
                  onClick={handleSaveTone}
                  className="h-7 px-3 rounded-md btn-subtle font-medium cursor-pointer disabled:opacity-45"
                >
                  {savingTone ? "Saving…" : "Save style override"}
                </button>
              </div>
            </details>
          </div>

          {/* Two-Way Memory Bridge */}
          <div className="pt-4 border-t space-y-2.5" style={{ borderColor: "var(--hairline)" }}>
            <div className="font-semibold" style={{ color: "var(--ink)" }}>
              Memory bridge
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => copyText(selectedChatApp.memory_handoff_prompt, "memory snapshot")}
                className="h-8 px-2.5 rounded-lg btn-subtle font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                title="Copy a compact summary of MEMORY.md and active context to paste into any chat"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy memory</span>
              </button>
              <button
                type="button"
                onClick={() => setShowImportModal(true)}
                className="h-8 px-2.5 rounded-lg btn-subtle font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                title={`Import existing memories from ${selectedChatApp.display_name} into MemoryDeck`}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Import memories</span>
              </button>
            </div>
          </div>

          {/* Crisp Setup Checklist */}
          <div className="pt-4 border-t space-y-1.5" style={{ borderColor: "var(--hairline)" }}>
            <div className="font-medium" style={{ color: "var(--ink-2)" }}>
              Quick setup
            </div>
            <ol className="space-y-1.5 pl-4 list-decimal text-[11.5px] leading-relaxed" style={{ color: "var(--ink-3)" }}>
              {selectedChatApp.setup_steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </div>
        </aside>
      ) : selectedAdapter ? (
        <aside
          className="w-[340px] shrink-0 border-l overflow-y-auto px-6 pt-8 pb-8 space-y-6 text-xs"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold" style={{ color: "var(--ink)" }}>
                {selectedAdapter.display_name}
              </h2>
              <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                {selectedCard?.detected ? "Detected on this Mac" : "Not detected yet"}
              </div>
            </div>
            {selectedAdapter.enabled && (
              <button
                onClick={() => onSyncAll(selectedAdapter.id)}
                disabled={syncing}
                className="h-7 px-2.5 rounded-md btn-subtle font-medium cursor-pointer"
              >
                Repair
              </button>
            )}
          </div>

          <dl className="space-y-4">
            <div className="space-y-1">
              <dt className="flex items-center justify-between font-medium" style={{ color: "var(--ink-2)" }}>
                <span>Global rules</span>
                {selectedCard && <StatusIndicator status={selectedCard.rules_status} />}
              </dt>
              {selectedCard?.rules_detail && (
                <dd
                  className="text-[11.5px]"
                  style={{
                    color:
                      selectedCard.rules_status === "error"
                        ? "var(--err)"
                        : selectedCard.rules_status === "warn"
                        ? "var(--warn)"
                        : "var(--ink-2)",
                  }}
                >
                  {selectedCard.rules_detail}
                </dd>
              )}
              {selectedAdapter.rules_mapping.targets.length > 0 ? (
                selectedAdapter.rules_mapping.targets.map(renderCopyablePath)
              ) : (
                <dd style={{ color: "var(--ink-3)" }}>Not used by this agent</dd>
              )}
            </div>

            <div className="space-y-1">
              <dt className="flex items-center justify-between font-medium" style={{ color: "var(--ink-2)" }}>
                <span>Skills</span>
                {selectedCard && <StatusIndicator status={selectedCard.skills_status} />}
              </dt>
              {selectedCard?.skills_detail && (
                <dd
                  className="text-[11.5px]"
                  style={{
                    color:
                      selectedCard.skills_status === "error"
                        ? "var(--err)"
                        : selectedCard.skills_status === "warn"
                        ? "var(--warn)"
                        : "var(--ink-2)",
                  }}
                >
                  {selectedCard.skills_detail}
                </dd>
              )}
              {selectedAdapter.skills_mapping.targets.length > 0 ? (
                selectedAdapter.skills_mapping.targets.map(renderCopyablePath)
              ) : (
                <dd style={{ color: "var(--ink-3)" }}>Not used by this agent</dd>
              )}
            </div>

            {selectedAdapter.memory_mapping.mode && selectedAdapter.memory_mapping.mode !== "none" && (
              <div className="space-y-1">
                <dt className="flex items-center justify-between font-medium" style={{ color: "var(--ink-2)" }}>
                  <span>Direct memory link</span>
                  {selectedCard && <StatusIndicator status={selectedCard.memory_status} />}
                </dt>
                {selectedCard?.memory_detail && (
                  <dd
                    className="text-[11.5px]"
                    style={{
                      color:
                        selectedCard.memory_status === "error"
                          ? "var(--err)"
                          : selectedCard.memory_status === "warn"
                          ? "var(--warn)"
                          : "var(--ink-2)",
                    }}
                  >
                    {selectedCard.memory_detail}
                  </dd>
                )}
                {selectedAdapter.memory_mapping.memory_target &&
                  renderCopyablePath(selectedAdapter.memory_mapping.memory_target)}
                {selectedAdapter.memory_mapping.user_target &&
                  renderCopyablePath(selectedAdapter.memory_mapping.user_target)}
              </div>
            )}

            <div className="space-y-1">
              <dt className="flex items-center justify-between font-medium" style={{ color: "var(--ink-2)" }}>
                <span>Live memory connection</span>
                {selectedCard && <StatusIndicator status={selectedCard.mcp_status} />}
              </dt>
              {selectedCard?.mcp_detail && (
                <dd
                  className="text-[11.5px]"
                  style={{
                    color:
                      selectedCard.mcp_status === "error"
                        ? "var(--err)"
                        : selectedCard.mcp_status === "warn"
                        ? "var(--warn)"
                        : "var(--ink-2)",
                  }}
                >
                  {selectedCard.mcp_detail}
                </dd>
              )}
              {selectedAdapter.mcp_mapping.targets.map((m) => renderCopyablePath(m.config_path))}
            </div>
          </dl>

          {/* Advanced search server & live telemetry */}
          <div className="pt-4 border-t" style={{ borderColor: "var(--hairline)" }}>
            <button
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center gap-1.5 text-xs font-medium cursor-pointer"
              style={{ color: "var(--ink-2)" }}
            >
              {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <span>Search server &amp; live telemetry</span>
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3">
                <div className="space-y-1.5">
                  {[
                    { id: "memorydeck-fts5", label: "MemoryDeck Rust Hybrid (Recommended)" },
                    { id: "basic-memory", label: "basic-memory via uvx" },
                  ].map((opt) => {
                    const active = snapshot.manifest.mcp_server.engine === opt.id;
                    return (
                      <button
                        key={opt.id}
                        onClick={() => handleEngineSwitch(opt.id)}
                        className="w-full px-3 py-2 rounded-lg text-left text-xs cursor-pointer transition-colors"
                        style={{
                          backgroundColor: active ? "var(--accent-soft)" : "var(--surface-subtle)",
                          color: active ? "var(--accent)" : "var(--ink-2)",
                          fontWeight: active ? 600 : 450,
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div
                  className="p-3 rounded-lg space-y-2"
                  style={{ backgroundColor: "var(--surface-subtle)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium flex items-center gap-1.5" style={{ color: "var(--ink)" }}>
                      <Activity className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
                      <span>Local server probe</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleTestMcp}
                      disabled={testingMcp}
                      className="h-6 px-2 rounded-md btn-subtle text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {testingMcp ? "Testing…" : "Test server"}
                    </button>
                  </div>
                  {mcpProbe && (
                    <div className="space-y-1 text-[11px]">
                      <div style={{ color: mcpProbe.reachable ? "var(--ok)" : "var(--err)" }}>
                        {mcpProbe.message} ({mcpProbe.latency_ms} ms)
                      </div>
                      {mcpProbe.tools.length > 0 && (
                        <div className="font-mono text-[10.5px]" style={{ color: "var(--ink-3)" }}>
                          {mcpProbe.tools.join(", ")}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {snapshot.mcp_telemetry && snapshot.mcp_telemetry.total_calls > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--ink-3)" }}>
                      <span>Recent agent calls ({snapshot.mcp_telemetry.total_calls})</span>
                      <span className="tabular">{snapshot.mcp_telemetry.avg_latency_ms} ms avg</span>
                    </div>
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {snapshot.mcp_telemetry.recent.slice(0, 8).map((ev, idx) => (
                        <div
                          key={`${ev.ts}-${idx}`}
                          className="px-2 py-1.5 rounded-md flex items-center justify-between gap-2 text-[10.5px]"
                          style={{ backgroundColor: "var(--surface-subtle)" }}
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-medium" style={{ color: "var(--ink)" }}>
                              {ev.tool.replace(/^memorydeck_/, "")}
                            </span>
                            {ev.target && (
                              <span className="ml-1.5 truncate" style={{ color: "var(--ink-2)" }}>
                                {ev.target}
                              </span>
                            )}
                          </div>
                          <span className="tabular shrink-0 font-mono" style={{ color: "var(--ink-3)" }}>
                            {ev.hits > 0 ? `${ev.hits}h ` : ""}
                            {ev.latency_ms}ms
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {!builtInIds.has(selectedAdapter.id) && (
            <div className="pt-4 border-t flex items-center gap-3" style={{ borderColor: "var(--hairline)" }}>
              <button
                onClick={() => handleDelete(selectedAdapter.id)}
                className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer hover:underline"
                style={{ color: "var(--err)" }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {confirmDeleteId === selectedAdapter.id
                    ? "Click again to confirm removal"
                    : "Remove custom agent"}
                </span>
              </button>
              {confirmDeleteId === selectedAdapter.id && (
                <button
                  onClick={() => setConfirmDeleteId(null)}
                  className="text-xs btn-ghost px-2 py-0.5 rounded cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          )}
        </aside>
      ) : null}

      {/* Inbound Chat Memory Importer Modal */}
      {showImportModal && selectedChatApp && (
        <div
          data-modal="true"
          onClick={() => {
            if (!importingMem) setShowImportModal(false);
          }}
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border overflow-hidden"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div
              className="px-5 py-3.5 border-b flex items-center justify-between"
              style={{ borderColor: "var(--hairline)" }}
            >
              <div>
                <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                  Import memories from {selectedChatApp.display_name}
                </h3>
                <p className="text-[11px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                  Paste your saved memories below (one per line). Duplicates are skipped automatically.
                </p>
              </div>
              <button
                type="button"
                disabled={importingMem}
                onClick={() => setShowImportModal(false)}
                className="p-1 rounded btn-ghost cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleImportMemories} className="p-5 space-y-3 text-xs">
              <textarea
                autoFocus
                required
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                rows={8}
                placeholder={`Paste memories from ${selectedChatApp.display_name} here…\n- Prefers concise answers\n- Works on macOS Apple Silicon\n- Timezone is HKT (UTC+8)`}
                className="w-full p-3 rounded-lg border font-mono text-xs"
                style={{
                  backgroundColor: "var(--surface-subtle)",
                  borderColor: "var(--hairline)",
                  color: "var(--ink)",
                }}
              />
              <div className="pt-2 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
                <button
                  type="button"
                  disabled={importingMem}
                  onClick={() => setShowImportModal(false)}
                  className="h-8 px-3 rounded-md btn-subtle cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={importingMem || !importText.trim()}
                  className="h-8 px-4 rounded-md btn-primary font-medium cursor-pointer disabled:opacity-50"
                >
                  {importingMem ? "Importing…" : "Save to shared memory"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Clean Slide-Over Backups Sheet */}
      {showBackups && (
        <div
          data-modal="true"
          onClick={() => {
            setShowBackups(false);
            setConfirmRestoreId(null);
          }}
          className="fixed inset-0 z-40 bg-black/25 flex justify-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-drawer-in w-full max-w-md h-full border-l flex flex-col"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div
              className="px-6 pt-8 pb-3.5 border-b flex items-center justify-between"
              style={{ borderColor: "var(--hairline)" }}
            >
              <div>
                <div className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                  Backups
                </div>
                <div className="text-[11px] font-mono" style={{ color: "var(--ink-3)" }}>
                  ~/.memorydeck/backups
                </div>
              </div>
              <button
                onClick={() => {
                  setShowBackups(false);
                  setConfirmRestoreId(null);
                }}
                className="p-1.5 rounded btn-ghost cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y px-6" style={{ borderColor: "var(--hairline)" }}>
              {snapshot.backups.length === 0 ? (
                <div className="py-8 text-xs" style={{ color: "var(--ink-3)" }}>
                  Backups appear automatically before any config or note is modified or deleted.
                </div>
              ) : (
                snapshot.backups.map((bk) => {
                  const awaitingConfirm = confirmRestoreId === bk.id;
                  return (
                    <div key={bk.id} className="py-3.5 space-y-1.5 text-xs">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-medium truncate" style={{ color: "var(--ink)" }}>
                            {formatBackupTime(bk.created_at)}{" "}
                            <span className="font-normal" style={{ color: "var(--ink-3)" }}>
                              · {bk.label}
                            </span>
                          </div>
                          <div className="text-[11px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                            {bk.file_count} file(s) backed up
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {awaitingConfirm && (
                            <button
                              onClick={() => setConfirmRestoreId(null)}
                              className="h-7 px-2 rounded-md btn-ghost text-xs cursor-pointer"
                            >
                              Cancel
                            </button>
                          )}
                          <button
                            onClick={() => handleRestore(bk.id)}
                            disabled={restoringId === bk.id}
                            className={`h-7 px-2.5 rounded-md font-medium shrink-0 cursor-pointer ${
                              awaitingConfirm ? "text-white" : "btn-subtle"
                            }`}
                            style={awaitingConfirm ? { backgroundColor: "var(--warn-solid)" } : undefined}
                          >
                            {restoringId === bk.id
                              ? "Restoring…"
                              : awaitingConfirm
                              ? "Confirm restore"
                              : "Restore"}
                          </button>
                        </div>
                      </div>
                      {bk.files.length > 0 && (
                        <div className="text-[10.5px] font-mono truncate select-text" style={{ color: "var(--ink-3)" }}>
                          {bk.files.slice(0, 3).map((f) => f.replace(/^\/Users\/[^/]+/, "~")).join(", ")}
                          {bk.files.length > 3 ? ` +${bk.files.length - 3} more` : ""}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {showAdd && <AddAgentModal onClose={() => setShowAdd(false)} onSave={handleAddAgent} />}
    </div>
  );
}
