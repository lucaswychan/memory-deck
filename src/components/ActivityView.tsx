import React, { useState } from "react";
import {
  ArrowRight,
  BookMarked,
  Clock,
  Lock,
  Plus,
  Radio,
  ScrollText,
  Unlock,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, VaultChangeEvent } from "../types";

interface ActivityViewProps {
  snapshot: DashboardSnapshot;
  liveEvents: VaultChangeEvent[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function ActivityView({ snapshot, liveEvents, onRefresh, onNotify }: ActivityViewProps) {
  const [feedTab, setFeedTab] = useState<"journals" | "memory">("journals");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "superseded">("all");
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewContent, setPreviewContent] = useState<string>("");

  // Quick claim creator state
  const [showNewClaim, setShowNewClaim] = useState(false);
  const [newTaskId, setNewTaskId] = useState("");
  const [newAgent, setNewAgent] = useState("antigravity");
  const [newBranch, setNewBranch] = useState("main");
  const [newNotes, setNewNotes] = useState("");

  const openPreview = async (relPath: string) => {
    setPreviewPath(relPath);
    try {
      const txt = await api.readVaultFile(relPath);
      setPreviewContent(txt);
    } catch (e) {
      setPreviewContent(`Failed to read ${relPath}: ${String(e)}`);
    }
  };

  const handleRelease = async (taskId: string, deleteFile: boolean) => {
    try {
      await api.releaseClaim(taskId, deleteFile);
      await onRefresh();
      onNotify(
        deleteFile
          ? `Deleted stale lock '${taskId}'`
          : `Marked task claim '${taskId}' as released`
      );
    } catch (e) {
      onNotify(`Release failed: ${String(e)}`);
    }
  };

  const handleCreateClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskId.trim()) return;
    try {
      await api.createClaim(newTaskId.trim(), newAgent, newBranch, newNotes);
      setNewTaskId("");
      setNewNotes("");
      setShowNewClaim(false);
      await onRefresh();
      onNotify(`Created atomic task lock '${newTaskId.trim()}'`);
    } catch (err) {
      onNotify(`Failed creating claim: ${String(err)}`);
    }
  };

  const filteredNotes = snapshot.memory_notes.filter((n) =>
    statusFilter === "all" ? true : n.status === statusFilter
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Live Activity Feed & Atomic Task Claims
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Real-time Rust <span className="font-mono text-slate-300">notify</span> stream over <span className="font-mono text-slate-300">05_journals/</span>, <span className="font-mono text-slate-300">02_memory/</span>, and <span className="font-mono text-slate-300">04_progress/claims/</span>
          </p>
        </div>

        <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs">
          <Radio className="w-3.5 h-3.5 animate-pulse" />
          <span>File Watcher Live</span>
        </div>
      </div>

      {/* Live Watcher Ticker */}
      {liveEvents.length > 0 && (
        <div className="p-3 rounded-xl bg-[#0e1526] border border-sky-500/30 space-y-1">
          <div className="text-[10px] uppercase tracking-wider font-semibold text-sky-300">
            Real-Time Vault File Events
          </div>
          {liveEvents.slice(0, 4).map((ev, i) => (
            <div key={i} className="text-[11px] font-mono text-slate-300 flex items-center justify-between gap-2">
              <span className="truncate">
                [{ev.kind}] {ev.paths.join(", ")}
              </span>
              <span className="text-slate-500 shrink-0">{ev.timestamp.slice(11, 19)}</span>
            </div>
          ))}
        </div>
      )}

      {/* Atomic Task Claims */}
      <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-white">
              Atomic Task Claims (`04_progress/claims/*.md`)
            </h3>
          </div>
          <button
            onClick={() => setShowNewClaim((v) => !v)}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Claim
          </button>
        </div>

        {showNewClaim && (
          <form
            onSubmit={handleCreateClaim}
            className="p-3 rounded-lg bg-[#0c101a] border border-slate-800 grid grid-cols-1 md:grid-cols-4 gap-2.5 text-xs"
          >
            <input
              value={newTaskId}
              onChange={(e) => setNewTaskId(e.target.value)}
              placeholder="task-slug (e.g. backtest-vol-fix)"
              className="px-2.5 py-1.5 rounded bg-[#0a0d14] border border-slate-700 font-mono text-slate-100"
            />
            <select
              value={newAgent}
              onChange={(e) => setNewAgent(e.target.value)}
              className="px-2.5 py-1.5 rounded bg-[#0a0d14] border border-slate-700 text-slate-100"
            >
              {snapshot.manifest.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.display_name}
                </option>
              ))}
            </select>
            <input
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              placeholder="branch (main)"
              className="px-2.5 py-1.5 rounded bg-[#0a0d14] border border-slate-700 font-mono text-slate-100"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
            >
              Lock Task
            </button>
            <input
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Optional scope / notes…"
              className="md:col-span-4 px-2.5 py-1.5 rounded bg-[#0a0d14] border border-slate-700 text-slate-100"
            />
          </form>
        )}

        {snapshot.claims.length === 0 ? (
          <p className="text-xs text-slate-500">
            No active task locks in <span className="font-mono">04_progress/claims/</span>.
          </p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {snapshot.claims.map((claim) => {
              const active = claim.status === "in_progress";
              return (
                <div
                  key={claim.task_id}
                  className={`p-3 rounded-lg border flex items-start justify-between gap-3 ${
                    active
                      ? "bg-[#12192b] border-amber-500/30"
                      : "bg-[#0c101a] border-slate-800/80 opacity-75"
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-mono font-semibold text-white">
                        {claim.task_id}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                          active
                            ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                            : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                        }`}
                      >
                        {claim.status}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {claim.claimed_by_agent} @ {claim.claimed_on_machine} · branch:{" "}
                      <span className="text-sky-300">{claim.branch}</span>
                    </div>
                    <div className="text-[10px] text-slate-500 flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {claim.started_at}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 shrink-0">
                    {active && (
                      <button
                        onClick={() => handleRelease(claim.task_id, false)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-200 text-[11px] font-medium cursor-pointer"
                      >
                        <Unlock className="w-3 h-3" />
                        Release Lock
                      </button>
                    )}
                    <button
                      onClick={() => handleRelease(claim.task_id, true)}
                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 text-[11px] cursor-pointer"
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

      {/* Journals & Memory Notes Split Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-4">
        <div className="xl:col-span-3 rounded-xl bg-[#111623] border border-slate-800/80 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 bg-[#0b0f18] p-1 rounded-lg border border-slate-800">
              <button
                onClick={() => setFeedTab("journals")}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  feedTab === "journals"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <ScrollText className="w-3.5 h-3.5" />
                Scoped Journals ({snapshot.journals.length})
              </button>
              <button
                onClick={() => setFeedTab("memory")}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  feedTab === "memory"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <BookMarked className="w-3.5 h-3.5" />
                Memory Notes ({snapshot.memory_notes.length})
              </button>
            </div>

            {feedTab === "memory" && (
              <div className="flex items-center gap-1 text-[11px]">
                {(["all", "active", "superseded"] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    className={`px-2 py-0.5 rounded cursor-pointer capitalize ${
                      statusFilter === st
                        ? "bg-slate-700 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="divide-y divide-slate-800/70 max-h-[420px] overflow-y-auto">
            {feedTab === "journals"
              ? snapshot.journals.map((j) => (
                  <button
                    key={j.rel_path}
                    onClick={() => openPreview(j.rel_path)}
                    className={`w-full text-left px-4 py-3 hover:bg-slate-800/35 transition-colors cursor-pointer ${
                      previewPath === j.rel_path ? "bg-indigo-500/10" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">{j.title}</span>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {j.modified_at.slice(0, 16).replace("T", " ")}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[10px] font-mono">
                      <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300">
                        {j.agent_id}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                        {j.hostname}
                      </span>
                      <span className="text-slate-500 truncate">{j.filename}</span>
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-400 line-clamp-2">{j.snippet}</p>
                  </button>
                ))
              : filteredNotes.map((n) => (
                  <button
                    key={n.rel_path}
                    onClick={() => openPreview(n.rel_path)}
                    className={`w-full text-left px-4 py-3 hover:bg-slate-800/35 transition-colors cursor-pointer ${
                      previewPath === n.rel_path ? "bg-indigo-500/10" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold uppercase ${
                            n.status === "superseded"
                              ? "bg-slate-800 text-slate-400 line-through"
                              : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                          }`}
                        >
                          {n.status}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 uppercase">
                          {n.note_type}
                        </span>
                        <span className="text-xs font-semibold text-white truncate">
                          {n.title}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">
                        {n.updated_by}
                      </span>
                    </div>
                    {n.superseded_by && (
                      <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-mono text-amber-300">
                        <ArrowRight className="w-3 h-3" /> Superseded by {n.superseded_by}
                      </div>
                    )}
                    <p className="mt-1 text-[11px] text-slate-400 line-clamp-2">{n.snippet}</p>
                    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                      {n.tags.map((t) => (
                        <span
                          key={t}
                          className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-800/90 text-slate-400"
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                  </button>
                ))}
          </div>
        </div>

        {/* Note Preview Pane */}
        <div className="xl:col-span-2 rounded-xl bg-[#111623] border border-slate-800/80 overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-800 text-xs font-mono text-slate-300 truncate">
            {previewPath ?? "Select a journal or memory note to inspect"}
          </div>
          <pre className="flex-1 p-4 bg-[#0a0d14] text-[11px] font-mono text-slate-300 whitespace-pre-wrap overflow-y-auto max-h-[420px]">
            {previewPath
              ? previewContent
              : "Click any scoped journal entry or structured memory note on the left to inspect its full YAML frontmatter and Markdown content."}
          </pre>
        </div>
      </div>
    </div>
  );
}
