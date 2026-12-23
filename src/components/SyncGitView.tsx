import React, { useEffect, useState } from "react";
import { ClipboardCopy, Download, GitCommitHorizontal, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, SyncthingStatus } from "../types";
import { StatusIndicator } from "./AgentIcon";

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
      onNotify(`Syncthing check failed: ${String(e)}`);
    } finally {
      setLoadingSync(false);
    }
  };

  useEffect(() => {
    loadSyncthing();
    api.getBootstrapScript().then(setBootstrapScript).catch(() => {});
  }, []);

  useEffect(() => {
    const active = snapshot.conflicts[selectedConflictIdx];
    if (active) setMergedDraft(active.original_content || active.conflict_content);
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
          ? `Scheduled Git snapshots every ${intervalMins} minutes`
          : "Disabled automatic Git snapshots"
      );
    } catch (err) {
      onNotify(`Could not update LaunchAgent: ${String(err)}`);
    }
  };

  const handleExportBootstrap = async () => {
    try {
      const path = await api.exportBootstrapScript();
      const text = await api.getBootstrapScript();
      setBootstrapScript(text);
      onNotify(`Exported script to ${path}`);
    } catch (err) {
      onNotify(`Export failed: ${String(err)}`);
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
      onNotify(`Resolution failed: ${String(err)}`);
    }
  };

  const isPrimary = snapshot.config.machine_role === "primary_historian";
  const activeConflict = snapshot.conflicts[selectedConflictIdx];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold" style={{ color: "var(--ink)" }}>
          Sync & Git
        </h1>
        <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
          Peer-to-peer Syncthing health, conflict resolution, primary historian commits, and secondary Mac setup.
        </p>
      </div>

      {/* 2-Column Split: Syncthing & Git Historian */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section
          className="p-5 rounded-lg border space-y-4"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Syncthing peer sync
            </h2>
            <button
              onClick={loadSyncthing}
              disabled={loadingSync}
              className="p-1.5 rounded-md border cursor-pointer"
              style={{ borderColor: "var(--hairline)", color: "var(--ink-2)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSync ? "animate-spin" : ""}`} />
            </button>
          </div>

          <StatusIndicator
            status={syncthing?.running ? "ok" : "warn"}
            label={
              syncthing?.running
                ? `Connected (${syncthing.version ?? "API"})`
                : syncthing?.installed
                ? "Installed, not running"
                : "Not installed"
            }
          />

          <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
            {syncthing?.message ?? "Checking local Syncthing API…"}
          </p>

          {syncthing && syncthing.folders.length > 0 && (
            <div className="divide-y border rounded-md" style={{ borderColor: "var(--hairline)" }}>
              {syncthing.folders.map((f) => (
                <div key={f.id} className="px-3 py-2 flex justify-between text-xs">
                  <span className="font-mono" style={{ color: "var(--ink)" }}>{f.label || f.id}</span>
                  <span className="tabular" style={{ color: "var(--ink-2)" }}>
                    {f.state}, {f.local_files}/{f.global_files} files
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="pt-3 border-t text-xs" style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}>
            <span className="font-mono">.stignore</span> protects <span className="font-mono">.git</span>,{" "}
            <span className="font-mono">*.db</span>, <span className="font-mono">*.sqlite*</span>, and Obsidian workspace files.
          </div>
        </section>

        <section
          className="p-5 rounded-lg border space-y-4"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Git historian ({snapshot.git.branch || "main"})
            </h2>
            <span className="text-xs font-mono" style={{ color: "var(--ink-3)" }}>
              {isPrimary ? "primary_historian" : "secondary_node"}
            </span>
          </div>

          {isPrimary ? (
            <>
              <form onSubmit={handleSnapshot} className="flex gap-2">
                <input
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  placeholder="Optional commit note"
                  className="flex-1 h-8 px-2.5 rounded-md border text-xs"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
                <button
                  type="submit"
                  disabled={committing}
                  className="h-8 px-3 rounded-md text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  <GitCommitHorizontal className="w-3.5 h-3.5" />
                  <span>Snapshot ({snapshot.git.dirty_files.length})</span>
                </button>
              </form>

              <div
                className="p-3 rounded-md border flex flex-wrap items-center justify-between gap-2 text-xs"
                style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)" }}
              >
                <div>
                  <div className="font-medium" style={{ color: "var(--ink)" }}>
                    Scheduled background snapshots
                  </div>
                  <div className="text-[11px] font-mono" style={{ color: "var(--ink-3)" }}>
                    dev.memorydeck.historian.plist
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={intervalMins}
                    onChange={(e) => setIntervalMins(Number(e.target.value))}
                    className="h-7 px-2 rounded-md border text-xs"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline)",
                      color: "var(--ink)",
                    }}
                  >
                    <option value={15}>15 min</option>
                    <option value={30}>30 min</option>
                    <option value={60}>60 min</option>
                  </select>
                  <button
                    onClick={() => handleToggleAutoSnapshot(!snapshot.git.auto_snapshot_enabled)}
                    className="h-7 px-3 rounded-md text-xs font-medium cursor-pointer border"
                    style={{
                      backgroundColor: snapshot.git.auto_snapshot_enabled ? "var(--ok)" : "var(--surface)",
                      borderColor: snapshot.git.auto_snapshot_enabled ? "var(--ok)" : "var(--hairline)",
                      color: snapshot.git.auto_snapshot_enabled ? "#ffffff" : "var(--ink)",
                    }}
                  >
                    {snapshot.git.auto_snapshot_enabled ? "Enabled" : "Enable"}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
              This Mac is a secondary node. Git history is committed exclusively by your primary historian to prevent packfile lock collisions.
            </p>
          )}
        </section>
      </div>

      {/* Sync Conflicts */}
      <section className="space-y-2.5">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold" style={{ color: "var(--ink)" }}>
            Sync conflict resolver
          </h2>
          <span className="text-xs tabular" style={{ color: snapshot.conflicts.length > 0 ? "var(--err)" : "var(--ok)" }}>
            {snapshot.conflicts.length === 0
              ? "No conflict files"
              : `${snapshot.conflicts.length} conflict(s) found`}
          </span>
        </div>

        {snapshot.conflicts.length > 0 && activeConflict && (
          <div
            className="p-4 rounded-lg border space-y-3"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <select
                value={selectedConflictIdx}
                onChange={(e) => setSelectedConflictIdx(Number(e.target.value))}
                className="h-8 px-2.5 rounded-md border text-xs font-mono"
                style={{
                  backgroundColor: "var(--surface-subtle)",
                  borderColor: "var(--hairline)",
                  color: "var(--err)",
                }}
              >
                {snapshot.conflicts.map((c, idx) => (
                  <option key={c.conflict_rel_path} value={idx}>{c.conflict_rel_path}</option>
                ))}
              </select>

              <div className="flex items-center gap-2">
                <button onClick={() => handleResolveConflict("keep_local")} className="h-7 px-3 rounded-md border text-xs font-medium cursor-pointer" style={{ borderColor: "var(--hairline)", color: "var(--ink)" }}>
                  Keep local
                </button>
                <button onClick={() => handleResolveConflict("keep_conflict")} className="h-7 px-3 rounded-md border text-xs font-medium cursor-pointer" style={{ borderColor: "var(--warn)", color: "var(--warn)" }}>
                  Use conflict copy
                </button>
                <button onClick={() => handleResolveConflict("save_merged")} className="h-7 px-3 rounded-md text-xs font-medium text-white cursor-pointer" style={{ backgroundColor: "var(--accent)" }}>
                  Save merged
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="rounded-md border overflow-hidden" style={{ borderColor: "var(--hairline)" }}>
                <div className="px-3 py-1.5 border-b text-[11px] font-mono" style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink-2)" }}>
                  Local: {activeConflict.original_rel_path}
                </div>
                <pre className="p-3 text-[11px] font-mono max-h-52 overflow-auto whitespace-pre-wrap" style={{ color: "var(--ink)" }}>
                  {activeConflict.original_content}
                </pre>
              </div>
              <div className="rounded-md border overflow-hidden" style={{ borderColor: "var(--err)" }}>
                <div className="px-3 py-1.5 border-b text-[11px] font-mono" style={{ backgroundColor: "var(--err-soft)", borderColor: "var(--hairline)", color: "var(--err)" }}>
                  Conflict: {activeConflict.conflict_rel_path}
                </div>
                <pre className="p-3 text-[11px] font-mono max-h-52 overflow-auto whitespace-pre-wrap" style={{ color: "var(--ink)" }}>
                  {activeConflict.conflict_content}
                </pre>
              </div>
            </div>

            <textarea
              value={mergedDraft}
              onChange={(e) => setMergedDraft(e.target.value)}
              className="w-full h-32 p-3 rounded-md border text-xs font-mono"
              style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink)" }}
            />
          </div>
        )}
      </section>

      {/* Commit Timeline */}
      {snapshot.git.commits.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="text-base font-semibold" style={{ color: "var(--ink)" }}>
            Recent Git commits
          </h2>
          <div
            className="rounded-lg border divide-y overflow-hidden max-h-52 overflow-y-auto"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            {snapshot.git.commits.map((c) => (
              <div key={c.hash} className="px-4 py-2 flex items-center justify-between gap-4 text-xs" style={{ borderColor: "var(--hairline)" }}>
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono shrink-0" style={{ color: "var(--accent)" }}>{c.short_hash}</span>
                  <span className="truncate" style={{ color: "var(--ink)" }}>{c.message}</span>
                </div>
                <span className="tabular text-[11px] shrink-0" style={{ color: "var(--ink-3)" }}>
                  {c.date.slice(0, 16)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* MacBook Bootstrap Script */}
      <section
        className="p-5 rounded-lg border space-y-3"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Secondary Mac bootstrap script
            </h2>
            <p className="text-xs mt-0.5" style={{ color: "var(--ink-2)" }}>
              Run this once on your MacBook after Syncthing finishes syncing ~/agent_vault.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={async () => {
                await navigator.clipboard.writeText("bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh");
                onNotify("Copied MacBook command");
              }}
              className="h-7 px-3 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              style={{ borderColor: "var(--hairline)", color: "var(--ink)" }}
            >
              <ClipboardCopy className="w-3.5 h-3.5" />
              <span>Copy command</span>
            </button>
            <button
              onClick={handleExportBootstrap}
              className="h-7 px-3 rounded-md text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export script</span>
            </button>
          </div>
        </div>

        <pre
          className="px-3 py-2 rounded-md border font-mono text-xs overflow-x-auto"
          style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink)" }}
        >
          bash ~/agent_vault/scripts/bootstrap_secondary_mac.sh
        </pre>

        {bootstrapScript && (
          <details className="text-xs">
            <summary className="cursor-pointer font-medium" style={{ color: "var(--ink-2)" }}>
              Inspect generated script ({bootstrapScript.split("\n").length} lines)
            </summary>
            <pre
              className="mt-2 p-3 rounded-md border font-mono text-[11px] max-h-56 overflow-auto"
              style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink)" }}
            >
              {bootstrapScript}
            </pre>
          </details>
        )}
      </section>
    </div>
  );
}
