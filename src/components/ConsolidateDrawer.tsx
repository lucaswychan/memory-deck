import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DreamBrief, DreamHunk, ToastAction } from "../types";

interface ConsolidateDrawerProps {
  onClose: () => void;
  onOpenVaultPath: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, action?: ToastAction) => void;
}

const BLOAT_LABELS: Record<string, string> = {
  exceeds_6k_embed_window: "Over 6k search window",
  oversized_source_card: "Oversized source card",
  larger_than_linked_sources: "Larger than linked sources",
  root_budget: "Root context budget",
};

export function ConsolidateDrawer({
  onClose,
  onOpenVaultPath,
  onRefresh,
  onNotify,
}: ConsolidateDrawerProps) {
  const [brief, setBrief] = useState<DreamBrief | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState("");
  const [expandedHunk, setExpandedHunk] = useState<string | null>(null);

  const loadBrief = useCallback(async () => {
    setLoading(true);
    try {
      const b = await api.getDreamBrief();
      setBrief(b);
      const agents = b.available_dream_agents ?? [];
      if (agents.length > 0) {
        setSelectedAgent((prev) => {
          if (prev && agents.some((a) => a.id === prev)) return prev;
          if (b.preferred_dream_agent && agents.some((a) => a.id === b.preferred_dream_agent)) {
            return b.preferred_dream_agent;
          }
          return agents[0].id;
        });
      } else {
        setSelectedAgent("");
      }
    } catch (e) {
      onNotify(`Could not load consolidation brief: ${String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadBrief();
  }, [loadBrief]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        const modals = document.querySelectorAll('[data-modal="true"]');
        if (modals.length > 1) return;
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleCopyPrompt = async () => {
    if (!brief) return;
    try {
      await navigator.clipboard.writeText(brief.dream_prompt);
      onNotify("Copied consolidation prompt to clipboard");
    } catch {
      onNotify("Clipboard copy failed");
    }
  };

  const handleApplyHunks = async (hunks: DreamHunk[], key: string) => {
    if (busyId || hunks.length === 0) return;
    setBusyId(key);
    try {
      const res = await api.applyDreamHunks(hunks);
      await onRefresh();
      await loadBrief();
      const action: ToastAction | undefined = res.backup_id
        ? {
            label: "Undo",
            onClick: () => {
              void api
                .restoreBackup(res.backup_id!)
                .then(() => onRefresh())
                .then(() => loadBrief())
                .then(() => onNotify("Restored previous notes from backup"))
                .catch((e) => onNotify(`Restore failed: ${String(e)}`));
            },
          }
        : undefined;
      if (res.applied > 0) {
        onNotify(
          `Applied ${res.applied} consolidation change${res.applied === 1 ? "" : "s"}${
            res.skipped.length > 0 ? ` (${res.skipped.length} skipped)` : ""
          }`,
          action
        );
      } else if (res.skipped.length > 0) {
        onNotify(res.skipped[0]);
      }
    } catch (e) {
      onNotify(`Apply failed: ${String(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleApplyProposal = async (proposalId: string, hunkIds?: string[]) => {
    if (busyId) return;
    setBusyId(proposalId);
    try {
      const res = await api.applyStagedProposal(proposalId, hunkIds ?? null);
      await onRefresh();
      await loadBrief();
      const action: ToastAction | undefined = res.backup_id
        ? {
            label: "Undo",
            onClick: () => {
              void api
                .restoreBackup(res.backup_id!)
                .then(() => onRefresh())
                .then(() => loadBrief())
                .then(() => onNotify("Restored previous notes from backup"))
                .catch((e) => onNotify(`Restore failed: ${String(e)}`));
            },
          }
        : undefined;
      onNotify(
        res.applied > 0
          ? `Applied ${res.applied} staged change${res.applied === 1 ? "" : "s"}`
          : res.skipped[0] || "No changes applied",
        action
      );
    } catch (e) {
      onNotify(`Could not apply proposal: ${String(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDismissProposal = async (proposalId: string) => {
    setBusyId(proposalId);
    try {
      await api.dismissStagedProposal(proposalId);
      await onRefresh();
      await loadBrief();
      onNotify("Dismissed staged proposal");
    } catch (e) {
      onNotify(`Could not dismiss proposal: ${String(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSelectAgent = async (agentId: string) => {
    setSelectedAgent(agentId);
    try {
      await api.setDreamAgent(agentId);
      await onRefresh();
    } catch {
      // ignore non-critical preference save error
    }
  };

  const handleDraftWithAgent = async () => {
    if (drafting || !selectedAgent) return;
    setDrafting(true);
    const label =
      brief?.available_dream_agents?.find((a) => a.id === selectedAgent)?.label ?? selectedAgent;
    try {
      const prop = await api.draftDreamWithAgent(selectedAgent);
      await onRefresh();
      await loadBrief();
      if (prop.hunks.length > 0) {
        onNotify(
          `${label} staged ${prop.hunks.length} draft change${prop.hunks.length === 1 ? "" : "s"} for review`
        );
      } else {
        onNotify(`${label}: ${prop.summary || "No edits needed"}`);
      }
    } catch (e) {
      onNotify(String(e));
    } finally {
      setDrafting(false);
    }
  };

  const isClean =
    brief &&
    brief.pending_proposals.length === 0 &&
    brief.auto_link_fixes.length === 0 &&
    brief.high_drift_notes.length === 0 &&
    brief.duplicate_pairs.length === 0 &&
    brief.bloated_notes.length === 0 &&
    brief.cold_memory_pointers.length === 0;

  return (
    <div
      data-modal="true"
      onClick={onClose}
      className="glass-modal-veil fixed inset-0 z-40 p-2.5 flex justify-end"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-drawer-in glass-drawer glass-bevel w-full max-w-xl h-full rounded-2xl overflow-hidden flex flex-col"
      >
        <div
          className="px-6 pt-8 pb-3.5 border-b flex items-start justify-between gap-3"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
              Consolidate memory
            </h2>
            <p className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
              {brief?.last_run_at
                ? `Last check: ${brief.last_run_at.slice(0, 16).replace("T", " ")} HKT`
                : "Deterministic link repair, drift alerts, and staged review"}
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void loadBrief()}
              disabled={loading}
              title="Refresh check"
              className="p-1.5 rounded-md btn-ghost cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="p-1.5 rounded-md btn-ghost cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Quiet Action Strip — Choose any installed CLI agent or local Ollama model */}
        {brief && (() => {
          const agents = brief.available_dream_agents ?? [];
          const activeAgent = agents.find((a) => a.id === selectedAgent) ?? agents[0] ?? null;
          return (
            <div
              className="px-6 py-3 border-b space-y-2 text-xs"
              style={{ borderColor: "var(--hairline)", backgroundColor: "var(--canvas)" }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                {agents.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <label
                      htmlFor="dream-agent-select"
                      className="text-[11px] font-medium shrink-0"
                      style={{ color: "var(--ink-3)" }}
                    >
                      Dream agent
                    </label>
                    <select
                      id="dream-agent-select"
                      value={activeAgent?.id ?? ""}
                      onChange={(e) => void handleSelectAgent(e.target.value)}
                      disabled={drafting}
                      className="h-7 px-2 rounded-md border text-[11.5px] font-medium cursor-pointer"
                      style={{
                        backgroundColor: "var(--surface)",
                        borderColor: "var(--hairline-strong)",
                        color: "var(--ink)",
                      }}
                    >
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleDraftWithAgent()}
                      disabled={drafting || !activeAgent}
                      className="h-7 px-2.5 rounded-md btn-primary font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{drafting ? "Drafting…" : "Draft review"}</span>
                    </button>
                  </div>
                ) : (
                  <span className="text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                    No local CLI or Ollama chat model detected. Copy the prompt into any chat app.
                  </span>
                )}

                <button
                  type="button"
                  onClick={handleCopyPrompt}
                  className="h-7 px-2.5 rounded-md btn-subtle font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  <span>Copy Dream prompt</span>
                </button>
              </div>
              {activeAgent && (
                <div className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                  {activeAgent.detail} · Stages diffs for approval without editing files directly.
                </div>
              )}
            </div>
          );
        })()}

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6 text-xs">
          {loading && !brief ? (
            <div className="py-10 text-center" style={{ color: "var(--ink-3)" }}>
              Scanning shared memory…
            </div>
          ) : !brief ? (
            <div className="py-10 text-center" style={{ color: "var(--ink-3)" }}>
              Could not load consolidation brief.
            </div>
          ) : (
            <>
              {isClean && (
                <div
                  className="p-4 rounded-xl border flex items-center gap-3"
                  style={{ backgroundColor: "var(--canvas)", borderColor: "var(--hairline)" }}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: "var(--ok)" }} />
                  <div>
                    <div className="font-medium" style={{ color: "var(--ink)" }}>
                      Shared memory is clean and compact
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                      No auto fixable broken links, high drift notes, or oversized files detected.
                    </div>
                  </div>
                </div>
              )}

              {/* Staged Proposals awaiting explicit user approval */}
              {brief.pending_proposals.length > 0 && (
                <section className="space-y-2.5">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Staged proposals ({brief.pending_proposals.length})
                  </div>
                  {brief.pending_proposals.map((prop) => (
                    <div
                      key={prop.id}
                      className="rounded-xl border p-3.5 space-y-2.5"
                      style={{ backgroundColor: "var(--canvas)", borderColor: "var(--hairline)" }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium" style={{ color: "var(--ink)" }}>
                            {prop.summary}
                          </div>
                          <div className="text-[11px] font-mono mt-0.5" style={{ color: "var(--ink-3)" }}>
                            {prop.generator} · {prop.created_at_hkt.slice(0, 16).replace("T", " ")}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busyId === prop.id}
                            onClick={() => void handleDismissProposal(prop.id)}
                            title="Dismiss proposal"
                            className="h-7 px-2 rounded-md btn-ghost cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busyId === prop.id}
                            onClick={() => void handleApplyProposal(prop.id)}
                            className="h-7 px-2.5 rounded-md btn-primary font-medium cursor-pointer disabled:opacity-50"
                          >
                            {busyId === prop.id ? "Applying…" : "Apply all"}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        {prop.hunks.map((h) => {
                          const expKey = `${prop.id}:${h.id}`;
                          const isOpen = expandedHunk === expKey;
                          return (
                            <div
                              key={h.id}
                              className="rounded-lg border p-2.5 space-y-1.5"
                              style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => setExpandedHunk(isOpen ? null : expKey)}
                                  className="min-w-0 text-left cursor-pointer"
                                >
                                  <div className="font-mono text-[11px] truncate" style={{ color: "var(--ink)" }}>
                                    {h.rel_path}
                                  </div>
                                  <div className="text-[11px] mt-0.5" style={{ color: "var(--ink-2)" }}>
                                    {h.rationale}
                                  </div>
                                </button>
                                <button
                                  type="button"
                                  disabled={busyId === prop.id}
                                  onClick={() => void handleApplyProposal(prop.id, [h.id])}
                                  className="h-6 px-2 rounded-md btn-subtle text-[11px] font-medium shrink-0 cursor-pointer"
                                >
                                  Apply
                                </button>
                              </div>
                              {isOpen && (
                                <pre
                                  className="max-h-40 overflow-auto p-2 rounded text-[10.5px] font-mono whitespace-pre-wrap break-words"
                                  style={{ backgroundColor: "var(--canvas)", color: "var(--ink-2)" }}
                                >
                                  {h.proposed_content}
                                </pre>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {/* Deterministic One-Click Link Repairs */}
              {brief.auto_link_fixes.length > 0 && (
                <section className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                      One click link repairs ({brief.auto_link_fixes.length})
                    </span>
                    <button
                      type="button"
                      disabled={busyId === "auto-links"}
                      onClick={() => void handleApplyHunks(brief.auto_link_fixes, "auto-links")}
                      className="h-6 px-2.5 rounded-md btn-primary text-[11px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {busyId === "auto-links" ? "Applying…" : "Fix all links"}
                    </button>
                  </div>
                  <div
                    className="rounded-xl border divide-y"
                    style={{ borderColor: "var(--hairline)", backgroundColor: "var(--canvas)" }}
                  >
                    {brief.auto_link_fixes.map((h) => (
                      <div key={h.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-mono text-[11px] truncate" style={{ color: "var(--ink)" }}>
                            {h.rel_path}
                          </div>
                          <div className="text-[11px] mt-0.5 truncate" style={{ color: "var(--ink-2)" }}>
                            {h.rationale}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyId === h.id}
                          onClick={() => void handleApplyHunks([h], h.id)}
                          className="h-6 px-2 rounded-md btn-subtle text-[11px] font-medium shrink-0 cursor-pointer"
                        >
                          Fix
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* High-Drift ("Mt. Moon") Notes */}
              {brief.high_drift_notes.length > 0 && (
                <section className="space-y-2">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    High drift notes to verify ({brief.high_drift_notes.length})
                  </div>
                  <div
                    className="rounded-xl border divide-y"
                    style={{ borderColor: "var(--hairline)", backgroundColor: "var(--canvas)" }}
                  >
                    {brief.high_drift_notes.map((h) => (
                      <button
                        key={h.rel_path}
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenVaultPath(h.rel_path);
                        }}
                        className="row-interactive w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate" style={{ color: "var(--ink)" }}>
                            {h.title}
                          </div>
                          <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: "var(--ink-3)" }}>
                            {h.rel_path} · Read {h.read_count}× · {h.age_days}d old
                          </div>
                        </div>
                        <span
                          className="px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0"
                          style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                        >
                          {h.reason === "frequently_read_hypothesis" ? "Hypothesis" : "Stale"}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Semantic Duplicate Pairs */}
              {brief.duplicate_pairs.length > 0 && (
                <section className="space-y-2">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Near duplicate notes ({brief.duplicate_pairs.length})
                  </div>
                  <div
                    className="rounded-xl border divide-y"
                    style={{ borderColor: "var(--hairline)", backgroundColor: "var(--canvas)" }}
                  >
                    {brief.duplicate_pairs.map((p) => (
                      <div key={`${p.path_a}:${p.path_b}`} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenVaultPath(p.path_a);
                            }}
                            className="block font-mono text-[11px] truncate hover:underline cursor-pointer"
                            style={{ color: "var(--accent)" }}
                          >
                            {p.path_a}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenVaultPath(p.path_b);
                            }}
                            className="block font-mono text-[11px] truncate hover:underline cursor-pointer"
                            style={{ color: "var(--accent)" }}
                          >
                            {p.path_b}
                          </button>
                        </div>
                        <span className="text-[11px] font-mono tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                          {Math.round(p.similarity * 100)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Oversized / Borges Bloat Notes */}
              {brief.bloated_notes.length > 0 && (
                <section className="space-y-2">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Oversized notes ({brief.bloated_notes.length})
                  </div>
                  <div
                    className="rounded-xl border divide-y"
                    style={{ borderColor: "var(--hairline)", backgroundColor: "var(--canvas)" }}
                  >
                    {brief.bloated_notes.map((b) => (
                      <button
                        key={b.rel_path}
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenVaultPath(b.rel_path);
                        }}
                        className="row-interactive w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-[11px] truncate" style={{ color: "var(--ink)" }}>
                            {b.rel_path}
                          </div>
                          <div className="text-[11px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                            {BLOAT_LABELS[b.reason] ?? b.reason}
                          </div>
                        </div>
                        <span className="text-[11px] font-mono tabular shrink-0" style={{ color: "var(--warn)" }}>
                          {b.char_count.toLocaleString()} chars
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Cold MEMORY.md Pointers */}
              {brief.cold_memory_pointers.length > 0 && (
                <section className="space-y-2">
                  <div className="text-[11px] font-medium flex items-center gap-1.5" style={{ color: "var(--ink-3)" }}>
                    <AlertTriangle className="w-3 h-3" style={{ color: "var(--warn)" }} />
                    <span>Unused MEMORY.md pointers ({brief.cold_memory_pointers.length})</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {brief.cold_memory_pointers.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenVaultPath(p);
                        }}
                        className="px-2 py-1 rounded-md btn-subtle font-mono text-[11px] cursor-pointer"
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Recent Unconsolidated Journals */}
              {brief.unconsolidated_journals.length > 0 && (
                <section className="space-y-2">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Recent session logs ({brief.unconsolidated_journals.length})
                  </div>
                  <div className="space-y-1">
                    {brief.unconsolidated_journals.map((j) => (
                      <button
                        key={j}
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenVaultPath(j);
                        }}
                        className="row-interactive w-full text-left px-2.5 py-1.5 rounded-md font-mono text-[11px] truncate cursor-pointer"
                        style={{ color: "var(--ink-2)" }}
                      >
                        {j}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
