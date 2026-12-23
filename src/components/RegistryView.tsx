import React, { useState } from "react";
import {
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Database,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import type { AgentAdapter, DashboardSnapshot, SyncReport } from "../types";
import { AgentIcon, StatusDot, StatusPill } from "./AgentIcon";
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
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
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

  const handleToggle = async (agentId: string, enabled: boolean) => {
    try {
      await api.toggleAgent(agentId, enabled);
      await onRefresh();
      onNotify(`${enabled ? "Enabled" : "Disabled"} ${agentId} in agents.manifest.yaml`);
    } catch (e) {
      onNotify(`Toggle failed: ${String(e)}`);
    }
  };

  const handleDelete = async (agentId: string) => {
    try {
      await api.deleteAgent(agentId);
      await onRefresh();
      onNotify(`Removed custom adapter '${agentId}'`);
    } catch (e) {
      onNotify(`Delete failed: ${String(e)}`);
    }
  };

  const handleAddAgent = async (adapter: AgentAdapter) => {
    await api.upsertAgent(adapter);
    await onRefresh();
    onNotify(`Registered custom agent '${adapter.display_name}' in agents.manifest.yaml`);
  };

  const handleEngineSwitch = async (engine: string) => {
    try {
      await api.setMcpEngine(engine);
      await onRefresh();
      onNotify(`Switched MCP engine to ${engine} — click Sync / Repair All to update agent configs`);
    } catch (e) {
      onNotify(`Engine switch failed: ${String(e)}`);
    }
  };

  const handleRestore = async (backupId: string) => {
    setRestoringId(backupId);
    try {
      const files = await api.restoreBackup(backupId);
      await onRefresh();
      onNotify(`Restored ${files.length} file(s) from backup ${backupId}`);
    } catch (e) {
      onNotify(`Restore failed: ${String(e)}`);
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Dynamic Agent Registry Manager
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Declarative adapters in <span className="font-mono text-slate-300">registry/agents.manifest.yaml</span> · backup-first surgical JSON/TOML/YAML merges
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={() => setShowAdd(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#151c2e] hover:bg-[#1c253d] border border-indigo-500/40 text-xs font-medium text-indigo-200 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Custom Agent
          </button>
          <button
            onClick={() => onSyncAll()}
            disabled={syncing}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            Sync / Repair All
          </button>
        </div>
      </div>

      {/* MCP Engine Configuration Strip */}
      <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
            <Database className="w-4 h-4 text-sky-300" />
          </div>
          <div>
            <div className="text-xs font-semibold text-white">
              Local Hybrid Search MCP Engine ({snapshot.manifest.mcp_server.server_id})
            </div>
            <div className="text-[11px] font-mono text-slate-400">
              Index: {snapshot.manifest.mcp_server.index_dir} (machine-local, never synced)
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 bg-[#0b0f19] p-1 rounded-lg border border-slate-800">
          {[
            { id: "memorydeck-fts5", label: "Native Rust Hybrid (FTS5 + Ollama)" },
            { id: "basic-memory", label: "basic-memory (uvx)" },
          ].map((opt) => {
            const active = snapshot.manifest.mcp_server.engine === opt.id;
            return (
              <button
                key={opt.id}
                onClick={() => handleEngineSwitch(opt.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? "bg-indigo-600 text-white shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Adapter List */}
      <div className="space-y-2.5">
        {snapshot.manifest.agents.map((adapter) => {
          const card = snapshot.agents.find((c) => c.id === adapter.id);
          const isOpen = !!expanded[adapter.id];
          const isCustom = !builtInIds.has(adapter.id);

          return (
            <div
              key={adapter.id}
              className="rounded-xl bg-[#111623] border border-slate-800/80 overflow-hidden"
            >
              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <button
                  onClick={() =>
                    setExpanded((prev) => ({ ...prev, [adapter.id]: !prev[adapter.id] }))
                  }
                  className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                >
                  {isOpen ? (
                    <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                  <StatusDot status={card?.overall_status ?? "disabled"} />
                  <AgentIcon icon={adapter.icon} className="w-4 h-4 text-sky-300 shrink-0" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white truncate">
                        {adapter.display_name}
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                        {adapter.id}
                      </span>
                      {card?.detected && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                          Detected
                        </span>
                      )}
                    </div>
                  </div>
                </button>

                <div className="flex items-center gap-2.5 shrink-0">
                  {card && adapter.enabled && (
                    <div className="hidden xl:flex items-center gap-1.5">
                      <StatusPill status={card.rules_status} label="Rules" />
                      <StatusPill status={card.skills_status} label="Skills" />
                      <StatusPill status={card.mcp_status} label="MCP" />
                    </div>
                  )}

                  {adapter.enabled && (
                    <button
                      onClick={() => onSyncAll(adapter.id)}
                      disabled={syncing}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700 cursor-pointer"
                    >
                      Sync
                    </button>
                  )}

                  <button
                    onClick={() => handleToggle(adapter.id, !adapter.enabled)}
                    className={`w-10 h-5.5 rounded-full p-0.5 transition-colors cursor-pointer ${
                      adapter.enabled ? "bg-indigo-600" : "bg-slate-700"
                    }`}
                    title={adapter.enabled ? "Disable agent" : "Enable agent"}
                  >
                    <div
                      className={`w-4.5 h-4.5 rounded-full bg-white transition-transform ${
                        adapter.enabled ? "translate-x-4.5" : "translate-x-0"
                      }`}
                    />
                  </button>

                  {isCustom && (
                    <button
                      onClick={() => handleDelete(adapter.id)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      title="Delete custom adapter"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {isOpen && (
                <div className="px-5 py-3.5 border-t border-slate-800/80 bg-[#0c101a] grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-1">
                      Rules Mapping ({adapter.rules_mapping.mode})
                    </div>
                    {adapter.rules_mapping.targets.length > 0 ? (
                      <ul className="space-y-1 font-mono text-[11px] text-slate-300">
                        {adapter.rules_mapping.targets.map((t) => (
                          <li key={t}>
                            {adapter.rules_mapping.source} → {t}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-slate-500">None</span>
                    )}
                  </div>

                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-1">
                      Skills Mapping ({adapter.skills_mapping.mode})
                    </div>
                    {adapter.skills_mapping.targets.length > 0 ? (
                      <ul className="space-y-1 font-mono text-[11px] text-slate-300">
                        {adapter.skills_mapping.targets.map((t) => (
                          <li key={t}>
                            {t}
                            {adapter.skills_mapping.yaml_path
                              ? ` (${adapter.skills_mapping.yaml_path})`
                              : ""}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-slate-500">None</span>
                    )}
                  </div>

                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-1">
                      Memory Hook ({adapter.memory_mapping.mode})
                    </div>
                    <div className="font-mono text-[11px] text-slate-300 space-y-0.5">
                      {adapter.memory_mapping.memory_target && (
                        <div>MEMORY → {adapter.memory_mapping.memory_target}</div>
                      )}
                      {adapter.memory_mapping.user_target && (
                        <div>USER → {adapter.memory_mapping.user_target}</div>
                      )}
                      {!adapter.memory_mapping.memory_target &&
                        !adapter.memory_mapping.user_target && (
                          <span className="text-slate-500">Uses MCP search directly</span>
                        )}
                    </div>
                  </div>

                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-1">
                      MCP Config Targets
                    </div>
                    <ul className="space-y-1 font-mono text-[11px] text-slate-300">
                      {adapter.mcp_mapping.targets.map((m) => (
                        <li key={m.config_path} className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 uppercase text-[9px]">
                            {m.format}
                          </span>
                          <span className="truncate">
                            {m.config_path} [{m.root_key}]
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Latest Sync Output Logs */}
      {lastSyncReport && (
        <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Latest Sync Execution Log</h3>
            <span className="text-[11px] font-mono text-slate-400">
              {lastSyncReport.synced_agents} agents · {lastSyncReport.backed_up_files} backup(s) ·{" "}
              {lastSyncReport.errors} errors
            </span>
          </div>
          <div className="max-h-52 overflow-y-auto space-y-1 font-mono text-[11px]">
            {lastSyncReport.logs.map((l, idx) => (
              <div
                key={idx}
                className={`px-2.5 py-1 rounded bg-[#0c101a] ${
                  l.status === "error"
                    ? "text-rose-300"
                    : l.status === "warn"
                    ? "text-amber-300"
                    : l.status === "skipped"
                    ? "text-slate-500"
                    : "text-emerald-300/90"
                }`}
              >
                [{l.status.toUpperCase()}] {l.agent_id}:{l.category} — {l.message}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Backup Vault & 1-Click Restore */}
      <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ArchiveRestore className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-white">
              Timestamped Config Backups (~/.memorydeck/backups)
            </h3>
          </div>
          <span className="text-xs text-slate-400">{snapshot.backups.length} snapshot(s)</span>
        </div>

        {snapshot.backups.length === 0 ? (
          <p className="text-xs text-slate-500">
            No backups created yet. Every file write or symlink replacement automatically creates one here.
          </p>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {snapshot.backups.map((bk) => (
              <div
                key={bk.id}
                className="px-3 py-2.5 rounded-lg bg-[#0c101a] border border-slate-800 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono text-slate-200">{bk.id}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                      {bk.file_count} file(s)
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                    {bk.files.join(", ")}
                  </div>
                </div>
                <button
                  onClick={() => handleRestore(bk.id)}
                  disabled={restoringId === bk.id}
                  className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-medium shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {restoringId === bk.id ? "Restoring…" : "Restore"}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {showAdd && (
        <AddAgentModal onClose={() => setShowAdd(false)} onSave={handleAddAgent} />
      )}
    </div>
  );
}
