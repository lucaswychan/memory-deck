import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Copy, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { MarkdownView, splitFrontmatter } from "../components/MarkdownView";
import type { MobileNotePayload } from "./mobileTypes";
import { useEdgeSwipeBack } from "./useEdgeSwipeBack";

interface NoteReaderSheetProps {
  note: MobileNotePayload | null;
  loading: boolean;
  backLabel: string;
  hasPreviousNote?: boolean;
  onBack: () => void;
  onSwipeProgress?: (progress: number) => void;
  onRefresh: () => void;
  onOpenWikilink: (target: string) => void;
  onEdit: (note: MobileNotePayload) => void;
  onDelete: (relPath: string) => Promise<void>;
  onCopyCitation: (relPath: string) => void;
}

const CORE_LABELS: Record<string, string> = {
  "MEMORY.md": "Memory",
  "USER.md": "Profile",
  "AGENTS.md": "Rules",
  "04_progress/active_context.md": "Focus",
};

function formatHktTime(unixSec: number): string {
  if (!unixSec) return "";
  try {
    return (
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Hong_Kong",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(unixSec * 1000)) + " HKT"
    );
  } catch {
    return "";
  }
}

export function NoteReaderSheet({
  note,
  loading,
  backLabel,
  hasPreviousNote = false,
  onBack,
  onSwipeProgress,
  onRefresh,
  onOpenWikilink,
  onEdit,
  onDelete,
  onCopyCitation,
}: NoteReaderSheetProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

  const swipe = useEdgeSwipeBack(sheetRef, {
    enabled: !deleting,
    edgeWidth: 44,
    commitRatio: 0.28,
    commitVelocity: 0.42,
    onProgress: onSwipeProgress,
    onCommit: onBack,
  });

  useEffect(() => {
    setConfirmDelete(false);
    setDeleting(false);
  }, [note?.rel_path]);

  const canDelete = Boolean(
    note?.writable &&
      ((note.rel_path.startsWith("02_memory/") && !note.rel_path.startsWith("02_memory/templates/")) ||
        note.rel_path.startsWith("06_sources/"))
  );

  const parsed = useMemo(() => splitFrontmatter(note?.content ?? ""), [note?.content]);

  const title = useMemo(() => {
    if (parsed.meta.title) return parsed.meta.title;
    if (note?.rel_path && CORE_LABELS[note.rel_path]) return CORE_LABELS[note.rel_path];
    const heading = parsed.body.match(/^#\s+(.+)$/m);
    if (heading) return heading[1].trim();
    return note?.rel_path.split("/").pop()?.replace(/\.md$/i, "") ?? "Note";
  }, [parsed, note?.rel_path]);

  // Avoid rendering the exact same H1 twice when YAML title matches leading Markdown `# Heading`
  const displayBody = useMemo(() => {
    const trimmed = parsed.body.trimStart();
    const m = trimmed.match(/^#\s+([^\n]+)(?:\r?\n|$)/);
    if (m && m[1].trim().toLowerCase() === title.trim().toLowerCase()) {
      return trimmed.slice(m[0].length).trimStart();
    }
    return parsed.body;
  }, [parsed.body, title]);

  const noteType =
    parsed.meta.type ||
    (note?.rel_path.startsWith("03_skills/")
      ? "skill"
      : note?.rel_path.startsWith("06_sources/")
      ? "source"
      : note?.rel_path && CORE_LABELS[note.rel_path]
      ? "pinned"
      : "note");
  const status = parsed.meta.status || "active";

  const dotColor =
    noteType === "decision"
      ? "var(--accent)"
      : noteType === "source"
      ? "var(--accent-sources)"
      : noteType === "fact" || noteType === "skill"
      ? "var(--ok)"
      : noteType === "lesson"
      ? "var(--warn)"
      : "var(--ink-3)";

  const isMoving = swipe.dragging || swipe.exiting || swipe.dragX > 0;

  return (
    <>
      {/* Underlying previous-note layer preview when popping a multi-hop wikilink stack */}
      {hasPreviousNote && isMoving && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 flex items-center pl-5 pointer-events-none"
          style={{
            backgroundColor: "var(--surface)",
            transform: `translate3d(${(-20 * (1 - swipe.progress)).toFixed(2)}%, 0, 0)`,
            transition: swipe.dragging ? "none" : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <div
            className="glass-pill px-3.5 py-2 rounded-full inline-flex items-center gap-1.5 text-[13.5px] font-medium"
            style={{
              color: "var(--accent)",
              opacity: Math.min(1, 0.35 + swipe.progress * 0.9),
            }}
          >
            <ChevronLeft className="w-4 h-4" strokeWidth={2.2} />
            <span className="truncate max-w-[200px]">{backLabel}</span>
          </div>
        </div>
      )}

      <div
        ref={sheetRef}
        className={`${!isMoving ? "animate-mobile-slide-in" : ""} fixed inset-0 z-40 flex flex-col`}
        style={{
          backgroundColor: "var(--surface)",
          color: "var(--ink)",
          transform: isMoving ? `translate3d(${swipe.dragX.toFixed(1)}px, 0, 0)` : undefined,
          transition: swipe.dragging
            ? "none"
            : isMoving
            ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)"
            : undefined,
          boxShadow: isMoving
            ? `-14px 0 38px rgba(0, 0, 0, ${(0.22 * (1 - swipe.progress * 0.7)).toFixed(3)})`
            : undefined,
          willChange: isMoving ? "transform" : undefined,
        }}
      >
        {/* Crisp Solid Top Navigation Bar (zero translucent blur smudging on iOS) */}
        <header
          className="shrink-0 border-b flex items-center justify-between px-2 pb-2"
          style={{
            paddingTop: "calc(env(safe-area-inset-top, 0px) + 6px)",
            backgroundColor: "var(--surface)",
            borderColor: "var(--hairline)",
          }}
        >
          <button
            type="button"
            onClick={swipe.triggerExit}
            className="mobile-press min-h-[42px] px-2 inline-flex items-center gap-0.5 text-[15.5px] font-medium cursor-pointer max-w-[48%]"
            style={{ color: "var(--accent)" }}
          >
            <ChevronLeft className="w-5 h-5 shrink-0" strokeWidth={2.2} />
            <span className="truncate">{backLabel}</span>
          </button>

        <div className="flex items-center gap-0.5 pr-1">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh note"
            className="mobile-press w-10 h-10 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
            style={{ color: "var(--ink-2)" }}
          >
            <RefreshCw className={`w-[17px] h-[17px] ${loading ? "animate-spin" : ""}`} strokeWidth={1.9} />
          </button>
          {note && (
            <button
              type="button"
              onClick={() => onCopyCitation(note.rel_path)}
              aria-label="Copy note link"
              className="mobile-press w-10 h-10 rounded-full inline-flex items-center justify-center cursor-pointer"
              style={{ color: "var(--ink-2)" }}
            >
              <Copy className="w-[17px] h-[17px]" strokeWidth={1.85} />
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              onClick={() => setConfirmDelete((v) => !v)}
              aria-label="Delete note"
              className="mobile-press w-10 h-10 rounded-full inline-flex items-center justify-center cursor-pointer"
              style={{ color: "var(--err)" }}
            >
              <Trash2 className="w-[17px] h-[17px]" strokeWidth={1.85} />
            </button>
          )}
          {note?.writable && (
            <button
              type="button"
              onClick={() => onEdit(note)}
              aria-label="Edit note"
              className="mobile-press min-h-[40px] pl-2.5 pr-3 rounded-full inline-flex items-center gap-1.5 text-[14.5px] font-medium cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <Pencil className="w-3.5 h-3.5" strokeWidth={2} />
              <span>Edit</span>
            </button>
          )}
        </div>
      </header>

      {confirmDelete && note && canDelete && (
        <div
          className="shrink-0 px-4 py-2.5 border-b flex items-center justify-between gap-3 text-[13px]"
          style={{ backgroundColor: "var(--err-soft)", borderColor: "var(--hairline)" }}
        >
          <span className="font-medium" style={{ color: "var(--err)" }}>
            Delete this note? Backup saved automatically.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
              className="mobile-press h-8 px-3 rounded-lg btn-subtle text-[13px] font-medium cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={async () => {
                setDeleting(true);
                try {
                  await onDelete(note.rel_path);
                } finally {
                  setDeleting(false);
                }
              }}
              className="mobile-press h-8 px-3 rounded-lg text-[13px] font-semibold text-white cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: "var(--err-solid)" }}
            >
              {deleting ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      )}

      {/* Editorial Scrollable Reader Body */}
      <div
        className="flex-1 mobile-scroll px-5 pt-5"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 40px)" }}
      >
        {loading && !note ? (
          <div className="py-12 text-center text-[14px]" style={{ color: "var(--ink-3)" }}>
            Loading note…
          </div>
        ) : !note ? (
          <div className="py-12 text-center text-[14px]" style={{ color: "var(--ink-3)" }}>
            Note unavailable.
          </div>
        ) : (
          <article className="max-w-[640px] mx-auto space-y-4">
            {/* Compact Metadata Header */}
            <div className="space-y-2.5 pb-4 border-b" style={{ borderColor: "var(--hairline)" }}>
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]" style={{ color: "var(--ink-3)" }}>
                <span className="inline-flex items-center gap-1.5 font-medium capitalize" style={{ color: "var(--ink-2)" }}>
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: dotColor }} />
                  {noteType}
                </span>
                {status === "superseded" && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                    style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                  >
                    Superseded
                  </span>
                )}
                {parsed.meta.confidence === "confirmed" && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                    style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
                  >
                    Confirmed
                  </span>
                )}
                {parsed.meta.confidence === "hypothesis" && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                    style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                  >
                    Hypothesis
                  </span>
                )}
                {note.mtime_unix > 0 && (
                  <>
                    <span>·</span>
                    <span className="tabular">{formatHktTime(note.mtime_unix)}</span>
                  </>
                )}
              </div>

              <h1
                className="text-[23px] font-semibold tracking-[-0.025em] leading-[1.24]"
                style={{ color: "var(--ink)" }}
              >
                {title}
              </h1>

              {noteType === "skill" && parsed.meta.description && (
                <p className="text-[13.5px] leading-[1.48]" style={{ color: "var(--ink-2)" }}>
                  {parsed.meta.description}
                </p>
              )}

              {parsed.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {parsed.tags.map((t) => (
                    <span
                      key={t}
                      className="px-2.5 py-0.5 rounded-full text-[11.5px] font-mono"
                      style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
                    >
                      #{t}
                    </span>
                  ))}
                </div>
              )}

              {parsed.meta.evidence && (
                <div
                  className="text-[12px] leading-snug px-3 py-2 rounded-xl"
                  style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
                >
                  <span className="font-medium" style={{ color: "var(--ink)" }}>
                    Verified:{" "}
                  </span>
                  {parsed.meta.evidence}
                </div>
              )}

              {status === "superseded" && parsed.meta.superseded_by && (
                <div
                  className="mt-2 px-3.5 py-2.5 rounded-xl text-[13px]"
                  style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                >
                  Superseded by{" "}
                  <button
                    type="button"
                    onClick={() => onOpenWikilink(parsed.meta.superseded_by)}
                    className="font-mono font-semibold underline cursor-pointer"
                  >
                    {parsed.meta.superseded_by}
                  </button>
                </div>
              )}
            </div>

            {/* Rendered Markdown with clickable note links */}
            <div className="select-text break-words [overflow-wrap:anywhere]">
              <MarkdownView
                content={displayBody}
                onOpenWikilink={onOpenWikilink}
                className="text-[15.5px] leading-[1.68] max-w-none"
              />
            </div>

            {/* Incoming & Outgoing Backlinks Footer */}
            {(note.backlinks.incoming.length > 0 || note.backlinks.outgoing.length > 0) && (
              <section
                className="mt-8 pt-4 border-t space-y-3"
                style={{ borderColor: "var(--hairline)" }}
              >
                {note.backlinks.incoming.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[12.5px] font-medium" style={{ color: "var(--ink-3)" }}>
                      Linked from ({note.backlinks.incoming.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {note.backlinks.incoming.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => onOpenWikilink(p)}
                          className="mobile-press min-h-[34px] px-2.5 py-1 rounded-lg font-mono text-[12px] cursor-pointer"
                          style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                        >
                          {p.split("/").pop()?.replace(/\.md$/i, "") ?? p}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {note.backlinks.outgoing.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[12.5px] font-medium" style={{ color: "var(--ink-3)" }}>
                      Links to ({note.backlinks.outgoing.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {note.backlinks.outgoing.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => onOpenWikilink(p)}
                          className="mobile-press min-h-[34px] px-2.5 py-1 rounded-lg font-mono text-[12px] cursor-pointer"
                          style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
                        >
                          {p.split("/").pop()?.replace(/\.md$/i, "") ?? p}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}
          </article>
        )}
      </div>
      </div>
    </>
  );
}
