import React, { useEffect, useRef, useState } from "react";
import type { MobileNotePayload, MobileSaveOutcome, MobileSaveRequest } from "./mobileTypes";

interface CaptureSheetProps {
  defaultKind: "fact" | "decision" | "lesson" | "source";
  editingNote: MobileNotePayload | null;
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
  onClose,
  onSave,
}: CaptureSheetProps) {
  const isEdit = Boolean(editingNote);
  const initialBody = editingNote?.content ?? "";
  const [kind, setKind] = useState<"fact" | "decision" | "lesson" | "source">(defaultKind);
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState(defaultKind === "source" ? "reading" : "");
  const [isHypothesis, setIsHypothesis] = useState(false);
  const [body, setBody] = useState(initialBody);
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

  const isDirty = isEdit
    ? body !== initialBody
    : Boolean(title.trim() || body.trim());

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

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const insertSnippet = (before: string, after = "") => {
    const el = textareaRef.current;
    if (!el) {
      setBody((prev) => prev + before + after);
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const selected = body.slice(start, end);
    const next = body.slice(0, start) + before + selected + after + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + before.length + selected.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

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
      const req: MobileSaveRequest = isEdit && editingNote
        ? {
            mode: "put",
            rel_path: editingNote.rel_path,
            content: body,
            expected_hash:
              override?.expectedHash !== undefined
                ? override.expectedHash
                : editingNote.content_hash,
            on_conflict: override?.onConflict ?? "reject",
          }
        : {
            mode: "create",
            kind,
            title: title.trim() || "Quick Capture",
            body: body.trim(),
            tags: tags
              .split(",")
              .map((t) => t.trim().replace(/^#/, ""))
              .filter(Boolean),
            confidence: kind !== "source" && isHypothesis ? "hypothesis" : null,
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

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end"
      style={{
        backgroundColor: "rgba(0, 0, 0, 0.36)",
        paddingBottom: kbInset > 0 ? `${kbInset}px` : undefined,
      }}
      onClick={requestClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-mobile-sheet-up w-full rounded-t-[20px] flex flex-col overflow-hidden"
        style={{
          backgroundColor: "var(--canvas)",
          color: "var(--ink)",
          maxHeight: kbInset > 0 ? `calc(100dvh - ${kbInset}px - 16px)` : "92dvh",
        }}
      >
        {/* Sheet Header */}
        <div
          className="px-4 py-2 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: "var(--hairline)" }}
        >
          <button
            type="button"
            onClick={requestClose}
            disabled={saving}
            className="mobile-press min-h-[44px] px-1 text-[15px] cursor-pointer"
            style={{ color: "var(--ink-2)" }}
          >
            Cancel
          </button>
          <span className="text-[16px] font-semibold">
            {isEdit ? "Edit Note" : kind === "source" ? "Save Source" : "New Memory"}
          </span>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={saving}
            className="mobile-press min-h-[44px] px-2 text-[15px] font-semibold cursor-pointer disabled:opacity-45"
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
              Discard unsaved draft?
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

        {/* Form Body */}
        <div className="flex-1 mobile-scroll px-4 py-3.5 space-y-3">
          {!isEdit && (
            <>
              <div
                className="h-9 p-0.5 rounded-[10px] grid grid-cols-4 gap-0.5"
                style={{ backgroundColor: "var(--sidebar)" }}
              >
                {KINDS.map((k) => {
                  const active = kind === k.id;
                  return (
                    <button
                      key={k.id}
                      type="button"
                      onClick={() => setKind(k.id)}
                      className="rounded-[8px] text-[13px] font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? "var(--surface)" : "transparent",
                        color: active ? "var(--ink)" : "var(--ink-2)",
                        boxShadow: active ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                      }}
                    >
                      {k.label}
                    </button>
                  );
                })}
              </div>

              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={kind === "source" ? "Paper, article, or book title" : "Concise title"}
                className="w-full h-11 px-3.5 rounded-[11px] border"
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
                placeholder="Tags (comma separated, e.g. systems, paper)"
                autoCapitalize="none"
                autoCorrect="off"
                className="w-full h-11 px-3.5 rounded-[11px] border"
                style={{
                  backgroundColor: "var(--surface)",
                  borderColor: "var(--hairline-strong)",
                  color: "var(--ink)",
                }}
              />

              {kind !== "source" && (
                <button
                  type="button"
                  onClick={() => setIsHypothesis((v) => !v)}
                  className="mobile-press h-8 px-3 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 border cursor-pointer"
                  style={{
                    backgroundColor: isHypothesis ? "var(--warn-soft)" : "var(--surface)",
                    borderColor: isHypothesis ? "var(--warn)" : "var(--hairline-strong)",
                    color: isHypothesis ? "var(--warn)" : "var(--ink-2)",
                  }}
                >
                  <span>{isHypothesis ? "✓ Unverified hypothesis" : "Mark as unverified hypothesis"}</span>
                </button>
              )}
            </>
          )}

          {isEdit && editingNote && (
            <div className="text-[12px] font-mono truncate px-1" style={{ color: "var(--ink-3)" }}>
              {editingNote.rel_path}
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
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={
              kind === "source"
                ? "Paste URL, key takeaways, quotes, or summary…"
                : "Write in Markdown… use [[wikilinks]] to connect notes."
            }
            rows={9}
            className="w-full min-h-[180px] p-3.5 rounded-[12px] border resize-y"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              color: "var(--ink)",
            }}
          />
        </div>

        {/* 1-Tap Markdown Accessory Bar (onPointerDown prevents iOS textarea blur!) */}
        <div
          className="px-3 pt-1.5 border-t flex items-center gap-1.5 shrink-0"
          style={{
            backgroundColor: "var(--sidebar)",
            borderColor: "var(--hairline)",
            paddingBottom: kbInset > 0 ? "8px" : "max(env(safe-area-inset-bottom, 0px), 8px)",
          }}
        >
          {[
            { label: "[[link]]", before: "[[", after: "]]" },
            { label: "##", before: "## ", after: "" },
            { label: "• List", before: "- ", after: "" },
            { label: "☐ Task", before: "- [ ] ", after: "" },
            { label: "`code`", before: "`", after: "`" },
          ].map((btn) => (
            <button
              key={btn.label}
              type="button"
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => insertSnippet(btn.before, btn.after)}
              className="mobile-press min-h-[38px] px-2.5 rounded-lg font-mono text-[12px] font-medium cursor-pointer"
              style={{ backgroundColor: "var(--surface)", color: "var(--ink)" }}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
