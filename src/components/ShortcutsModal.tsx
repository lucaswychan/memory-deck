import React, { useEffect } from "react";
import { X } from "lucide-react";

interface ShortcutsModalProps {
  onClose: () => void;
}

interface ShortcutRow {
  label: string;
  keys: string[];
}

const SECTIONS: { title: string; items: ShortcutRow[] }[] = [
  {
    title: "Navigation & Workspace",
    items: [
      { label: "Command Palette (commands)", keys: ["⌘", "⇧", "P"] },
      { label: "Quick Open & Search memory", keys: ["⌘", "P"] },
      { label: "Search & Commands", keys: ["⌘", "K"] },
      { label: "Toggle primary sidebar", keys: ["⌘", "B"] },
      { label: "Switch workspace tabs", keys: ["⌘", "1–7"] },
      { label: "Open Sync & Settings", keys: ["⌘", ","] },
      { label: "Refresh notes", keys: ["⌘", "R"] },
      { label: "Keyboard shortcuts", keys: ["⌘", "/"] },
    ],
  },
  {
    title: "Editing & Preview",
    items: [
      { label: "Toggle Edit / Preview (Rules & Skills, Memory, Sources)", keys: ["⌘", "⇧", "V"] },
      { label: "Side by side Live Split Preview", keys: ["⌘", "⌥", "V"] },
      { label: "Insert note link autocomplete inside editor", keys: ["[["] },
      { label: "Save current file or note", keys: ["⌘", "S"] },
      { label: "New note, source, or skill", keys: ["⌘", "N"] },
      { label: "Dismiss modal or prompt", keys: ["Esc"] },
    ],
  },
  {
    title: "Memory & Sources",
    items: [
      { label: "Filter notes or sources", keys: ["⌘", "F"] },
      { label: "Move between notes", keys: ["↑", "↓"] },
      { label: "Toggle Notes / Graph view (Memory)", keys: ["⌘", "\\"] },
      { label: "Delete selected note or source (with backup)", keys: ["⌘", "⌫"] },
    ],
  },
];

export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      data-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl border overflow-hidden"
        style={{
          backgroundColor: "var(--surface)",
          borderColor: "var(--hairline-strong)",
          boxShadow: "var(--shadow-popover)",
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div>
            <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Keyboard shortcuts
            </h3>
            <p className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
              Standard VS Code macOS keybindings across MemoryDeck
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="p-1 rounded btn-ghost cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto px-5 py-4 space-y-5">
          {SECTIONS.map((sec) => (
            <div key={sec.title} className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wide" style={{ color: "var(--ink-3)" }}>
                {sec.title}
              </div>
              <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                {sec.items.map((item) => (
                  <div
                    key={item.label}
                    className="py-2 flex items-center justify-between gap-4 text-xs"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <span style={{ color: "var(--ink-2)" }}>{item.label}</span>
                    <span className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="min-w-[22px] h-[22px] px-1.5 rounded-md border text-[11px] font-mono inline-flex items-center justify-center"
                          style={{
                            backgroundColor: "var(--surface-subtle)",
                            borderColor: "var(--hairline-strong)",
                            color: "var(--ink)",
                          }}
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div
          className="px-5 py-2.5 border-t flex items-center justify-between text-[11px]"
          style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}
        >
          <span>Deleted notes are backed up under Apps &amp; Agents → Backups</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  );
}
