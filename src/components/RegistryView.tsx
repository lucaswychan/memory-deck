import React, { useState } from "react";
import { ArchiveRestore, ChevronDown, ChevronRight, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { AgentAdapter, DashboardSnapshot, SyncReport } from "../types";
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
  const [restoringId, setRestoringId] = useState<string | null>(null);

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

  const selectedAdapter = snapshot.manifest.agents.find((a) => a.id === selectedId) ?? null;
  const selectedCard = snapshot.agents.find((a) => a.id === selectedId) ?? null;

  const handleToggle = async (agentId: string, enabled: boolean) => {
    try {
      await api.toggleAgent(agentId, enabled);
      if (enabled) {
        await api.syncAll(agentId);
      }
      await onRefresh();
      onNotify(enabled ? `Connected ${agentId}` : `Disconnected ${agentId}`);
    } catch (e) {
      onNotify(`Could not update ${agentId}: ${String(e)}`);
    }
  };

  const handleDelete = async (agentId: string) => {
    try {
      await api.deleteAgent(agentId);
      setSelectedId(null);
      await onRefresh();
      onNotify(`Removed ${agentId}`);
    } catch (e) {
      onNotify(`Could not remove ${agentId}: ${String(e)}`);
    }
  };

  const handleAddAgent = async (adapter: AgentAdapter) => {
    await api.upsertAgent(adapter);
    await onRefresh();
    setSelectedId(adapter.id);
    onNotify(`Added ${adapter.display_name}`);
  };

  const handleEngineSwitch = async (engine: string) => {
    try {
      await api.setMcpEngine(engine);
      await onRefresh();
      onNotify(`Switched MCP engine to ${engine}. Click Sync to apply.`);
    } catch (e) {
      onNotify(`Engine switch failed: ${String(e)}`);
    }
  };

  const handleRestore = async (backupId: string) => {
    setRestoringId(backupId);
    try {
      const files = await api.restoreBackup(backupId);
      await onRefresh();
      onNotify(`Restored ${files.length} file(s)`);
    } catch (e) {
      onNotify(`Restore failed: ${String(e)}`);
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="h-full flex overflow-hidden">
      {/* Main Borderless Agent List */}
      <div className="flex-1 overflow-y-auto px-12 pt-8 pb-16">
        <div className="max-w-[640px] space-y-7">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-[22px] font-semibold" style={{ color: "var(--ink)" }}>
              Agents
            </h1>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowBackups(true)}
                className="h-8 px-2.5 rounded-lg text-xs font-medium btn-ghost inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArchiveRestore className="w-3.5 h-3.5" />
                <span className="tabular">Backups ({snapshot.backups.length})</span>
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
                className="h-8 px-3.5 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
                <span>Sync</span>
              </button>
            </div>
          </header>

          {/* Clean Borderless Agent Rows */}
          <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
            {snapshot.manifest.agents.map((adapter) => {
              const card = snapshot.agents.find((c) => c.id === adapter.id);
              const isSel = selectedId === adapter.id;
              const summary = !adapter.enabled
                ? card?.detected
                  ? "Installed on this Mac"
                  : "Not installed"
                : card?.overall_status === "green"
                ? `Synced · ${card.linked_skills_count} skills`
                : "Needs repair";

              return (
                <div
                  key={adapter.id}
                  onClick={() => setSelectedId(adapter.id)}
                  data-selected={isSel}
                  className="row-interactive px-3 -mx-3 h-12 rounded-lg flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <StatusDot status={card?.overall_status ?? "disabled"} />
                    <AgentIcon icon={adapter.icon} className="w-4 h-4 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium truncate" style={{ color: "var(--ink)" }}>
                        {adapter.display_name}
                      </div>
                      <div className="text-[11.5px] truncate" style={{ color: "var(--ink-3)" }}>
                        {summary}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={adapter.enabled}
                    data-checked={adapter.enabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggle(adapter.id, !adapter.enabled);
                    }}
                    className="switch-track shrink-0"
                  >
                    <span className="switch-thumb" />
                  </button>
                </div>
              );
            })}
          </div>

          {lastSyncReport && (
            <details className="pt-2 text-xs">
              <summary className="cursor-pointer font-medium" style={{ color: "var(--ink-2)" }}>
                Last sync log ({lastSyncReport.synced_agents} agents, {lastSyncReport.errors} errors)
              </summary>
              <div
                className="mt-2 p-3 rounded-lg font-mono text-[11px] max-h-44 overflow-y-auto space-y-1"
                style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
              >
                {lastSyncReport.logs.map((l, idx) => (
                  <div key={idx} style={{ color: l.status === "error" ? "var(--err)" : undefined }}>
                    [{l.status}] {l.agent_id}: {l.message}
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
          className="w-[330px] shrink-0 border-l overflow-y-auto px-6 py-8 space-y-6 text-xs"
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
              {selectedAdapter.rules_mapping.targets.length > 0 ? (
                selectedAdapter.rules_mapping.targets.map((t) => (
                  <dd key={t} className="font-mono text-[11px] break-all" style={{ color: "var(--ink-3)" }}>
                    {t}
                  </dd>
                ))
              ) : (
                <dd style={{ color: "var(--ink-3)" }}>Not used by this agent</dd>
              )}
            </div>

            <div className="space-y-1">
              <dt className="flex items-center justify-between font-medium" style={{ color: "var(--ink-2)" }}>
                <span>Skills</span>
                {selectedCard && <StatusIndicator status={selectedCard.skills_status} />}
              </dt>
              {selectedAdapter.skills_mapping.targets.length > 0 ? (
                selectedAdapter.skills_mapping.targets.map((t) => (
                  <dd key={t} className="font-mono text-[11px] break-all" style={{ color: "var(--ink-3)" }}>
                    {t}
                  </dd>
                ))
              ) : (
                <dd style={{ color: "var(--ink-3)" }}>Not used by this agent</dd>
              )}
            </div>

            <div className="space-y-1">
              <dt className="flex items-center justify-between font-medium" style={{ color: "var(--ink-2)" }}>
                <span>MCP configuration</span>
                {selectedCard && <StatusIndicator status={selectedCard.mcp_status} />}
              </dt>
              {selectedAdapter.mcp_mapping.targets.map((m) => (
                <dd key={m.config_path} className="font-mono text-[11px] break-all" style={{ color: "var(--ink-3)" }}>
                  {m.config_path}
                </dd>
              ))}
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
              <div className="mt-3 space-y-2">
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
            )}
          </div>

          {!builtInIds.has(selectedAdapter.id) && (
            <div className="pt-4 border-t" style={{ borderColor: "var(--hairline)" }}>
              <button
                onClick={() => handleDelete(selectedAdapter.id)}
                className="inline-flex items-center gap-1.5 text-xs cursor-pointer hover:underline"
                style={{ color: "var(--err)" }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove custom agent</span>
              </button>
            </div>
          )}
        </aside>
      )}

      {/* Clean Slide-Over Backups Sheet */}
      {showBackups && (
        <div
          onClick={() => setShowBackups(false)}
          className="fixed inset-0 z-40 bg-black/25 flex justify-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md h-full border-l flex flex-col"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div className="px-6 py-4 border-b flex items-center justify-between" style={{ borderColor: "var(--hairline)" }}>
              <div>
                <div className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                  Configuration backups
                </div>
                <div className="text-[11px] font-mono" style={{ color: "var(--ink-3)" }}>
                  ~/.memorydeck/backups
                </div>
              </div>
              <button onClick={() => setShowBackups(false)} className="p-1 rounded btn-ghost cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y px-6" style={{ borderColor: "var(--hairline)" }}>
              {snapshot.backups.length === 0 ? (
                <div className="py-8 text-xs" style={{ color: "var(--ink-3)" }}>
                  Backups appear automatically before any config file is changed.
                </div>
              ) : (
                snapshot.backups.map((bk) => (
                  <div key={bk.id} className="py-3.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono font-medium truncate" style={{ color: "var(--ink)" }}>
                        {bk.id}
                      </div>
                      <div className="text-[11px] truncate mt-0.5" style={{ color: "var(--ink-3)" }}>
                        {bk.file_count} file(s)
                      </div>
                    </div>
                    <button
                      onClick={() => handleRestore(bk.id)}
                      disabled={restoringId === bk.id}
                      className="h-7 px-2.5 rounded-md btn-subtle font-medium shrink-0 cursor-pointer"
                    >
                      {restoringId === bk.id ? "Restoring…" : "Restore"}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {showAdd && <AddAgentModal onClose={() => setShowAdd(false)} onSave={handleAddAgent} />}
    </div>
  );
}
