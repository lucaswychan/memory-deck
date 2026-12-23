import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Download,
  GitBranch,
  GitCommitHorizontal,
  Laptop,
  RefreshCw,
  Server,
  Timer,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, SyncthingStatus } from "../types";

interface SyncGitViewProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function SyncGitView({ snapshot, onRefresh, onNotify }: SyncGitViewProps) {
  const [syncthing, setSyncthing] = useState<SyncthingStatus | null>(null);
  const [loadingSync, setLoadingSync] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [committing, setCommitting] = useState(false);
  const [intervalMins, setIntervalMins] = useState(snapshot.git.auto_snapshot_interval_minutes || 30);
  const [bootstrapScript, setBootstrapScript] = useState<string>("");
  const [selectedConflictIdx, setSelectedConflictIdx] = useState(0);
  const [mergedDraft, setMergedDraft] = useState("");

  const loadSyncthing = async () => {
    setLoadingSync(true);
    try {
      const st = await api.getSyncthingStatus();
      setSyncthing(st);
    } catch (e) {
      onNotify(`Syncthing query error: ${String(e)}`);
    } finally {
      setLoadingSync(false);
    }
  };

  useEffect(() => {
    loadSyncthing();
    api
      .getBootstrapScript()
      .then(setBootstrapScript)
      .catch(() => {});
  }, []);

  useEffect(() => {
    const active = snapshot.conflicts[selectedConflictIdx];
    if (active) {
      setMergedDraft(active.original_content || active.conflict_content);
    }
  }, [snapshot.conflicts, selectedConflictIdx]);

  const handleSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    setCommitting(true);
    try {
      const res = await api.gitSnapshot("memorydeck", commitMsg.trim() || null);
      setCommitMsg("");
      await onRefresh();
      onNotify(res);
    } catch (err) {
      onNotify(`Snapshot failed: ${String(err)}`);
    } finally {
      setCommitting(false);
    }
  };

  const handleToggleAutoSnapshot = async (nextEnabled: boolean) => {
    try {
      await api.toggleAutoSnapshot(nextEnabled, intervalMins);
      await onRefresh();
      onNotify(
        nextEnabled
          ? `Enabled LaunchAgent Git Historian (every ${intervalMins} min)`
          : "Disabled automated Git Historian LaunchAgent"
      );
    } catch (err) {
      onNotify(`LaunchAgent toggle failed: ${String(err)}`);
    }
  };

  const handleExportBootstrap = async () => {
    try {
      const path = await api.exportBootstrapScript();
      const text = await api.getBootstrapScript();
      setBootstrapScript(text);
      onNotify(`Exported executable script to ${path}`);
    } catch (err) {
      onNotify(`Export failed: ${String(err)}`);
    }
  };

  const copyCommand = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Copied ${label} to clipboard`);
    } catch {
      onNotify("Clipboard copy unavailable");
    }
  };

  const handleResolveConflict = async (mode: "keep_local" | "keep_conflict" | "save_merged") => {
    const c = snapshot.conflicts[selectedConflictIdx];
    if (!c) return;
    try {
      const res = await api.resolveConflict(
        c.conflict_rel_path,
        c.original_rel_path,
        mode,
        mode === "save_merged" ? mergedDraft : null
      );
      await onRefresh();
      onNotify(res);
    } catch (err) {
      onNotify(`Conflict resolution failed: ${String(err)}`);
    }
  };

  const isPrimary = snapshot.config.machine_role === "primary_historian";
  const activeConflict = snapshot.conflicts[selectedConflictIdx];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white tracking-tight">
          Multi-Mac Sync & Git Historian
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Syncthing peer-to-peer Markdown sync · conflict resolver · single-historian Git snapshots · 1-command MacBook bootstrap
        </p>
      </div>

      {/* Top Grid: Syncthing + Machine Role */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Syncthing Panel */}
        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-white">Syncthing Peer-to-Peer Status</h3>
            </div>
            <button
              onClick={loadSyncthing}
              disabled={loadingSync}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title="Refresh Syncthing API"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSync ? "animate-spin" : ""}`} />
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-medium ${
                syncthing?.running
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                  : "bg-amber-500/15 text-amber-300 border-amber-500/30"
              }`}
            >
              {syncthing?.running ? (
                <>
                  <CheckCircle2 className="w-3 h-3" /> Running ({syncthing.version ?? "API OK"})
                </>
              ) : (
                <>
                  <AlertTriangle className="w-3 h-3" />{" "}
                  {syncthing?.installed ? "Stopped" : "Not Installed"}
                </>
              )}
            </span>
            <span className="text-[11px] font-mono text-slate-500">{snapshot.config.syncthing_url}</span>
          </div>

          <p className="text-xs text-slate-400">{syncthing?.message ?? "Checking Syncthing…"}</p>

          {syncthing && syncthing.folders.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {syncthing.folders.map((f) => (
                <div
                  key={f.id}
                  className="px-3 py-2 rounded-lg bg-[#0c101a] border border-slate-800 flex items-center justify-between text-xs"
                >
                  <span className="font-mono text-slate-200">{f.label || f.id}</span>
                  <span className="text-[11px] text-slate-400 font-mono">
                    {f.state} · {f.local_files}/{f.global_files} files
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 border-t border-slate-800/70 text-[11px] text-slate-400 font-mono">
            .stignore guard: excludes <span className="text-sky-300">.git</span>,{" "}
            <span className="text-sky-300">*.db</span>,{" "}
            <span className="text-sky-300">*.sqlite*</span>,{" "}
            <span className="text-sky-300">.obsidian/workspace*.json</span>
          </div>
        </div>

        {/* Git Historian Panel */}
        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-indigo-400" />
              <h3 className="text-sm font-semibold text-white">Git Historian ({snapshot.git.branch || "main"})</h3>
            </div>
            <span
              className={`text-[11px] px-2 py-0.5 rounded-md font-mono border ${
                isPrimary
                  ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                  : "bg-slate-800 text-slate-400 border-slate-700"
              }`}
            >
              {isPrimary ? "primary_historian" : "secondary_node (no git writes)"}
            </span>
          </div>

          {isPrimary ? (
            <>
              <form onSubmit={handleSnapshot} className="flex gap-2">
                <input
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  placeholder="Optional snapshot note (memory(memorydeck): …)"
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#0b0e16] border border-slate-700 text-xs text-slate-100"
                />
                <button
                  type="submit"
                  disabled={committing}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  <GitCommitHorizontal className="w-3.5 h-3.5" />
                  Snapshot ({snapshot.git.dirty_files.length})
                </button>
              </form>

              {/* LaunchAgent Auto-Snapshot Toggle */}
              <div className="p-2.5 rounded-lg bg-[#0c101a] border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <Timer className="w-4 h-4 text-sky-400" />
                  <div>
                    <div className="font-medium text-slate-200">
                      Background LaunchAgent Snapshot Timer
                    </div>
                    <div className="text-[10px] font-mono text-slate-500">
                      ~/Library/LaunchAgents/dev.memorydeck.historian.plist
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={intervalMins}
                    onChange={(e) => setIntervalMins(Number(e.target.value))}
                    className="px-2 py-1 rounded bg-[#111623] border border-slate-700 text-xs text-slate-200"
                  >
                    <option value={15}>15m</option>
                    <option value={30}>30m</option>
                    <option value={60}>60m</option>
                  </select>
                  <button
                    onClick={() => handleToggleAutoSnapshot(!snapshot.git.auto_snapshot_enabled)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      snapshot.git.auto_snapshot_enabled
                        ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                        : "bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                    }`}
                  >
                    {snapshot.git.auto_snapshot_enabled ? "Enabled" : "Enable"}
                  </button>
                </div>
              </div>

              {snapshot.git.dirty_files.length > 0 && (
                <div className="text-[11px] font-mono text-amber-300/90 max-h-20 overflow-y-auto bg-[#0c101a] p-2 rounded border border-amber-500/20">
                  {snapshot.git.dirty_files.map((d, idx) => (
                    <div key={idx}>{d}</div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-400">
              This Mac is configured as <span className="font-mono">secondary_node</span>. Git commits are exclusively managed by your M4 Pro Mac mini (<span className="font-mono">primary_historian</span>) to avoid packfile collisions over Syncthing.
            </p>
          )}
        </div>
      </div>

      {/* Sync Conflict Visual Side-by-Side Resolver */}
      <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle
              className={`w-4 h-4 ${
                snapshot.conflicts.length > 0 ? "text-rose-400" : "text-emerald-400"
              }`}
            />
            <h3 className="text-sm font-semibold text-white">
              Syncthing Conflict Resolver (`*.sync-conflict-*`)
            </h3>
          </div>
          <span className="text-xs font-mono text-slate-400">
            {snapshot.conflicts.length} conflict file(s)
          </span>
        </div>

        {snapshot.conflicts.length === 0 ? (
          <div className="px-3 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            Zero Syncthing conflict files detected in ~/agent_vault.
          </div>
        ) : (
          activeConflict && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={selectedConflictIdx}
                  onChange={(e) => setSelectedConflictIdx(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0b0e16] border border-slate-700 text-xs font-mono text-rose-300"
                >
                  {snapshot.conflicts.map((c, idx) => (
                    <option key={c.conflict_rel_path} value={idx}>
                      {c.conflict_rel_path}
                    </option>
                  ))}
                </select>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleResolveConflict("keep_local")}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    Keep Local
                  </button>
                  <button
                    onClick={() => handleResolveConflict("keep_conflict")}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-xs text-white font-medium cursor-pointer"
                  >
                    Accept Conflict Version
                  </button>
                  <button
                    onClick={() => handleResolveConflict("save_merged")}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs text-white font-semibold cursor-pointer"
                  >
                    Save Merged
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="rounded-lg border border-slate-800 overflow-hidden">
                  <div className="px-3 py-1.5 bg-[#0c101a] border-b border-slate-800 text-[11px] font-mono text-sky-300">
                    Local: {activeConflict.original_rel_path}
                  </div>
                  <pre className="p-3 bg-[#090c12] text-[11px] font-mono text-slate-300 max-h-56 overflow-auto whitespace-pre-wrap">
                    {activeConflict.original_content}
                  </pre>
                </div>

                <div className="rounded-lg border border-rose-500/30 overflow-hidden">
                  <div className="px-3 py-1.5 bg-[#180f18] border-b border-rose-500/20 text-[11px] font-mono text-rose-300">
                    Conflict: {activeConflict.conflict_rel_path}
                  </div>
                  <pre className="p-3 bg-[#090c12] text-[11px] font-mono text-slate-300 max-h-56 overflow-auto whitespace-pre-wrap">
                    {activeConflict.conflict_content}
                  </pre>
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-400 mb-1">
                  Manual Merge Buffer (used by "Save Merged"):
                </div>
                <textarea
                  value={mergedDraft}
                  onChange={(e) => setMergedDraft(e.target.value)}
                  className="w-full h-36 p-3 rounded-lg bg-[#090c12] border border-slate-700 text-xs font-mono text-slate-200"
                />
              </div>
            </div>
          )
        )}
      </section>

      {/* Git Commit Timeline */}
      {snapshot.git.commits.length > 0 && (
        <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-2.5">
          <h3 className="text-sm font-semibold text-white">Git Historian Commit Timeline</h3>
          <div className="divide-y divide-slate-800/70 max-h-52 overflow-y-auto">
            {snapshot.git.commits.map((c) => (
              <div
                key={c.hash}
                className="py-2 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-mono text-indigo-300 shrink-0">{c.short_hash}</span>
                  <span className="text-slate-200 truncate">{c.message}</span>
                </div>
                <span className="font-mono text-[11px] text-slate-500 shrink-0">
                  {c.date.slice(0, 16)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 1-Command MacBook Secondary Bootstrap Exporter */}
      <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Laptop className="w-4 h-4 text-sky-400" />
            <div>
              <h3 className="text-sm font-semibold text-white">
                1-Command Secondary Mac Bootstrap (`bootstrap_secondary_mac.sh`)
              </h3>
              <p className="text-[11px] text-slate-400">
                Run on your MacBook after Syncthing finishes syncing ~/agent_vault to wire symlinks & local MCP index in 10s
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() =>
                copyCommand(
                  "bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh",
                  "1-line MacBook command"
                )
              }
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              <ClipboardCopy className="w-3.5 h-3.5" />
              Copy 1-Line Command
            </button>
            <button
              onClick={handleExportBootstrap}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export Script to Vault
            </button>
          </div>
        </div>

        <div className="px-3 py-2 rounded-lg bg-[#0b0e16] border border-slate-800 font-mono text-xs text-sky-300">
          $ bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh
        </div>

        {bootstrapScript && (
          <details className="text-xs">
            <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
              Preview generated bootstrap_secondary_mac.sh ({bootstrapScript.split("\n").length} lines)
            </summary>
            <pre className="mt-2 p-3 rounded-lg bg-[#090c12] border border-slate-800 font-mono text-[11px] text-slate-300 max-h-64 overflow-auto">
              {bootstrapScript}
            </pre>
          </details>
        )}
      </section>
    </div>
  );
}
