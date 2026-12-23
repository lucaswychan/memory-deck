import React, { useEffect, useState } from "react";
import { ClipboardCopy, Download, GitCommitHorizontal, Plus, RefreshCw, Unlock } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, SyncthingStatus } from "../types";
import { StatusDot } from "./AgentIcon";

interface SyncGitViewProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

function isStaleClaim(startedAt: string): boolean {
  const ts = Date.parse(startedAt);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts > 4 * 60 * 60 * 1000;
}

export function SyncGitView({ snapshot, onRefresh, onNotify }: SyncGitViewProps) {
  const [syncthing, setSyncthing] = useState<SyncthingStatus | null>(null);
  const [loadingSync, setLoadingSync] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [committing, setCommitting] = useState(false);
  const [intervalMins, setIntervalMins] = useState(snapshot.git.auto_snapshot_interval_minutes || 30);
  const [selectedConflictIdx, setSelectedConflictIdx] = useState(0);
  const [mergedDraft, setMergedDraft] = useState("");
  const [showNewLock, setShowNewLock] = useState(false);
  const [newTaskId, setNewTaskId] = useState("");
  const [newAgent, setNewAgent] = useState("antigravity");

  const loadSyncthing = async () => {
    setLoadingSync(true);
    try {
      const st = await api.getSyncthingStatus();
      setSyncthing(st);
    } catch {
      // Quietly handle unavailable Syncthing
    } finally {
      setLoadingSync(false);
    }
  };

  useEffect(() => {
    loadSyncthing();
  }, []);

  useEffect(() => {
    const c = snapshot.conflicts[selectedConflictIdx];
    if (c) setMergedDraft(c.original_content || c.conflict_content);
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
        nextEnabled ? `Automatic snapshots enabled (${intervalMins} min)` : "Automatic snapshots paused"
      );
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleExportBootstrap = async () => {
    try {
      const p = await api.exportBootstrapScript();
      onNotify(`Exported ${p}`);
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleCreateLock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskId.trim()) return;
    try {
      await api.createClaim(newTaskId.trim(), newAgent, "main", "");
      setNewTaskId("");
      setShowNewLock(false);
      await onRefresh();
      onNotify(`Locked ${newTaskId.trim()}`);
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleRelease = async (taskId: string, deleteFile: boolean) => {
    try {
      await api.releaseClaim(taskId, deleteFile);
      await onRefresh();
      onNotify(deleteFile ? `Removed ${taskId}` : `Unlocked ${taskId}`);
    } catch (err) {
      onNotify(String(err));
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
      onNotify(String(err));
    }
  };

  const copyText = async (text: string, label: string) => {
    await navigator.clipboard.writeText(text);
    onNotify(`Copied ${label}`);
  };

  const isPrimary = snapshot.config.machine_role === "primary_historian";
  const activeConflict = snapshot.conflicts[selectedConflictIdx];

  return (
    <div className="max-w-[820px] mx-auto px-12 pt-8 pb-16 space-y-10">
      <header className="flex items-baseline justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold" style={{ color: "var(--ink)" }}>
            Sync
          </h1>
          <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
            {isPrimary
              ? "This Mac is your Git Backup Host."
              : "This Mac is a Synced Companion Mac."}
          </p>
        </div>
        <button
          onClick={loadSyncthing}
          disabled={loadingSync}
          className="h-8 px-2.5 rounded-lg btn-ghost text-xs inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingSync ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </header>

      {/* Conflict Resolver — ONLY appears when a conflict actually exists */}
      {snapshot.conflicts.length > 0 && activeConflict && (
        <section
          className="p-5 rounded-xl border space-y-3"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--err)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold" style={{ color: "var(--err)" }}>
              {snapshot.conflicts.length} sync conflict(s) need attention
            </span>
            <div className="flex items-center gap-2">
              <button onClick={() => handleResolveConflict("keep_local")} className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer">
                Keep local
              </button>
              <button onClick={() => handleResolveConflict("keep_conflict")} className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer">
                Use incoming copy
              </button>
              <button onClick={() => handleResolveConflict("save_merged")} className="h-7 px-3 rounded-md btn-primary text-xs cursor-pointer">
                Save merged
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px] font-mono">
            <pre className="p-3 rounded-lg max-h-44 overflow-auto whitespace-pre-wrap" style={{ backgroundColor: "var(--surface-subtle)" }}>
              {activeConflict.original_content}
            </pre>
            <pre className="p-3 rounded-lg max-h-44 overflow-auto whitespace-pre-wrap" style={{ backgroundColor: "var(--err-soft)" }}>
              {activeConflict.conflict_content}
            </pre>
          </div>
          <textarea
            value={mergedDraft}
            onChange={(e) => setMergedDraft(e.target.value)}
            className="w-full h-28 p-3 rounded-lg border text-xs font-mono"
            style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink)" }}
          />
        </section>
      )}

      {/* Multi-Mac Peer Sync & Git Snapshots (Clean 2-column hairline split, no heavy boxes) */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-10 pb-8 border-b" style={{ borderColor: "var(--hairline)" }}>
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <StatusDot status={syncthing?.running ? "green" : "amber"} />
            <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Multi-Mac file sync
            </h2>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
            {syncthing?.running
              ? `Syncthing ${syncthing.version ?? ""} is running. Markdown syncs directly across your Macs while .git and local indexes stay isolated.`
              : syncthing?.installed
              ? "Syncthing is installed but paused. Start it with brew services start syncthing."
              : "Install Syncthing (brew install syncthing) to sync ~/agent_vault peer-to-peer between Macs."}
          </p>
          <div className="flex items-center gap-2 pt-1">
            <button
              onClick={() => copyText("bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh", "MacBook setup command")}
              className="h-7 px-2.5 rounded-md btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ClipboardCopy className="w-3.5 h-3.5" />
              <span>Copy MacBook command</span>
            </button>
            <button
              onClick={handleExportBootstrap}
              className="h-7 px-2.5 rounded-md btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export script</span>
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Git history ({snapshot.git.branch || "main"})
            </h2>
            <span className="text-xs tabular" style={{ color: "var(--ink-3)" }}>
              {snapshot.git.dirty_files.length === 0
                ? "Clean"
                : `${snapshot.git.dirty_files.length} changed`}
            </span>
          </div>

          {isPrimary ? (
            <div className="space-y-3">
              <form onSubmit={handleSnapshot} className="flex gap-2">
                <input
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  placeholder="Optional snapshot note…"
                  className="flex-1 h-8 px-2.5 rounded-lg border text-xs"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
                <button
                  type="submit"
                  disabled={committing}
                  className="h-8 px-3 rounded-lg btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <GitCommitHorizontal className="w-3.5 h-3.5" />
                  <span>Snapshot</span>
                </button>
              </form>

              <div className="flex items-center justify-between text-xs">
                <span style={{ color: "var(--ink-2)" }}>Automatic snapshots</span>
                <div className="flex items-center gap-2">
                  <select
                    value={intervalMins}
                    onChange={(e) => setIntervalMins(Number(e.target.value))}
                    className="h-7 px-2 rounded-md text-xs btn-subtle cursor-pointer"
                  >
                    <option value={15}>Every 15m</option>
                    <option value={30}>Every 30m</option>
                    <option value={60}>Every 60m</option>
                  </select>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={snapshot.git.auto_snapshot_enabled}
                    data-checked={snapshot.git.auto_snapshot_enabled}
                    onClick={() => handleToggleAutoSnapshot(!snapshot.git.auto_snapshot_enabled)}
                    className="switch-track"
                  >
                    <span className="switch-thumb" />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs" style={{ color: "var(--ink-2)" }}>
              Managed automatically by your Git Backup Host to prevent multi-Mac merge conflicts.
            </p>
          )}
        </div>
      </section>

      {/* Active Agent Locks (auto-flags stale >4h locks) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
            Active agent locks
          </h2>
          <button
            onClick={() => setShowNewLock((v) => !v)}
            className="h-7 px-2.5 rounded-md btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Lock task</span>
          </button>
        </div>

        {showNewLock && (
          <form onSubmit={handleCreateLock} className="flex gap-2 text-xs">
            <input
              value={newTaskId}
              onChange={(e) => setNewTaskId(e.target.value)}
              placeholder="task-slug"
              className="flex-1 h-8 px-2.5 rounded-lg border font-mono"
              style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)", color: "var(--ink)" }}
            />
            <select
              value={newAgent}
              onChange={(e) => setNewAgent(e.target.value)}
              className="h-8 px-2 rounded-lg border"
              style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)", color: "var(--ink)" }}
            >
              {snapshot.manifest.agents.map((a) => (
                <option key={a.id} value={a.id}>{a.display_name}</option>
              ))}
            </select>
            <button type="submit" className="h-8 px-3 rounded-lg btn-primary font-medium cursor-pointer">
              Lock
            </button>
          </form>
        )}

        {snapshot.claims.length === 0 ? (
          <p className="text-xs" style={{ color: "var(--ink-3)" }}>
            No active locks. Agents lock tasks here automatically before parallel edits.
          </p>
        ) : (
          <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
            {snapshot.claims.map((c) => {
              const active = c.status === "in_progress";
              const stale = active && isStaleClaim(c.started_at);
              return (
                <div key={c.task_id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono font-medium" style={{ color: "var(--ink)" }}>
                      {c.task_id}
                    </span>
                    <span className="ml-2 text-[11px]" style={{ color: stale ? "var(--err)" : active ? "var(--warn)" : "var(--ok)" }}>
                      {stale ? "stale (>4h)" : c.status}
                    </span>
                    <div className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                      {c.claimed_by_agent} on {c.claimed_on_machine} ({c.branch})
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {active && (
                      <button
                        onClick={() => handleRelease(c.task_id, false)}
                        className="h-7 px-2.5 rounded-md btn-subtle inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Unlock className="w-3 h-3" />
                        <span>Unlock</span>
                      </button>
                    )}
                    <button
                      onClick={() => handleRelease(c.task_id, true)}
                      className="text-xs btn-ghost px-2 py-1 rounded cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Session Journals & Recent Commits */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-10">
        <div className="space-y-2.5">
          <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
            Session journals ({snapshot.journals.length})
          </h2>
          <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
            {snapshot.journals.slice(0, 6).map((j) => (
              <div key={j.rel_path} className="py-2.5 text-xs">
                <div className="font-medium truncate" style={{ color: "var(--ink)" }}>
                  {j.title}
                </div>
                <div className="text-[11px] mt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
                  {j.agent_id} on {j.hostname}, {j.modified_at.slice(0, 10)}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
            Recent Git snapshots
          </h2>
          <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
            {snapshot.git.commits.slice(0, 6).map((c) => (
              <div key={c.hash} className="py-2.5 flex items-baseline justify-between gap-3 text-xs">
                <span className="truncate" style={{ color: "var(--ink)" }}>
                  <span className="font-mono mr-2" style={{ color: "var(--ink-3)" }}>
                    {c.short_hash}
                  </span>
                  {c.message}
                </span>
                <span className="text-[11px] tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                  {c.date.slice(0, 10)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Remote HTTPS / Gemini Web App Streamable HTTP Helper */}
      <details className="pt-4 border-t text-xs" style={{ borderColor: "var(--hairline)" }}>
        <summary className="cursor-pointer font-medium" style={{ color: "var(--ink-2)" }}>
          Connect Gemini Web App (gemini.google.com) via Streamable HTTP MCP
        </summary>
        <div className="mt-3 space-y-2" style={{ color: "var(--ink-2)" }}>
          <p>
            Expose MemoryDeck over HTTPS with Tailscale Funnel or Cloudflare Tunnel, then add the{" "}
            <span className="font-mono">/mcp</span> URL under Gemini Settings, Connected Apps, Custom apps:
          </p>
          <div className="flex items-center gap-2">
            <pre
              className="flex-1 px-3 py-2 rounded-lg font-mono text-[11px] overflow-x-auto"
              style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
            >
              memorydeck-mcp --http --port 7842 --token YOUR_SECRET
            </pre>
            <button
              onClick={() => copyText("memorydeck-mcp --http --port 7842 --token YOUR_SECRET", "HTTP MCP command")}
              className="h-8 px-2.5 rounded-lg btn-subtle cursor-pointer"
            >
              Copy
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
