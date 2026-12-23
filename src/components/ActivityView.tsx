import React, { useState } from "react";
import { Plus, Unlock } from "lucide-react";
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
      setPreviewContent(`Could not read ${relPath}: ${String(e)}`);
    }
  };

  const handleRelease = async (taskId: string, deleteFile: boolean) => {
    try {
      await api.releaseClaim(taskId, deleteFile);
      await onRefresh();
      onNotify(deleteFile ? `Removed lock ${taskId}` : `Released lock ${taskId}`);
    } catch (e) {
      onNotify(`Could not release lock: ${String(e)}`);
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
      onNotify(`Locked task ${newTaskId.trim()}`);
    } catch (err) {
      onNotify(`Could not lock task: ${String(err)}`);
    }
  };

  const filteredNotes = snapshot.memory_notes.filter((n) =>
    statusFilter === "all" ? true : n.status === statusFilter
  );

  const inputStyle = {
    backgroundColor: "var(--surface)",
    borderColor: "var(--hairline)",
    color: "var(--ink)",
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold" style={{ color: "var(--ink)" }}>
            Activity & locks
          </h1>
          <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
            Monitor file activity across machines, release stale task claims, and browse scoped session logs.
          </p>
        </div>

        <span className="inline-flex items-center gap-2 text-xs" style={{ color: "var(--ok)" }}>
          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: "var(--ok)" }} />
          Watching ~/agent_vault
        </span>
      </div>

      {liveEvents.length > 0 && (
        <div
          className="px-4 py-2.5 rounded-lg border text-xs space-y-1"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <div className="font-medium" style={{ color: "var(--ink)" }}>
            Recent file changes
          </div>
          {liveEvents.slice(0, 3).map((ev, i) => (
            <div key={i} className="flex justify-between font-mono text-[11px]" style={{ color: "var(--ink-2)" }}>
              <span className="truncate">{ev.paths.join(", ")}</span>
              <span className="tabular shrink-0 ml-3" style={{ color: "var(--ink-3)" }}>
                {ev.timestamp.slice(11, 19)}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Atomic Task Claims */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold" style={{ color: "var(--ink)" }}>
            Atomic task claims
          </h2>
          <button
            onClick={() => setShowNewClaim((v) => !v)}
            className="h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            style={inputStyle}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New lock</span>
          </button>
        </div>

        {showNewClaim && (
          <form
            onSubmit={handleCreateClaim}
            className="p-3.5 rounded-lg border grid grid-cols-1 md:grid-cols-4 gap-2.5 text-xs"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            <input
              value={newTaskId}
              onChange={(e) => setNewTaskId(e.target.value)}
              placeholder="task-slug"
              className="h-8 px-2.5 rounded-md border font-mono"
              style={inputStyle}
            />
            <select
              value={newAgent}
              onChange={(e) => setNewAgent(e.target.value)}
              className="h-8 px-2 rounded-md border"
              style={inputStyle}
            >
              {snapshot.manifest.agents.map((a) => (
                <option key={a.id} value={a.id}>{a.display_name}</option>
              ))}
            </select>
            <input
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              placeholder="branch"
              className="h-8 px-2.5 rounded-md border font-mono"
              style={inputStyle}
            />
            <button
              type="submit"
              className="h-8 px-3 rounded-md text-xs font-medium text-white cursor-pointer"
              style={{ backgroundColor: "var(--accent)" }}
            >
              Lock task
            </button>
            <input
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Scope or notes (optional)"
              className="md:col-span-4 h-8 px-2.5 rounded-md border"
              style={inputStyle}
            />
          </form>
        )}

        <div
          className="rounded-lg border divide-y overflow-hidden"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          {snapshot.claims.length === 0 ? (
            <div className="p-4 text-xs" style={{ color: "var(--ink-3)" }}>
              No task claims in 04_progress/claims/.
            </div>
          ) : (
            snapshot.claims.map((claim) => {
              const active = claim.status === "in_progress";
              return (
                <div
                  key={claim.task_id}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                  style={{ borderColor: "var(--hairline)" }}
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold" style={{ color: "var(--ink)" }}>
                        {claim.task_id}
                      </span>
                      <span
                        className="text-[11px] font-medium"
                        style={{ color: active ? "var(--warn)" : "var(--ok)" }}
                      >
                        {claim.status}
                      </span>
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--ink-2)" }}>
                      {claim.claimed_by_agent} on {claim.claimed_on_machine}, branch{" "}
                      <span className="font-mono">{claim.branch}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {active && (
                      <button
                        onClick={() => handleRelease(claim.task_id, false)}
                        className="h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          backgroundColor: "var(--surface-subtle)",
                          borderColor: "var(--hairline)",
                          color: "var(--ink)",
                        }}
                      >
                        <Unlock className="w-3 h-3" />
                        <span>Release lock</span>
                      </button>
                    )}
                    <button
                      onClick={() => handleRelease(claim.task_id, true)}
                      className="text-xs cursor-pointer hover:underline"
                      style={{ color: "var(--ink-3)" }}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Journals & Memory Ledger */}
      <div
        className="rounded-lg border overflow-hidden grid grid-cols-1 xl:grid-cols-12"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div
          className="xl:col-span-7 border-b xl:border-b-0 xl:border-r"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div
            className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
            style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)" }}
          >
            <div className="flex items-center gap-1 text-xs">
              <button
                onClick={() => setFeedTab("journals")}
                className="h-7 px-2.5 rounded-md font-medium cursor-pointer"
                style={{
                  backgroundColor: feedTab === "journals" ? "var(--surface)" : "transparent",
                  color: feedTab === "journals" ? "var(--ink)" : "var(--ink-2)",
                  border: feedTab === "journals" ? "1px solid var(--hairline)" : "1px solid transparent",
                }}
              >
                Session journals ({snapshot.journals.length})
              </button>
              <button
                onClick={() => setFeedTab("memory")}
                className="h-7 px-2.5 rounded-md font-medium cursor-pointer"
                style={{
                  backgroundColor: feedTab === "memory" ? "var(--surface)" : "transparent",
                  color: feedTab === "memory" ? "var(--ink)" : "var(--ink-2)",
                  border: feedTab === "memory" ? "1px solid var(--hairline)" : "1px solid transparent",
                }}
              >
                Memory notes ({snapshot.memory_notes.length})
              </button>
            </div>

            {feedTab === "memory" && (
              <div className="flex items-center gap-1 text-xs">
                {(["all", "active", "superseded"] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    className="px-2 py-0.5 rounded capitalize cursor-pointer"
                    style={{
                      backgroundColor: statusFilter === st ? "var(--accent-soft)" : "transparent",
                      color: statusFilter === st ? "var(--accent)" : "var(--ink-3)",
                    }}
                  >
                    {st}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="divide-y max-h-[420px] overflow-y-auto" style={{ borderColor: "var(--hairline)" }}>
            {feedTab === "journals"
              ? snapshot.journals.map((j) => (
                  <button
                    key={j.rel_path}
                    onClick={() => openPreview(j.rel_path)}
                    className="w-full text-left px-4 py-3 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: previewPath === j.rel_path ? "var(--accent-soft)" : "transparent",
                      borderColor: "var(--hairline)",
                    }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold truncate" style={{ color: "var(--ink)" }}>
                        {j.title}
                      </span>
                      <span className="text-[11px] tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                        {j.modified_at.slice(0, 16).replace("T", " ")}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: "var(--ink-3)" }}>
                      {j.agent_id} on {j.hostname}
                    </div>
                    <p className="mt-1 text-xs line-clamp-2 max-w-[72ch]" style={{ color: "var(--ink-2)" }}>
                      {j.snippet}
                    </p>
                  </button>
                ))
              : filteredNotes.map((n) => (
                  <button
                    key={n.rel_path}
                    onClick={() => openPreview(n.rel_path)}
                    className="w-full text-left px-4 py-3 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: previewPath === n.rel_path ? "var(--accent-soft)" : "transparent",
                      borderColor: "var(--hairline)",
                    }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`text-xs font-semibold truncate ${n.status === "superseded" ? "line-through opacity-65" : ""}`}
                        style={{ color: "var(--ink)" }}
                      >
                        {n.title}
                      </span>
                      <span
                        className="text-[11px] shrink-0"
                        style={{ color: n.status === "superseded" ? "var(--ink-3)" : "var(--ok)" }}
                      >
                        {n.note_type}, {n.status}
                      </span>
                    </div>
                    {n.superseded_by && (
                      <div className="mt-0.5 text-[11px]" style={{ color: "var(--warn)" }}>
                        Replaced by {n.superseded_by}
                      </div>
                    )}
                    <p className="mt-1 text-xs line-clamp-2 max-w-[72ch]" style={{ color: "var(--ink-2)" }}>
                      {n.snippet}
                    </p>
                  </button>
                ))}
          </div>
        </div>

        {/* Preview Pane */}
        <div className="xl:col-span-5 flex flex-col" style={{ backgroundColor: "var(--surface-subtle)" }}>
          <div
            className="px-4 py-2.5 border-b text-xs font-mono truncate"
            style={{ borderColor: "var(--hairline)", color: "var(--ink-2)" }}
          >
            {previewPath ?? "Select an item to read"}
          </div>
          <pre
            className="flex-1 p-4 text-[11px] font-mono whitespace-pre-wrap overflow-y-auto max-h-[420px]"
            style={{ color: "var(--ink)" }}
          >
            {previewPath ? previewContent : "Select a journal entry or memory note to read its Markdown source."}
          </pre>
        </div>
      </div>
    </div>
  );
}
