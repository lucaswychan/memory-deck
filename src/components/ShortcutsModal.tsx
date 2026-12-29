import React, { useCallback, useEffect, useMemo, useState } from "react";
import { RotateCcw, Search, X } from "lucide-react";
import {
  findConflict,
  formatBindingCompact,
  formatBindingTokens,
  getBinding,
  getKeybindingOverrides,
  KEYBINDING_DEF_MAP,
  KEYBINDING_DEFS,
  recordEventToAccelerator,
  setKeybindingRecording,
  useKeybindings,
  type KeybindingActionId,
  type KeybindingDef,
} from "../utils/keybindings";

export interface ShortcutsPanelProps {
  onSaveKeybindings: (nextOverrides: Record<string, string>) => Promise<void>;
  onRecordingChange?: (recording: boolean) => void;
  onClose?: () => void;
}

interface ShortcutsModalProps {
  onClose: () => void;
  onSaveKeybindings: (nextOverrides: Record<string, string>) => Promise<void>;
}

const SECTION_ORDER: Array<KeybindingDef["section"]> = [
  "Navigation & Workspace",
  "Editing & Preview",
  "Memory & Sources",
];

export function ShortcutsPanel({
  onSaveKeybindings,
  onRecordingChange,
  onClose,
}: ShortcutsPanelProps) {
  const kb = useKeybindings();
  const [filter, setFilter] = useState("");
  const [recordingId, setRecordingId] = useState<KeybindingActionId | null>(null);
  const [hintMsg, setHintMsg] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{
    targetId: KeybindingActionId;
    accel: string;
    other: KeybindingDef;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  // Pause global app shortcuts while recording a new chord
  useEffect(() => {
    const active = recordingId !== null;
    setKeybindingRecording(active);
    onRecordingChange?.(active);
    return () => {
      setKeybindingRecording(false);
      onRecordingChange?.(false);
    };
  }, [recordingId, onRecordingChange]);

  const commitOverrides = useCallback(
    async (next: Record<string, string>) => {
      setSaving(true);
      try {
        await onSaveKeybindings(next);
      } finally {
        setSaving(false);
      }
    },
    [onSaveKeybindings]
  );

  const assignShortcut = useCallback(
    async (id: KeybindingActionId, accel: string) => {
      const next = getKeybindingOverrides();
      const def = KEYBINDING_DEF_MAP[id];
      if (accel === def.defaultAccel) {
        delete next[id];
      } else {
        next[id] = accel;
      }
      setRecordingId(null);
      setHintMsg(null);
      setConflict(null);
      await commitOverrides(next);
    },
    [commitOverrides]
  );

  const resolveConflict = useCallback(
    async (mode: "swap" | "replace") => {
      if (!conflict) return;
      const { targetId, accel, other } = conflict;
      const next = getKeybindingOverrides();
      const prevTargetAccel = getBinding(targetId);

      // Assign new chord to target
      if (accel === KEYBINDING_DEF_MAP[targetId].defaultAccel) {
        delete next[targetId];
      } else {
        next[targetId] = accel;
      }

      // Swap or unbind the conflicting action
      if (mode === "swap") {
        if (prevTargetAccel === KEYBINDING_DEF_MAP[other.id].defaultAccel) {
          delete next[other.id];
        } else {
          next[other.id] = prevTargetAccel;
        }
      } else {
        next[other.id] = "";
      }

      setRecordingId(null);
      setHintMsg(null);
      setConflict(null);
      await commitOverrides(next);
    },
    [conflict, commitOverrides]
  );

  const handleResetOne = useCallback(
    async (id: KeybindingActionId) => {
      const def = KEYBINDING_DEF_MAP[id];
      const existingConflict = findConflict(def.defaultAccel, id);
      if (existingConflict) {
        setConflict({ targetId: id, accel: def.defaultAccel, other: existingConflict });
        setRecordingId(null);
        setHintMsg(null);
        return;
      }
      const next = getKeybindingOverrides();
      delete next[id];
      setRecordingId(null);
      setHintMsg(null);
      setConflict(null);
      await commitOverrides(next);
    },
    [commitOverrides]
  );

  const handleResetAll = useCallback(async () => {
    setRecordingId(null);
    setHintMsg(null);
    setConflict(null);
    await commitOverrides({});
  }, [commitOverrides]);

  // Capture keystrokes in capture phase while recording (or Esc to close modal when idle)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (recordingId) {
        e.preventDefault();
        e.stopPropagation();
        const res = recordEventToAccelerator(e);
        if (!res.ok) {
          if (res.reason === "cancel") {
            setRecordingId(null);
            setHintMsg(null);
          } else if (res.reason === "needs_modifier") {
            setHintMsg("Include ⌘, ⌃, or ⌥ (or use F1–F12) so normal typing stays unaffected.");
          }
          return;
        }
        setHintMsg(null);
        const clash = findConflict(res.accel, recordingId);
        if (clash) {
          setConflict({ targetId: recordingId, accel: res.accel, other: clash });
          setRecordingId(null);
          return;
        }
        void assignShortcut(recordingId, res.accel);
        return;
      }

      if (e.key === "Escape") {
        if (conflict) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setConflict(null);
        } else if (onClose) {
          e.preventDefault();
          e.stopImmediatePropagation();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recordingId, conflict, onClose, assignShortcut]);

  const sections = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return SECTION_ORDER.map((title) => {
      const items = KEYBINDING_DEFS.filter((def) => {
        if (def.section !== title) return false;
        if (!q) return true;
        const labelMatch = def.label.toLowerCase().includes(q);
        const bindMatch = formatBindingCompact(kb.get(def.id)).toLowerCase().includes(q);
        return labelMatch || bindMatch;
      });
      return { title, items };
    }).filter((s) => s.items.length > 0);
  }, [filter, kb]);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Search + Conflict Banner */}
      <div className="px-6 pt-3 pb-2.5 space-y-2.5 shrink-0 border-b" style={{ borderColor: "var(--hairline)" }}>
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: "var(--ink-3)" }}
            />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              disabled={recordingId !== null}
              placeholder="Filter shortcuts…"
              className="w-full h-8 pl-8 pr-7 rounded-lg border text-xs disabled:opacity-55"
              style={{
                backgroundColor: "var(--surface-subtle)",
                borderColor: "var(--hairline)",
                color: "var(--ink)",
              }}
            />
            {filter && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setFilter("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded btn-ghost cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {hintMsg && (
            <div
              className="px-3 py-2 rounded-lg text-[11.5px]"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              {hintMsg}
            </div>
          )}

          {conflict && (
            <div
              className="px-3 py-2.5 rounded-lg text-xs flex flex-wrap items-center justify-between gap-2"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              <span>
                <strong className="font-mono">{formatBindingCompact(conflict.accel)}</strong> is already
                assigned to <strong>{conflict.other.label}</strong>.
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void resolveConflict("swap")}
                  className="h-6 px-2.5 rounded-md text-[11px] font-medium btn-primary cursor-pointer"
                >
                  Swap
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void resolveConflict("replace")}
                  className="h-6 px-2.5 rounded-md text-[11px] font-medium btn-subtle cursor-pointer"
                >
                  Replace
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConflict(null)}
                  className="h-6 px-2 rounded-md text-[11px] btn-ghost cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Shortcut List */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {sections.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: "var(--ink-3)" }}>
              No shortcuts match &ldquo;{filter.trim()}&rdquo;
            </div>
          ) : (
            sections.map((sec) => (
              <div key={sec.title} className="space-y-1">
                <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                  {sec.title}
                </div>
                <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                  {sec.items.map((def) => {
                    const isRec = recordingId === def.id;
                    const custom = kb.isCustomized(def.id);
                    const accel = kb.get(def.id);
                    const tokens = formatBindingTokens(accel);

                    return (
                      <div
                        key={def.id}
                        className="py-2 flex items-center justify-between gap-3 text-xs"
                        style={{ borderColor: "var(--hairline)" }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate" style={{ color: "var(--ink-2)" }}>
                            {def.label}
                          </span>
                          {custom && (
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: "var(--accent)" }}
                              title="Customized"
                            />
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isRec ? (
                            <>
                              <span
                                className="h-[26px] px-2.5 rounded-md border text-[11px] font-medium inline-flex items-center"
                                style={{
                                  backgroundColor: "var(--accent-soft)",
                                  borderColor: "var(--accent)",
                                  color: "var(--accent)",
                                }}
                              >
                                Press keys…
                              </span>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void assignShortcut(def.id, "")}
                                title="Clear shortcut"
                                className="h-[26px] px-2 rounded-md btn-subtle text-[11px] cursor-pointer"
                              >
                                Unbind
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRecordingId(null);
                                  setHintMsg(null);
                                }}
                                className="h-[26px] px-2 rounded-md btn-ghost text-[11px] cursor-pointer"
                              >
                                Esc
                              </button>
                            </>
                          ) : (
                            <>
                              {custom && (
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleResetOne(def.id)}
                                  title={`Reset to default (${formatBindingCompact(def.defaultAccel)})`}
                                  className="w-6 h-6 rounded-md btn-ghost inline-flex items-center justify-center cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                  setConflict(null);
                                  setHintMsg(null);
                                  setRecordingId(def.id);
                                }}
                                title="Click to change shortcut"
                                className="min-h-[26px] px-1.5 py-0.5 rounded-md border inline-flex items-center gap-1 cursor-pointer transition-colors hover:border-[var(--accent)]"
                                style={{
                                  backgroundColor: custom ? "var(--accent-soft)" : "var(--surface-subtle)",
                                  borderColor: custom ? "var(--accent)" : "var(--hairline-strong)",
                                }}
                              >
                                {tokens.length > 0 ? (
                                  tokens.map((k, idx) => (
                                    <kbd
                                      key={`${k}-${idx}`}
                                      className="min-w-[18px] h-[18px] px-1 text-[11px] font-mono inline-flex items-center justify-center"
                                      style={{ color: custom ? "var(--accent)" : "var(--ink)" }}
                                    >
                                      {k}
                                    </kbd>
                                  ))
                                ) : (
                                  <span className="px-1.5 text-[11px] italic" style={{ color: "var(--ink-3)" }}>
                                    Unbound
                                  </span>
                                )}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}

          {/* Built-in contextual editor gestures */}
          {!filter.trim() && (
            <div className="pt-2 border-t text-[11.5px] flex flex-wrap gap-x-4 gap-y-1" style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}>
              <span><code className="font-mono">[[</code> Note link autocomplete</span>
              <span><code className="font-mono">↑ / ↓</code> Move between notes</span>
              <span><code className="font-mono">Esc</code> Close modal or exit editor</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-5 py-2.5 border-t flex items-center justify-between text-[11.5px] shrink-0"
          style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}
        >
          <span>
            {kb.customizedCount > 0
              ? `${kb.customizedCount} customized`
              : "Using default VS Code macOS bindings"}
          </span>
          <div className="flex items-center gap-3">
            {kb.customizedCount > 0 && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleResetAll()}
                className="text-[11.5px] font-medium cursor-pointer hover:underline"
                style={{ color: "var(--accent)" }}
              >
                Reset all defaults
              </button>
            )}
            {onClose && <span>esc close</span>}
          </div>
        </div>
    </div>
  );
}

export function ShortcutsModal({ onClose, onSaveKeybindings }: ShortcutsModalProps) {
  const [recording, setRecording] = useState(false);

  return (
    <div
      data-modal="true"
      onClick={() => {
        if (!recording) onClose();
      }}
      className="glass-modal-veil fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-panel glass-bevel w-full max-w-xl rounded-2xl overflow-hidden flex flex-col max-h-[82vh]"
      >
        <div
          className="px-6 py-3.5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div>
            <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Keyboard shortcuts
            </h3>
            <p className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
              Click any shortcut to record a new key combination. Saved automatically.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="p-1.5 rounded-full btn-ghost cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <ShortcutsPanel
          onSaveKeybindings={onSaveKeybindings}
          onRecordingChange={setRecording}
          onClose={onClose}
        />
      </div>
    </div>
  );
}
