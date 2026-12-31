import React, { useEffect, useMemo, useRef, useState } from "react";
import { Code2, Link2, Search, X } from "lucide-react";
import { MarkdownView } from "../components/MarkdownView";
import { LiquidGlassTrack } from "../components/LiquidGlassTrack";
import type {
  MobileNotePayload,
  MobileNoteSummary,
  MobileSaveOutcome,
  MobileSaveRequest,
} from "./mobileTypes";
import { applyStructuredFrontmatterEdits, parseEditableNote } from "./frontmatterUtils";
import { useEdgeSwipeBack } from "./useEdgeSwipeBack";

interface CaptureSheetProps {
  defaultKind: "fact" | "decision" | "lesson" | "source";
  editingNote: MobileNotePayload | null;
  availableNotes?: MobileNoteSummary[];
  onClose: () => void;
  onSave: (req: MobileSaveRequest) => Promise<MobileSaveOutcome>;
}

const KINDS: Array<{ id: "fact" | "decision" | "lesson" | "source"; label: string }> = [
  { id: "fact", label: "Fact" },
  { id: "decision", label: "Decision" },
  { id: "lesson", label: "Lesson" },
  { id: "source", label: "Source" },
];

export function CaptureSheet({
  defaultKind,
  editingNote,
  availableNotes = [],
  onClose,
  onSave,
}: CaptureSheetProps) {
  const isEdit = Boolean(editingNote);
  const parsedEdit = useMemo(
    () => (editingNote ? parseEditableNote(editingNote.content) : null),
    [editingNote]
  );
  const canStructuredEdit = Boolean(isEdit && parsedEdit?.hasFrontmatter);
  const isMemoryPath = Boolean(editingNote?.rel_path.startsWith("02_memory/"));

  const [kind, setKind] = useState<"fact" | "decision" | "lesson" | "source">(defaultKind);
  const [title, setTitle] = useState(parsedEdit?.title ?? "");
  const [tags, setTags] = useState(
    isEdit ? (parsedEdit?.tags ?? []).join(", ") : defaultKind === "source" ? "reading" : ""
  );
  const [statusVal, setStatusVal] = useState<string>(parsedEdit?.status ?? "active");
  const [confidenceVal, setConfidenceVal] = useState<string>(
    isEdit ? parsedEdit?.confidence ?? "" : ""
  );
  const [body, setBody] = useState(
    isEdit ? (canStructuredEdit ? parsedEdit?.body ?? "" : editingNote?.content ?? "") : ""
  );
  const [rawMode, setRawMode] = useState(false);
  const [rawBase, setRawBase] = useState(editingNote?.content ?? "");
  const [rawContent, setRawContent] = useState(editingNote?.content ?? "");
  const [composerTab, setComposerTab] = useState<"write" | "preview">("write");
  const [linkPickerOpen, setLinkPickerOpen] = useState(false);
  const [linkFilter, setLinkFilter] = useState("");

  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showMacPreview, setShowMacPreview] = useState(false);
  const [conflictState, setConflictState] = useState<{
    currentHash: string;
    currentContent: string;
  } | null>(null);
  const [kbInset, setKbInset] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const buildEditedPayload = (): string => {
    if (!editingNote) return body;
    if (rawMode || !canStructuredEdit) {
      return rawMode ? rawContent : body;
    }
    const tagList = tags
      .split(",")
      .map((t) => t.trim().replace(/^#/, ""))
      .filter(Boolean);
    return applyStructuredFrontmatterEdits(rawBase || editingNote.content, {
      title: title.trim() || parsedEdit?.title || "Untitled Note",
      tags: tagList,
      status: isMemoryPath ? statusVal : undefined,
      confidence: isMemoryPath ? confidenceVal : undefined,
      body,
    });
  };

  const isDirty = isEdit
    ? editingNote
      ? rawMode
        ? rawContent !== editingNote.content
        : canStructuredEdit && parsedEdit
        ? rawBase !== editingNote.content ||
          title !== parsedEdit.title ||
          tags !== parsedEdit.tags.join(", ") ||
          statusVal !== parsedEdit.status ||
          confidenceVal !== parsedEdit.confidence ||
          body !== parsedEdit.body
        : body !== editingNote.content
      : false
    : Boolean(title.trim() || body.trim());

  const swipe = useEdgeSwipeBack(sheetRef, {
    enabled: !saving,
    edgeWidth: 44,
    commitRatio: 0.28,
    commitVelocity: 0.42,
    canCommit: () => {
      if (isDirty) {
        setConfirmDiscard(true);
        return false;
      }
      return true;
    },
    onCommit: onClose,
  });

  // Track iOS visualViewport shrink when software keyboard opens so accessory bar stays visible above keyboard
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncKb = () => {
      const hidden = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      setKbInset(hidden);
    };
    syncKb();
    vv.addEventListener("resize", syncKb);
    vv.addEventListener("scroll", syncKb);
    return () => {
      vv.removeEventListener("resize", syncKb);
      vv.removeEventListener("scroll", syncKb);
    };
  }, []);

  const toggleRawMode = () => {
    if (!editingNote || !canStructuredEdit) return;
    if (!rawMode) {
      setRawContent(buildEditedPayload());
      setRawMode(true);
    } else {
      setRawBase(rawContent);
      const reparsed = parseEditableNote(rawContent);
      if (reparsed.hasFrontmatter) {
        setTitle(reparsed.title);
        setTags(reparsed.tags.join(", "));
        setStatusVal(reparsed.status);
        setConfidenceVal(reparsed.confidence);
        setBody(reparsed.body);
      } else {
        setBody(rawContent);
      }
      setRawMode(false);
    }
  };

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const activeText = rawMode ? rawContent : body;
  const setActiveText = rawMode ? setRawContent : setBody;

  const insertSnippet = (before: string, after = "") => {
    setComposerTab("write");
    const el = textareaRef.current;
    if (!el) {
      setActiveText((prev) => prev + before + after);
      return;
    }
    const start = el.selectionStart ?? activeText.length;
    const end = el.selectionEnd ?? activeText.length;
    const selected = activeText.slice(start, end);
    const next = activeText.slice(0, start) + before + selected + after + activeText.slice(end);
    setActiveText(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + before.length + selected.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const linkCandidates = useMemo(() => {
    const q = linkFilter.trim().toLowerCase();
    return availableNotes
      .filter((n) => n.folder !== "skill" && n.rel_path !== editingNote?.rel_path)
      .filter((n) => !q || n.title.toLowerCase().includes(q) || n.rel_path.toLowerCase().includes(q))
      .slice(0, 6);
  }, [availableNotes, linkFilter, editingNote?.rel_path]);

  const submit = async (override?: {
    expectedHash?: string | null;
    onConflict?: "reject" | "preserve_both";
  }) => {
    if (saving) return;
    if (!isEdit && !title.trim() && !body.trim()) {
      setErrMsg("Add a title or note body before saving.");
      return;
    }
    setSaving(true);
    setErrMsg(null);
    setConfirmDiscard(false);
    try {
      const req: MobileSaveRequest =
        isEdit && editingNote
          ? {
              mode: "put",
              rel_path: editingNote.rel_path,
              content: buildEditedPayload(),
              expected_hash:
                override?.expectedHash !== undefined
                  ? override.expectedHash
                  : editingNote.content_hash,
              on_conflict: override?.onConflict ?? "reject",
            }
          : {
              mode: "create",
              kind,
              title: title.trim() || "Quick Note",
              body: body.trim(),
              tags: tags
                .split(",")
                .map((t) => t.trim().replace(/^#/, ""))
                .filter(Boolean),
              confidence:
                kind !== "source" && (confidenceVal === "confirmed" || confidenceVal === "hypothesis")
                  ? confidenceVal
                  : null,
            };
      const outcome = await onSave(req);
      if (!outcome.ok && outcome.conflict) {
        setConflictState({
          currentHash: outcome.current_hash ?? "",
          currentContent: outcome.current_content ?? "",
        });
        return;
      }
      onClose();
    } catch (e) {
      setErrMsg(String(e));
    } finally {
      setSaving(false);
    }
  };

  const previewMarkdown = useMemo(() => {
    if (rawMode) {
      return parseEditableNote(rawContent).body;
    }
    return body;
  }, [rawMode, rawContent, body]);

  const isSwiping = swipe.dragging || swipe.exiting || swipe.dragX > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end"
      style={{
        backgroundColor: `rgba(0, 0, 0, ${(0.36 * (1 - swipe.progress * 0.85)).toFixed(3)})`,
        paddingBottom: kbInset > 0 ? `${kbInset}px` : undefined,
        transition: swipe.dragging ? "none" : "background-color 220ms ease",
      }}
      onClick={requestClose}
    >
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        className={`${!isSwiping ? "animate-mobile-sheet-up" : ""} w-full rounded-t-[22px] flex flex-col overflow-hidden`}
        style={{
          backgroundColor: "var(--canvas)",
          color: "var(--ink)",
          maxHeight: kbInset > 0 ? `calc(100dvh - ${kbInset}px - 12px)` : "93dvh",
          transform: isSwiping ? `translate3d(${swipe.dragX.toFixed(1)}px, 0, 0)` : undefined,
          transition: swipe.dragging
            ? "none"
            : isSwiping
            ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)"
            : undefined,
          boxShadow: isSwiping ? "-14px 0 36px rgba(0, 0, 0, 0.2)" : undefined,
        }}
      >
        {/* Subtle iOS Grabber Pill */}
        <div className="pt-2 pb-0.5 flex justify-center shrink-0">
          <div
            className="w-9 h-1 rounded-full"
            style={{ backgroundColor: "var(--hairline-strong)" }}
          />
        </div>

        {/* Sheet Header with Write / Preview Toggle */}
        <div
          className="px-3.5 py-2 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: "var(--hairline)" }}
        >
          <button
            type="button"
            onClick={requestClose}
            disabled={saving}
            className="mobile-press min-h-[42px] px-1.5 text-[15px] cursor-pointer"
            style={{ color: "var(--ink-2)" }}
          >
            Cancel
          </button>

          <div
            className="h-8 p-0.5 rounded-full grid grid-cols-2 w-[156px]"
            style={{ backgroundColor: "var(--sidebar)" }}
          >
            {(["write", "preview"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setComposerTab(mode)}
                className="rounded-full text-[12.5px] font-medium capitalize cursor-pointer transition-colors"
                style={{
                  backgroundColor: composerTab === mode ? "var(--surface)" : "transparent",
                  color: composerTab === mode ? "var(--ink)" : "var(--ink-3)",
                }}
              >
                {mode}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void submit()}
            disabled={saving}
            className="mobile-press min-h-[42px] px-2 text-[15px] font-semibold cursor-pointer disabled:opacity-45"
            style={{ color: "var(--accent)" }}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>

        {/* Inline Unsaved Draft Guard */}
        {confirmDiscard && (
          <div
            className="px-4 py-2.5 border-b flex items-center justify-between gap-2 shrink-0"
            style={{ backgroundColor: "var(--warn-soft)", borderColor: "var(--hairline)" }}
          >
            <span className="text-[13px] font-medium" style={{ color: "var(--warn)" }}>
              Discard unsaved changes?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="min-h-[34px] px-2.5 rounded-lg text-[13px] font-medium cursor-pointer"
                style={{ backgroundColor: "var(--surface)", color: "var(--ink)" }}
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[34px] px-2.5 rounded-lg text-[13px] font-semibold text-white cursor-pointer"
                style={{ backgroundColor: "var(--err-solid)" }}
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Composer Body */}
        <div className="flex-1 mobile-scroll px-4 py-3.5 space-y-3">
          {composerTab === "preview" ? (
            <article
              className="rounded-[14px] border px-4 py-4 space-y-3"
              style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
            >
              {(title.trim() || parsedEdit?.title) && (
                <h2 className="text-[20px] font-semibold tracking-[-0.02em] leading-snug">
                  {title.trim() || parsedEdit?.title}
                </h2>
              )}
              {previewMarkdown.trim() ? (
                <MarkdownView
                  content={previewMarkdown}
                  className="text-[15.5px] leading-[1.68] max-w-none"
                />
              ) : (
                <p className="text-[14px]" style={{ color: "var(--ink-3)" }}>
                  Nothing written yet. Switch back to Write to start drafting.
                </p>
              )}
            </article>
          ) : (
            <>
              {!isEdit && (
                <LiquidGlassTrack
                  orientation="horizontal"
                  variant="pill"
                  ariaLabel="Note kind"
                  value={kind}
                  liveSelect
                  onChange={setKind}
                  className="h-10 p-1 rounded-full grid grid-cols-4 gap-0.5"
                  style={{ backgroundColor: "var(--sidebar)" }}
                  itemClassName="rounded-full text-[13px] font-medium transition-colors"
                  itemStyle={({ highlighted }) => ({
                    color: highlighted ? "var(--accent)" : "var(--ink-2)",
                  })}
                  options={KINDS.map((k) => ({
                    id: k.id,
                    content: () => k.label,
                  }))}
                />
              )}

              {isEdit && editingNote && (
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[12px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                    {editingNote.rel_path}
                  </span>
                  {canStructuredEdit && (
                    <button
                      type="button"
                      onClick={toggleRawMode}
                      className="mobile-press shrink-0 h-7 px-2.5 rounded-full border inline-flex items-center gap-1 text-[11.5px] font-medium cursor-pointer"
                      style={{
                        backgroundColor: rawMode ? "var(--ink)" : "var(--surface)",
                        borderColor: rawMode ? "var(--ink)" : "var(--hairline)",
                        color: rawMode ? "var(--canvas)" : "var(--ink-2)",
                      }}
                    >
                      <Code2 className="w-3 h-3" />
                      <span>{rawMode ? "Structured" : "Raw YAML"}</span>
                    </button>
                  )}
                </div>
              )}

              {/* Structured Title / Tags / Confidence / Status fields (cleanly hides raw YAML!) */}
              {(!isEdit || (canStructuredEdit && !rawMode)) && (
                <div className="space-y-2.5">
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={
                      kind === "source" ? "Paper, article, or book title" : "Title"
                    }
                    className="w-full h-11 px-3.5 rounded-[12px] border font-medium"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline-strong)",
                      color: "var(--ink)",
                    }}
                  />

                  <input
                    type="text"
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder="Tags (comma separated, e.g. quant, paper)"
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="w-full h-10 px-3.5 rounded-[12px] border"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline)",
                      color: "var(--ink)",
                    }}
                  />

                  {((!isEdit && kind !== "source") || isMemoryPath) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: "confirmed", label: "Confirmed", tone: "ok" },
                          { id: "hypothesis", label: "Hypothesis", tone: "warn" },
                        ] as const
                      ).map((c) => {
                        const active = confidenceVal === c.id;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => setConfidenceVal(active ? "" : c.id)}
                            className="mobile-press h-8 px-3 rounded-full text-[12px] font-medium border cursor-pointer"
                            style={{
                              backgroundColor: active
                                ? c.tone === "ok"
                                  ? "var(--ok-soft)"
                                  : "var(--warn-soft)"
                                : "var(--surface)",
                              borderColor: active
                                ? c.tone === "ok"
                                  ? "var(--ok)"
                                  : "var(--warn)"
                                : "var(--hairline)",
                              color: active
                                ? c.tone === "ok"
                                  ? "var(--ok)"
                                  : "var(--warn)"
                                : "var(--ink-2)",
                            }}
                          >
                            {active ? `✓ ${c.label}` : c.label}
                          </button>
                        );
                      })}

                      {isMemoryPath && (
                        <button
                          type="button"
                          onClick={() =>
                            setStatusVal((prev) =>
                              prev === "superseded" ? "active" : "superseded"
                            )
                          }
                          className="mobile-press h-8 px-3 rounded-full text-[12px] font-medium border cursor-pointer"
                          style={{
                            backgroundColor:
                              statusVal === "superseded" ? "var(--warn-soft)" : "var(--surface)",
                            borderColor:
                              statusVal === "superseded" ? "var(--warn)" : "var(--hairline)",
                            color: statusVal === "superseded" ? "var(--warn)" : "var(--ink-2)",
                          }}
                        >
                          {statusVal === "superseded" ? "Superseded" : "Active"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {errMsg && (
                <div
                  className="px-3 py-2.5 rounded-[10px] text-[13px]"
                  style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
                >
                  {errMsg}
                </div>
              )}

              {conflictState && (
                <div
                  className="p-3.5 rounded-[12px] space-y-2.5 border"
                  style={{
                    backgroundColor: "var(--warn-soft)",
                    borderColor: "var(--hairline)",
                    color: "var(--warn)",
                  }}
                >
                  <div className="text-[13.5px] font-semibold">
                    This note changed on your Mac since you opened it.
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--ink-2)" }}>
                    Save as a conflict copy so neither version is lost, or review the Mac version before overwriting.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowMacPreview((v) => !v)}
                    className="text-[12.5px] font-medium underline cursor-pointer"
                    style={{ color: "var(--accent)" }}
                  >
                    {showMacPreview ? "Hide Mac version" : "Preview current Mac version"}
                  </button>
                  {showMacPreview && (
                    <pre
                      className="max-h-36 overflow-auto p-2.5 rounded-lg text-[11.5px] font-mono whitespace-pre-wrap break-words border"
                      style={{
                        backgroundColor: "var(--surface)",
                        borderColor: "var(--hairline)",
                        color: "var(--ink-2)",
                      }}
                    >
                      {conflictState.currentContent}
                    </pre>
                  )}
                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void submit({ onConflict: "preserve_both" })}
                      className="mobile-press flex-1 min-h-[40px] rounded-[10px] text-[13px] font-semibold btn-primary cursor-pointer"
                    >
                      Save Conflict Copy
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void submit({
                          expectedHash: conflictState.currentHash,
                          onConflict: "reject",
                        })
                      }
                      className="mobile-press min-h-[40px] px-3 rounded-[10px] text-[13px] font-medium cursor-pointer"
                      style={{ backgroundColor: "var(--surface)", color: "var(--err)" }}
                    >
                      Overwrite
                    </button>
                  </div>
                </div>
              )}

              <textarea
                ref={textareaRef}
                value={activeText}
                onChange={(e) => setActiveText(e.target.value)}
                placeholder={
                  kind === "source"
                    ? "Paste URL, key takeaways, quotes, or summary…"
                    : "Write in Markdown… use [[wikilinks]] or $math$."
                }
                rows={10}
                className={`w-full min-h-[210px] p-3.5 rounded-[12px] border resize-y ${
                  rawMode ? "font-mono" : ""
                }`}
                style={{
                  backgroundColor: "var(--surface)",
                  borderColor: "var(--hairline-strong)",
                  color: "var(--ink)",
                }}
              />
            </>
          )}
        </div>

        {/* Inline 1-Tap Note Link Picker Popover */}
        {linkPickerOpen && composerTab === "write" && (
          <div
            className="px-3 py-2.5 border-t space-y-2 shrink-0"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            <div className="flex items-center gap-2">
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--ink-3)" }} />
              <input
                type="text"
                value={linkFilter}
                onChange={(e) => setLinkFilter(e.target.value)}
                placeholder="Pick a note to link…"
                autoFocus
                className="flex-1 bg-transparent outline-none"
                style={{ color: "var(--ink)" }}
              />
              <button
                type="button"
                onClick={() => {
                  setLinkPickerOpen(false);
                  setLinkFilter("");
                }}
                aria-label="Close link picker"
                className="w-7 h-7 inline-flex items-center justify-center cursor-pointer"
                style={{ color: "var(--ink-3)" }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {linkCandidates.length === 0 ? (
                <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                  No matching notes
                </span>
              ) : (
                linkCandidates.map((cand) => {
                  const slug = cand.rel_path.replace(/\.md$/i, "");
                  return (
                    <button
                      key={cand.rel_path}
                      type="button"
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => {
                        insertSnippet(`[[${slug}|${cand.title}]]`);
                        setLinkPickerOpen(false);
                        setLinkFilter("");
                      }}
                      className="mobile-press h-8 px-2.5 rounded-lg text-[12px] font-medium truncate max-w-[220px] cursor-pointer"
                      style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      {cand.title}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 1-Tap Markdown & LaTeX Accessory Bar (onPointerDown prevents iOS textarea blur!) */}
        {composerTab === "write" && (
          <div
            className="px-3 pt-1.5 border-t flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0"
            style={{
              backgroundColor: "var(--sidebar)",
              borderColor: "var(--hairline)",
              paddingBottom: kbInset > 0 ? "8px" : "max(env(safe-area-inset-bottom, 0px), 8px)",
            }}
          >
            <button
              type="button"
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                if (availableNotes.length > 0) {
                  setLinkPickerOpen((v) => !v);
                } else {
                  insertSnippet("[[", "]]");
                }
              }}
              className="mobile-press shrink-0 min-h-[38px] px-2.5 rounded-lg text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
              style={{
                backgroundColor: linkPickerOpen ? "var(--accent-solid)" : "var(--surface)",
                color: linkPickerOpen ? "#ffffff" : "var(--accent)",
              }}
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>Link</span>
            </button>
            {[
              { label: "##", before: "## ", after: "" },
              { label: "• List", before: "- ", after: "" },
              { label: "☐ Task", before: "- [ ] ", after: "" },
              { label: "`code`", before: "`", after: "`" },
              { label: "$Math$", before: "$", after: "$" },
            ].map((btn) => (
              <button
                key={btn.label}
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => insertSnippet(btn.before, btn.after)}
                className="mobile-press shrink-0 min-h-[38px] px-2.5 rounded-lg font-mono text-[12px] font-medium cursor-pointer"
                style={{ backgroundColor: "var(--surface)", color: "var(--ink)" }}
              >
                {btn.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
