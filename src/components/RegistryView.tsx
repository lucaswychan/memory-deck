import React, { useEffect, useState } from "react";
import { Activity, ArchiveRestore, ChevronDown, ChevronRight, Copy, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { AgentAdapter, DashboardSnapshot, McpHealthReport, SyncReport } from "../types";
import { AgentIcon, StatusDot, StatusIndicator } from "./AgentIcon";
import { AddAgentModal } from "./AddAgentModal";

interface RegistryViewProps {
  snapshot: DashboardSnapshot;
  lastSyncReport: SyncReport | null;
  syncing: boolean;
  onSyncAll: (agentId?: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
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
  onRefresh,
  onNotify,
}: RegistryViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    snapshot.manifest.agents.find((a) => a.enabled)?.id ?? snapshot.manifest.agents[0]?.id ?? null
  );
  const [showAdd, setShowAdd] = useState(false);
  const [showBackups, setShowBackups] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [testingMcp, setTestingMcp] = useState(false);
  const [mcpProbe, setMcpProbe] = useState<McpHealthReport | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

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

  useEffect(() => {
    if (!showBackups) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Yield if an upper modal (CommandPalette / Shortcuts) is open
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
    setConfirmDeleteId(null);
  }, [selectedId]);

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
          ? `MCP server online (${rep.tool_count} tools, ${rep.latency_ms} ms)`
          : rep.message
      );
    } catch (e) {
      onNotify(`MCP health check failed: ${String(e)}`);
    } finally {
      setTestingMcp(false);
    }
  };

  const handleAddAgent = async (adapter: AgentAdapter) => {
    await api.upsertAgent(adapter);
    await api.syncAll(adapter.id);
    await onRefresh();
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

  const cardById = new Map(snapshot.agents.map((a) => [a.id, a]));
  const sortedAdapters = [...snapshot.manifest.agents].sort((a, b) => {
    const ca = cardById.get(a.id);
    const cb = cardById.get(b.id);
    const score = (x: AgentAdapter, c?: { detected: boolean }) =>
      x.enabled ? 0 : c?.detected ? 1 : 2;
    return score(a, ca) - score(b, cb) || a.display_name.localeCompare(b.display_name);
  });

  const selectedAdapter =
    snapshot.manifest.agents.find((a) => a.id === selectedId) ?? sortedAdapters[0] ?? null;
  const selectedCard = selectedAdapter ? cardById.get(selectedAdapter.id) : undefined;
  const driftedAgents = snapshot.agents.filter((a) => a.enabled && a.overall_status !== "green");

  const copyPath = async (p: string) => {
    try {
      await navigator.clipboard.writeText(p);
      onNotify(`Copied path: ${p}`);
    } catch {
      onNotify("Could not copy path");
    }
  };

  const renderCopyablePath = (p: string) => (
    <dd key={p}>
      <button
        type="button"
        onClick={() => copyPath(p)}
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
      {/* Main Agent Roster */}
      <div className="flex-1 overflow-y-auto px-12 pt-8 pb-16">
        <div className="max-w-[660px] space-y-6">
          <header className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-[22px] font-semibold" style={{ color: "var(--ink)" }}>
                Agents
              </h1>
              <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
                Toggle any coding agent to keep its rules, skills, and local search wired automatically.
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
                {driftedAgents.length} connected agent{driftedAgents.length === 1 ? "" : "s"} out of sync (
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

          {/* Single Canonical Borderless Agent List */}
          <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
            {sortedAdapters.map((adapter) => {
              const card = cardById.get(adapter.id);
              const isSelected = selectedAdapter?.id === adapter.id;
              return (
                <div
                  key={adapter.id}
                  onClick={() => setSelectedId(adapter.id)}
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

          {lastSyncReport && (
            <details className="pt-2 text-xs" style={{ color: "var(--ink-2)" }}>
              <summary className="cursor-pointer select-none" style={{ color: "var(--ink-3)" }}>
                Last sync log ({lastSyncReport.synced_agents} agents, {lastSyncReport.backed_up_files} backups)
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

      {/* Clean Right Inspector Sheet */}
      {selectedAdapter && (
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
                  <span>Direct memory hook</span>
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
                <span>MCP configuration</span>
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

          {/* Advanced MCP engine toggle tucked quietly away */}
          <div className="pt-4 border-t" style={{ borderColor: "var(--hairline)" }}>
            <button
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center gap-1.5 text-xs font-medium cursor-pointer"
              style={{ color: "var(--ink-2)" }}
            >
              {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <span>Search server engine</span>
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

                {/* Live stdio MCP Health Probe */}
                <div
                  className="p-3 rounded-lg space-y-2"
                  style={{ backgroundColor: "var(--surface-subtle)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium flex items-center gap-1.5" style={{ color: "var(--ink)" }}>
                      <Activity className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
                      <span>MCP Server Probe</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleTestMcp}
                      disabled={testingMcp}
                      className="h-6 px-2 rounded-md btn-subtle text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {testingMcp ? "Testing…" : "Test MCP"}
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

                {/* Live Agent MCP Recall Telemetry */}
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
      )}

      {/* Clean Slide-Over Backups Sheet (Escape & titlebar safe, 2-step restore confirmation) */}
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
                  Configuration backups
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
                  Backups appear automatically before any config file is changed.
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
                            style={awaitingConfirm ? { backgroundColor: "var(--warn)" } : undefined}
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
