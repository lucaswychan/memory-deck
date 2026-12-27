import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ClipboardCopy, Download, GitCommitHorizontal, Keyboard, Plus, RefreshCw, Unlock, X } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, SyncthingStatus } from "../types";
import { StatusDot } from "./AgentIcon";
import { MarkdownView, resolveWikilinkPath } from "./MarkdownView";

interface SyncGitViewProps {
  snapshot: DashboardSnapshot;
  onOpenVaultPath?: (relPath: string) => void;
  onOpenDevices?: () => void;
  onOpenShortcuts?: () => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

function isStaleClaim(startedAt: string): boolean {
  const ts = Date.parse(startedAt);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts > 4 * 60 * 60 * 1000;
}

export function SyncGitView({ snapshot, onOpenVaultPath, onOpenDevices, onOpenShortcuts, onRefresh, onNotify }: SyncGitViewProps) {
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
  const [confirmRemoveLock, setConfirmRemoveLock] = useState<string | null>(null);

  const [readingJournalPath, setReadingJournalPath] = useState<string | null>(null);
  const [readingJournalContent, setReadingJournalContent] = useState("");
  const [showAllJournals, setShowAllJournals] = useState(false);
  const journalReqRef = useRef(0);

  const knownPaths = useMemo(
    () => snapshot.knowledge_graph.nodes.map((n) => n.rel_path),
    [snapshot.knowledge_graph.nodes]
  );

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

  // Clamp selectedConflictIdx whenever conflicts shrink
  const safeConflictIdx =
    snapshot.conflicts.length === 0
      ? 0
      : Math.min(selectedConflictIdx, snapshot.conflicts.length - 1);

  useEffect(() => {
    if (safeConflictIdx !== selectedConflictIdx) {
      setSelectedConflictIdx(safeConflictIdx);
    }
  }, [safeConflictIdx, selectedConflictIdx]);

  useEffect(() => {
    const c = snapshot.conflicts[safeConflictIdx];
    if (c) setMergedDraft(c.original_content || c.conflict_content);
  }, [snapshot.conflicts, safeConflictIdx]);

  // Escape closes Journal Quick-Read Drawer (yielding to any upper modal)
  useEffect(() => {
    if (!readingJournalPath) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const modals = document.querySelectorAll('[data-modal="true"]');
        if (modals.length > 1) return;
        e.preventDefault();
        setReadingJournalPath(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readingJournalPath]);

  const openJournal = async (relPath: string) => {
    const req = ++journalReqRef.current;
    setReadingJournalPath(relPath);
    setReadingJournalContent("");
    try {
      const txt = await api.readVaultFile(relPath);
      if (journalReqRef.current === req) setReadingJournalContent(txt);
    } catch (e) {
      if (journalReqRef.current === req) setReadingJournalContent(`Could not read ${relPath}: ${String(e)}`);
    }
  };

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

  const handleToggleAutoSnapshot = async (nextEnabled: boolean, customInterval?: number) => {
    const mins = customInterval ?? intervalMins;
    try {
      await api.toggleAutoSnapshot(nextEnabled, mins);
      await onRefresh();
      onNotify(
        nextEnabled ? `Automatic snapshots enabled (${mins} min)` : "Automatic snapshots paused"
      );
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleIntervalChange = async (nextMins: number) => {
    setIntervalMins(nextMins);
    if (snapshot.git.auto_snapshot_enabled) {
      await handleToggleAutoSnapshot(true, nextMins);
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
    if (deleteFile && confirmRemoveLock !== taskId) {
      setConfirmRemoveLock(taskId);
      return;
    }
    try {
      await api.releaseClaim(taskId, deleteFile);
      setConfirmRemoveLock(null);
      await onRefresh();
      onNotify(deleteFile ? `Removed ${taskId}` : `Unlocked ${taskId}`);
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleResolveConflict = async (mode: "keep_local" | "keep_conflict" | "save_merged") => {
    const c = snapshot.conflicts[safeConflictIdx];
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

  const handleToggleAutoDream = async (enabled: boolean) => {
    try {
      await api.toggleAutoDream(enabled);
      await onRefresh();
      onNotify(
        enabled
          ? "Enabled nightly consolidation check (03:30 HKT; stages review proposals)"
          : "Disabled nightly consolidation check"
      );
    } catch (err) {
      onNotify(String(err));
    }
  };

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

  const isPrimary = snapshot.config.machine_role === "primary_historian";
  const activeConflict = snapshot.conflicts[safeConflictIdx];
  const geminiCmd = `/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-mcp --http --port 7842 --vault "${snapshot.config.vault_path}" --token "$(openssl rand -hex 24)"`;

  return (
    <div className="max-w-[820px] mx-auto px-12 pt-8 pb-16 space-y-10">
      <header className="flex items-baseline justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold" style={{ color: "var(--ink)" }}>
            Sync
          </h1>
          <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
            {isPrimary
              ? "This Mac is your Primary Mac (owns Git history snapshots)."
              : "This Mac is a Companion Mac (syncs notes directly from your Primary Mac)."}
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
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs font-semibold" style={{ color: "var(--err)" }}>
                {snapshot.conflicts.length} sync conflict(s) need attention
              </div>
              <div className="text-[11.5px] font-mono break-all select-text" style={{ color: "var(--ink)" }}>
                {activeConflict.original_rel_path}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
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

          {snapshot.conflicts.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {snapshot.conflicts.map((c, idx) => (
                <button
                  key={c.conflict_rel_path}
                  onClick={() => setSelectedConflictIdx(idx)}
                  className="h-7 px-2.5 rounded-md text-[11px] font-mono cursor-pointer"
                  style={{
                    backgroundColor: idx === safeConflictIdx ? "var(--err-soft)" : "var(--surface-subtle)",
                    color: idx === safeConflictIdx ? "var(--err)" : "var(--ink-2)",
                  }}
                >
                  {c.original_rel_path.split("/").pop()}
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
            <div className="space-y-1">
              <div className="font-medium" style={{ color: "var(--ink-2)" }}>
                Local file
              </div>
              <pre className="p-3 rounded-lg max-h-44 overflow-auto whitespace-pre-wrap font-mono" style={{ backgroundColor: "var(--surface-subtle)" }}>
                {activeConflict.original_content}
              </pre>
            </div>
            <div className="space-y-1">
              <div className="font-medium" style={{ color: "var(--err)" }}>
                Incoming conflict ({activeConflict.modified_at.slice(0, 16)})
              </div>
              <pre className="p-3 rounded-lg max-h-44 overflow-auto whitespace-pre-wrap font-mono" style={{ backgroundColor: "var(--err-soft)" }}>
                {activeConflict.conflict_content}
              </pre>
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium" style={{ color: "var(--ink-2)" }}>
              Merged output
            </label>
            <textarea
              value={mergedDraft}
              onChange={(e) => setMergedDraft(e.target.value)}
              className="w-full h-28 p-3 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink)" }}
            />
          </div>
        </section>
      )}

      {/* Multi-Mac Peer Sync & Git Snapshots */}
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
              ? `Direct Mac Sync (${syncthing.version ?? ""}) is running. Notes sync across your Macs while .git and local search indexes stay isolated.`
              : "Enable one-click Direct Mac Sync from the Devices tab to keep your notes synced across Macs with zero terminal commands."}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {onOpenDevices && (
              <button
                onClick={onOpenDevices}
                className="h-7 px-2.5 rounded-md btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>Manage devices &amp; Peer Sync</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <details className="pt-1 text-xs">
            <summary className="cursor-pointer" style={{ color: "var(--ink-3)" }}>
              Advanced: Headless or SSH Mac setup script
            </summary>
            <div className="flex items-center gap-2 pt-2">
              <button
                onClick={() => copyText("bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh", "MacBook setup command")}
                className="h-7 px-2.5 rounded-md btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ClipboardCopy className="w-3.5 h-3.5" />
                <span>Copy CLI command</span>
              </button>
              <button
                onClick={handleExportBootstrap}
                className="h-7 px-2.5 rounded-md btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export script</span>
              </button>
            </div>
          </details>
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
                    onChange={(e) => handleIntervalChange(Number(e.target.value))}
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

              <div className="flex items-center justify-between text-xs pt-1">
                <div>
                  <div style={{ color: "var(--ink-2)" }}>Nightly consolidation check (03:30 HKT)</div>
                  <div className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                    Stages link &amp; drift proposals locally without modifying notes
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(snapshot.config.auto_dream_enabled)}
                  data-checked={Boolean(snapshot.config.auto_dream_enabled)}
                  onClick={() => handleToggleAutoDream(!snapshot.config.auto_dream_enabled)}
                  className="switch-track shrink-0"
                >
                  <span className="switch-thumb" />
                </button>
              </div>
            </div>
          ) : (
            <p className="text-xs" style={{ color: "var(--ink-2)" }}>
              Managed automatically by your Git Backup Host to prevent multi-Mac merge conflicts.
            </p>
          )}
        </div>
      </section>

      {/* Active Agent Locks */}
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
              const confirmingRm = confirmRemoveLock === c.task_id;
              return (
                <div key={c.task_id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono font-medium select-text" style={{ color: "var(--ink)" }}>
                      {c.task_id}
                    </span>
                    <span className="ml-2 text-[11px]" style={{ color: stale ? "var(--err)" : active ? "var(--warn)" : "var(--ok)" }}>
                      {stale ? "stale (>4h)" : c.status}
                    </span>
                    <div className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                      {c.claimed_by_agent} on {c.claimed_on_machine} ({c.branch})
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {active && (
                      <button
                        onClick={() => handleRelease(c.task_id, false)}
                        className="h-7 px-2.5 rounded-md btn-subtle inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Unlock className="w-3 h-3" />
                        <span>Unlock</span>
                      </button>
                    )}
                    {confirmingRm && (
                      <button
                        onClick={() => setConfirmRemoveLock(null)}
                        className="text-xs btn-ghost px-2 py-1 rounded cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      onClick={() => handleRelease(c.task_id, true)}
                      className={`text-xs px-2 py-1 rounded cursor-pointer ${
                        confirmingRm ? "text-white font-medium" : "btn-ghost"
                      }`}
                      style={confirmingRm ? { backgroundColor: "var(--err-solid)" } : undefined}
                    >
                      {confirmingRm ? "Confirm remove" : "Remove"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Clickable Session Journals & Recent Commits */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-10">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Session journals ({snapshot.journals.length})
            </h2>
            {snapshot.journals.length > 6 && (
              <button
                type="button"
                onClick={() => setShowAllJournals((v) => !v)}
                className="text-[11px] cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                {showAllJournals ? "Show fewer" : `Show all (${snapshot.journals.length})`}
              </button>
            )}
          </div>
          {snapshot.journals.length === 0 ? (
            <p className="text-xs" style={{ color: "var(--ink-3)" }}>
              Agent session logs will appear here.
            </p>
          ) : (
            <div className="divide-y max-h-96 overflow-y-auto" style={{ borderColor: "var(--hairline)" }}>
              {(showAllJournals ? snapshot.journals : snapshot.journals.slice(0, 6)).map((j) => (
                <button
                  key={j.rel_path}
                  onClick={() => openJournal(j.rel_path)}
                  className="row-interactive w-full px-2 -mx-2 py-2.5 rounded-lg text-left text-xs cursor-pointer block"
                >
                  <div className="font-medium truncate" style={{ color: "var(--ink)" }}>
                    {j.title}
                  </div>
                  <div className="text-[11px] mt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
                    {j.agent_id} on {j.hostname}, {j.modified_at.slice(0, 10)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2.5">
          <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
            Recent Git snapshots
          </h2>
          <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
            {snapshot.git.commits.slice(0, 6).map((c) => (
              <div key={c.hash} className="py-2.5 flex items-baseline justify-between gap-3 text-xs">
                <span className="truncate select-text" style={{ color: "var(--ink)" }}>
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

      {/* Keyboard Shortcuts Preference Row */}
      {onOpenShortcuts && (
        <section
          className="pt-4 border-t flex items-center justify-between gap-4"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div>
            <div className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Keyboard shortcuts
            </div>
            <p className="text-xs mt-0.5" style={{ color: "var(--ink-3)" }}>
              Customize navigation, editing, and preview keybindings across MemoryDeck
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenShortcuts}
            className="h-8 px-3 rounded-lg btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span>Customize keybindings</span>
          </button>
        </section>
      )}

      {/* Remote HTTPS / Gemini & ChatGPT Live Web Memory Helper */}
      <details className="pt-4 border-t text-xs" style={{ borderColor: "var(--hairline)" }}>
        <summary className="cursor-pointer font-medium" style={{ color: "var(--ink-2)" }}>
          Connect Gemini &amp; ChatGPT Web Apps (Secure Web Login + Live Memory)
        </summary>
        <div className="mt-3 space-y-2.5" style={{ color: "var(--ink-2)" }}>
          <p className="leading-relaxed">
            <span className="font-mono">memorydeck-mcp --http</span> includes built-in{" "}
            <strong style={{ color: "var(--ink)" }}>Secure Web Login (OAuth 2.1)</strong>{" "}
            locked by your private passcode. Expose port <span className="font-mono">7842</span> via Cloudflare Tunnel
            or Tailscale Funnel, add <span className="font-mono">https://&lt;host&gt;/mcp</span> under Gemini
            Connected Apps or ChatGPT Connectors, and approve with your passcode:
          </p>
          <div className="flex items-center gap-2">
            <pre
              className="flex-1 px-3 py-2 rounded-lg font-mono text-[11px] overflow-x-auto"
              style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
            >
              {geminiCmd}
            </pre>
            <button
              onClick={() => copyText(geminiCmd, "HTTP MCP command")}
              className="h-8 px-2.5 rounded-lg btn-subtle cursor-pointer shrink-0"
            >
              Copy
            </button>
          </div>
        </div>
      </details>

      {/* Journal Quick-Read Drawer */}
      {readingJournalPath && (
        <div
          data-modal="true"
          onClick={() => setReadingJournalPath(null)}
          className="fixed inset-0 z-40 bg-black/25 flex justify-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-drawer-in w-full max-w-xl h-full border-l flex flex-col"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div
              className="px-6 pt-8 pb-3.5 border-b flex items-center justify-between gap-3"
              style={{ borderColor: "var(--hairline)" }}
            >
              <span className="text-xs font-mono truncate select-text" style={{ color: "var(--ink-2)" }}>
                {readingJournalPath}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {onOpenVaultPath && (
                  <button
                    onClick={() => {
                      const p = readingJournalPath;
                      setReadingJournalPath(null);
                      onOpenVaultPath(p);
                    }}
                    className="h-7 px-2.5 rounded-md btn-subtle text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>Open in Memory</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  onClick={() => setReadingJournalPath(null)}
                  className="p-1.5 rounded-md btn-ghost cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 px-8 py-6 overflow-y-auto">
              <MarkdownView
                content={readingJournalContent}
                stripFrontmatter
                knownPaths={knownPaths}
                onOpenWikilink={(target) => {
                  const resolved = resolveWikilinkPath(target, knownPaths);
                  if (resolved && onOpenVaultPath) {
                    setReadingJournalPath(null);
                    onOpenVaultPath(resolved);
                  } else {
                    onNotify(`Linked note not found: ${target}`);
                  }
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
