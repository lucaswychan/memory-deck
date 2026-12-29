import React, { useEffect } from "react";
import { AlertCircle, ArrowDownCircle, ExternalLink, RefreshCw, ShieldCheck, X } from "lucide-react";
import { api } from "../api";
import type { UpdateInfo, UpdateProgress } from "../types";
import { MarkdownView } from "./MarkdownView";

interface UpdateModalProps {
  updateInfo: UpdateInfo;
  installing: boolean;
  awaitingManualRestart?: boolean;
  progress: UpdateProgress | null;
  error: string | null;
  hasUnsavedEdits: boolean;
  onInstall: () => Promise<void>;
  onClose: () => void;
}

function formatDownloadSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function UpdateModal({
  updateInfo,
  installing,
  awaitingManualRestart = false,
  progress,
  error,
  hasUnsavedEdits,
  onInstall,
  onClose,
}: UpdateModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !installing && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [installing, onClose]);

  const sizeLabel = formatDownloadSize(updateInfo.asset_size_bytes);
  const pct = Math.max(0, Math.min(100, progress?.percent ?? 0));
  const stageText = progress?.message || `Preparing MemoryDeck ${updateInfo.latest_version}…`;
  const notesBody =
    updateInfo.release_notes.trim() ||
    "Includes stability fixes, performance optimizations, and security improvements.";

  return (
    <div
      data-modal="true"
      onClick={() => {
        if (!installing) onClose();
      }}
      className="glass-modal-veil fixed inset-0 z-50 flex items-center justify-center p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-panel glass-bevel w-full max-w-[500px] max-h-[82vh] rounded-[22px] overflow-hidden flex flex-col"
        style={{ color: "var(--ink)" }}
      >
        {/* Header */}
        <div
          className="px-6 pt-5 pb-4 border-b flex items-start justify-between gap-3 shrink-0"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
            >
              <ArrowDownCircle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15.5px] font-semibold tracking-tight">
                MemoryDeck {updateInfo.latest_version} is available
              </h2>
              <p className="text-[12px] mt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
                You&apos;re on {updateInfo.current_version}
                {sizeLabel ? ` · ${sizeLabel} download` : ""}
              </p>
            </div>
          </div>
          {!installing && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="p-1.5 rounded-full btn-ghost cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {/* Calm reassurance strip for non-technical users */}
          <div
            className="px-3.5 py-2.5 rounded-xl flex items-center gap-2.5 text-[12px]"
            style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: "var(--ok)" }} />
            <span>
              Verified automatically before installing. Your notes, skills, and connected apps stay untouched.
            </span>
          </div>

          {hasUnsavedEdits && !installing && (
            <div
              className="px-3.5 py-2.5 rounded-xl flex items-start gap-2.5 text-[12px]"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                You have unsaved edits open. Save or discard them first so nothing is lost when MemoryDeck restarts.
              </span>
            </div>
          )}

          {error && (
            <div
              className="px-3.5 py-2.5 rounded-xl space-y-1.5 text-[12px]"
              style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
            >
              <div className="font-medium flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Update could not finish</span>
              </div>
              <p className="leading-relaxed break-words">{error}</p>
            </div>
          )}

          {awaitingManualRestart && !installing && (
            <div
              className="px-3.5 py-2.5 rounded-xl flex items-start gap-2.5 text-[12px]"
              style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
            >
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                MemoryDeck {updateInfo.latest_version} is installed. Quit and reopen MemoryDeck to finish switching to the new version.
              </span>
            </div>
          )}

          {installing ? (
            <div className="py-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium inline-flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" style={{ color: "var(--accent)" }} />
                  <span>{stageText}</span>
                </span>
                <span className="tabular font-mono text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                  {pct}%
                </span>
              </div>
              <div
                className="h-2 w-full rounded-full overflow-hidden"
                style={{ backgroundColor: "var(--surface-subtle)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${Math.max(4, pct)}%`,
                    backgroundColor: "var(--accent-solid)",
                  }}
                />
              </div>
              <p className="text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                MemoryDeck will reopen automatically once installation finishes.
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                What&apos;s new
              </div>
              <div
                className="rounded-xl border px-4 py-3 text-[12.5px] max-h-56 overflow-y-auto"
                style={{
                  borderColor: "var(--hairline)",
                  backgroundColor: "var(--surface-subtle)",
                }}
              >
                <MarkdownView content={notesBody} />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-6 py-3.5 border-t flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: "var(--hairline)" }}
        >
          <button
            type="button"
            disabled={installing}
            onClick={() => void api.openExternalUrl(updateInfo.release_page_url).catch(() => {})}
            className="text-[11.5px] btn-ghost px-2 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            style={{ color: "var(--ink-3)" }}
          >
            <span>Release page</span>
            <ExternalLink className="w-3 h-3" />
          </button>

          <div className="flex items-center gap-2">
            {!installing && (
              <button
                type="button"
                onClick={onClose}
                className="h-8 px-3.5 rounded-full btn-subtle text-xs font-medium cursor-pointer"
              >
                Later
              </button>
            )}
            {awaitingManualRestart && !installing ? (
              <button
                type="button"
                onClick={() => void api.quitApp()}
                className="h-8 px-4 rounded-full btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>Quit MemoryDeck</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={installing || hasUnsavedEdits || !updateInfo.supported_arch}
                onClick={() => void onInstall()}
                className="h-8 px-4 rounded-full btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <ArrowDownCircle className="w-3.5 h-3.5" />
                <span>
                  {installing
                    ? "Installing…"
                    : error
                    ? "Try Again"
                    : "Install Update & Restart"}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
