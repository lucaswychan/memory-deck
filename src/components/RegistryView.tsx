import React, { useState } from "react";
import { ArchiveRestore, Plus, RefreshCw, Trash2 } from "lucide-react";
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
  const [selectedId, setSelectedId] = useState<string>(snapshot.manifest.agents[0]?.id ?? "");
  const [showAdd, setShowAdd] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const builtInIds = new Set([
    "codex",
    "antigravity",
    "hermes",
    "claude-code",
    "claude-desktop",
    "pi",
    "cursor",
    "opencode",
    "windsurf",
  ]);

  const selectedAdapter =
    snapshot.manifest.agents.find((a) => a.id === selectedId) ?? snapshot.manifest.agents[0];
  const selectedCard = snapshot.agents.find((a) => a.id === selectedAdapter?.id);

  const handleToggle = async (agentId: string, enabled: boolean) => {
    try {
      await api.toggleAgent(agentId, enabled);
      await onRefresh();
      onNotify(`${enabled ? "Enabled" : "Disabled"} ${agentId}`);
    } catch (e) {
      onNotify(`Could not update ${agentId}: ${String(e)}`);
    }
  };

  const handleDelete = async (agentId: string) => {
    try {
      await api.deleteAgent(agentId);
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
    onNotify(`Added ${adapter.display_name} to agents.manifest.yaml`);
  };

  const handleEngineSwitch = async (engine: string) => {
    try {
      await api.setMcpEngine(engine);
      await onRefresh();
      onNotify(`Switched search server to ${engine}. Run Sync all to update agent configs.`);
    } catch (e) {
      onNotify(`Could not switch search server: ${String(e)}`);
    }
  };

  const handleRestore = async (backupId: string) => {
    setRestoringId(backupId);
    try {
      const files = await api.restoreBackup(backupId);
      await onRefresh();
      onNotify(`Restored ${files.length} file(s) from ${backupId}`);
    } catch (e) {
      onNotify(`Restore failed: ${String(e)}`);
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold" style={{ color: "var(--ink)" }}>
            Agents
          </h1>
          <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
            Configure how rules, skills, memory, and MCP servers wire into each coding agent via{" "}
            <span className="font-mono text-xs">registry/agents.manifest.yaml</span>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAdd(true)}
            className="h-8 px-3 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline)",
              color: "var(--ink)",
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add agent</span>
          </button>
          <button
            onClick={() => onSyncAll()}
            disabled={syncing}
            className="h-8 px-3.5 rounded-md text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span>Sync enabled</span>
          </button>
        </div>
      </div>

      {/* Search Server Selector Row */}
      <div
        className="px-4 py-3 rounded-lg border flex flex-wrap items-center justify-between gap-4"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div>
          <div className="text-xs font-semibold" style={{ color: "var(--ink)" }}>
            Local MCP search server
          </div>
          <div className="text-xs mt-0.5" style={{ color: "var(--ink-2)" }}>
            SQLite index stays local in{" "}
            <span className="font-mono text-[11px]">{snapshot.manifest.mcp_server.index_dir}</span>{" "}
            and is never synced across machines.
          </div>
        </div>

        <div
          className="inline-flex rounded-md p-0.5 border text-xs"
          style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)" }}
        >
          {[
            { id: "memorydeck-fts5", label: "MemoryDeck Rust Hybrid (4 tools)" },
            { id: "basic-memory", label: "basic-memory via uvx (16 tools)" },
          ].map((opt) => {
            const active = snapshot.manifest.mcp_server.engine === opt.id;
            return (
              <button
                key={opt.id}
                onClick={() => handleEngineSwitch(opt.id)}
                className="px-3 py-1.5 rounded font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? "var(--surface)" : "transparent",
                  color: active ? "var(--ink)" : "var(--ink-2)",
                  boxShadow: active ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* macOS Preferences-Style Master-Detail Adapter Panel */}
      <div
        className="rounded-lg border overflow-hidden grid grid-cols-1 lg:grid-cols-12"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        {/* Left List */}
        <div
          className="lg:col-span-4 border-b lg:border-b-0 lg:border-r divide-y max-h-[460px] overflow-y-auto"
          style={{ borderColor: "var(--hairline)" }}
        >
          {snapshot.manifest.agents.map((adapter) => {
            const card = snapshot.agents.find((c) => c.id === adapter.id);
            const isSel = selectedAdapter?.id === adapter.id;
            return (
              <div
                key={adapter.id}
                onClick={() => setSelectedId(adapter.id)}
                className="px-3.5 py-2.5 flex items-center justify-between gap-2 cursor-pointer transition-colors"
                style={{
                  backgroundColor: isSel ? "var(--accent-soft)" : "transparent",
                  borderColor: "var(--hairline)",
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <StatusDot status={card?.overall_status ?? "disabled"} />
                  <AgentIcon icon={adapter.icon} className="w-4 h-4 shrink-0" />
                  <div className="min-w-0">
                    <div
                      className="text-xs font-medium truncate"
                      style={{ color: isSel ? "var(--accent)" : "var(--ink)" }}
                    >
                      {adapter.display_name}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: "var(--ink-3)" }}>
                      {card?.detected ? "Detected" : "Not installed"}
                    </div>
                  </div>
                </div>

                <input
                  type="checkbox"
                  checked={adapter.enabled}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => handleToggle(adapter.id, e.target.checked)}
                  aria-label={`Enable ${adapter.display_name}`}
                  className="w-4 h-4 cursor-pointer"
                  style={{ accentColor: "var(--accent)" }}
                />
              </div>
            );
          })}
        </div>

        {/* Right Adapter Sheet */}
        <div className="lg:col-span-8 p-5 space-y-5 text-xs">
          {selectedAdapter ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b" style={{ borderColor: "var(--hairline)" }}>
                <div className="flex items-center gap-3">
                  <AgentIcon icon={selectedAdapter.icon} className="w-5 h-5" />
                  <div>
                    <h2 className="text-base font-semibold" style={{ color: "var(--ink)" }}>
                      {selectedAdapter.display_name}
                    </h2>
                    <div className="text-[11px] font-mono" style={{ color: "var(--ink-3)" }}>
                      id: {selectedAdapter.id}
                      {selectedAdapter.detect_cli ? `  cli: ${selectedAdapter.detect_cli}` : ""}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {selectedAdapter.enabled && (
                    <button
                      onClick={() => onSyncAll(selectedAdapter.id)}
                      disabled={syncing}
                      className="h-7 px-3 rounded-md border text-xs font-medium cursor-pointer"
                      style={{
                        backgroundColor: "var(--surface-subtle)",
                        borderColor: "var(--hairline)",
                        color: "var(--ink)",
                      }}
                    >
                      Sync now
                    </button>
                  )}
                  {!builtInIds.has(selectedAdapter.id) && (
                    <button
                      onClick={() => handleDelete(selectedAdapter.id)}
                      className="h-7 px-2.5 rounded-md border text-xs inline-flex items-center gap-1 cursor-pointer"
                      style={{
                        borderColor: "var(--hairline)",
                        color: "var(--err)",
                      }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold" style={{ color: "var(--ink)" }}>Rules mapping</span>
                    {selectedCard && <StatusIndicator status={selectedCard.rules_status} label={selectedAdapter.rules_mapping.mode} />}
                  </div>
                  {selectedAdapter.rules_mapping.targets.length > 0 ? (
                    <ul className="space-y-1 font-mono text-[11px]" style={{ color: "var(--ink-2)" }}>
                      {selectedAdapter.rules_mapping.targets.map((t) => (
                        <li key={t} className="truncate">{t}</li>
                      ))}
                    </ul>
                  ) : (
                    <div style={{ color: "var(--ink-3)" }}>Not mapped for this agent</div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold" style={{ color: "var(--ink)" }}>Skills mapping</span>
                    {selectedCard && <StatusIndicator status={selectedCard.skills_status} label={selectedAdapter.skills_mapping.mode} />}
                  </div>
                  {selectedAdapter.skills_mapping.targets.length > 0 ? (
                    <ul className="space-y-1 font-mono text-[11px]" style={{ color: "var(--ink-2)" }}>
                      {selectedAdapter.skills_mapping.targets.map((t) => (
                        <li key={t} className="truncate">
                          {t}
                          {selectedAdapter.skills_mapping.yaml_path
                            ? ` (${selectedAdapter.skills_mapping.yaml_path})`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div style={{ color: "var(--ink-3)" }}>Not mapped for this agent</div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold" style={{ color: "var(--ink)" }}>Memory hook</span>
                    {selectedCard && <StatusIndicator status={selectedCard.memory_status} label={selectedAdapter.memory_mapping.mode || "none"} />}
                  </div>
                  <div className="font-mono text-[11px] space-y-1" style={{ color: "var(--ink-2)" }}>
                    {selectedAdapter.memory_mapping.memory_target && (
                      <div className="truncate">{selectedAdapter.memory_mapping.memory_target}</div>
                    )}
                    {selectedAdapter.memory_mapping.user_target && (
                      <div className="truncate">{selectedAdapter.memory_mapping.user_target}</div>
                    )}
                    {!selectedAdapter.memory_mapping.memory_target &&
                      !selectedAdapter.memory_mapping.user_target && (
                        <div className="font-sans" style={{ color: "var(--ink-3)" }}>
                          Reads shared vault via local MCP
                        </div>
                      )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold" style={{ color: "var(--ink)" }}>MCP config files</span>
                    {selectedCard && <StatusIndicator status={selectedCard.mcp_status} />}
                  </div>
                  <ul className="space-y-1 font-mono text-[11px]" style={{ color: "var(--ink-2)" }}>
                    {selectedAdapter.mcp_mapping.targets.map((m) => (
                      <li key={m.config_path} className="truncate">
                        [{m.format}] {m.config_path} ({m.root_key})
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>

      {/* Sync Log */}
      {lastSyncReport && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Latest sync log
            </h2>
            <span className="text-xs tabular" style={{ color: "var(--ink-3)" }}>
              {lastSyncReport.synced_agents} agents synced, {lastSyncReport.backed_up_files} backups taken, {lastSyncReport.errors} errors
            </span>
          </div>
          <div
            className="rounded-lg border p-3 max-h-48 overflow-y-auto font-mono text-[11px] space-y-1"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            {lastSyncReport.logs.map((l, idx) => (
              <div
                key={idx}
                style={{
                  color:
                    l.status === "error"
                      ? "var(--err)"
                      : l.status === "warn"
                      ? "var(--warn)"
                      : l.status === "skipped"
                      ? "var(--ink-3)"
                      : "var(--ink)",
                }}
              >
                [{l.status}] {l.agent_id}/{l.category}: {l.message}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Backups */}
      <section className="space-y-2.5">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold flex items-center gap-2" style={{ color: "var(--ink)" }}>
            <ArchiveRestore className="w-4 h-4" style={{ color: "var(--ink-2)" }} />
            <span>Configuration backups</span>
          </h2>
          <span className="text-xs font-mono" style={{ color: "var(--ink-3)" }}>
            ~/.memorydeck/backups ({snapshot.backups.length})
          </span>
        </div>

        <div
          className="rounded-lg border divide-y overflow-hidden"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          {snapshot.backups.length === 0 ? (
            <div className="p-4 text-xs" style={{ color: "var(--ink-3)" }}>
              No backups created yet. MemoryDeck automatically saves a snapshot before changing any config file or symlink.
            </div>
          ) : (
            snapshot.backups.slice(0, 10).map((bk) => (
              <div
                key={bk.id}
                className="px-4 py-2.5 flex items-center justify-between gap-4 text-xs"
                style={{ borderColor: "var(--hairline)" }}
              >
                <div className="min-w-0">
                  <div className="font-mono font-medium" style={{ color: "var(--ink)" }}>
                    {bk.id}{" "}
                    <span className="font-sans font-normal" style={{ color: "var(--ink-3)" }}>
                      ({bk.file_count} {bk.file_count === 1 ? "file" : "files"})
                    </span>
                  </div>
                  <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: "var(--ink-3)" }}>
                    {bk.files.join(", ")}
                  </div>
                </div>
                <button
                  onClick={() => handleRestore(bk.id)}
                  disabled={restoringId === bk.id}
                  className="h-7 px-2.5 rounded-md border text-xs font-medium shrink-0 cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                >
                  {restoringId === bk.id ? "Restoring…" : "Restore"}
                </button>
              </div>
            ))
          )}
        </div>
      </section>

      {showAdd && <AddAgentModal onClose={() => setShowAdd(false)} onSave={handleAddAgent} />}
    </div>
  );
}
