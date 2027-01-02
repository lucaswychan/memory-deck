import { useEffect, useState } from "react";

export type KeybindingActionId =
  | "command_palette"
  | "quick_open"
  | "search_commands"
  | "toggle_sidebar"
  | "open_settings"
  | "refresh"
  | "open_shortcuts"
  | "tab_home"
  | "tab_agents"
  | "tab_playbooks"
  | "tab_memory"
  | "tab_sources"
  | "tab_devices"
  | "tab_sync"
  | "toggle_preview"
  | "toggle_split"
  | "find_in_note"
  | "save"
  | "new_item"
  | "filter"
  | "toggle_graph"
  | "delete_note";

export interface KeybindingDef {
  id: KeybindingActionId;
  section: "Navigation & Workspace" | "Editing & Preview" | "Memory & Sources";
  label: string;
  defaultAccel: string;
}

export const KEYBINDING_DEFS: KeybindingDef[] = [
  // Navigation & Workspace
  { id: "command_palette", section: "Navigation & Workspace", label: "Command Palette (commands)", defaultAccel: "Mod+Shift+P" },
  { id: "quick_open", section: "Navigation & Workspace", label: "Quick Open & Search memory", defaultAccel: "Mod+P" },
  { id: "search_commands", section: "Navigation & Workspace", label: "Search & Commands", defaultAccel: "Mod+K" },
  { id: "toggle_sidebar", section: "Navigation & Workspace", label: "Toggle primary sidebar", defaultAccel: "Mod+B" },
  { id: "open_settings", section: "Navigation & Workspace", label: "Open Sync & Settings", defaultAccel: "Mod+," },
  { id: "refresh", section: "Navigation & Workspace", label: "Refresh notes", defaultAccel: "Mod+R" },
  { id: "open_shortcuts", section: "Navigation & Workspace", label: "Keyboard shortcuts", defaultAccel: "Mod+/" },
  { id: "tab_home", section: "Navigation & Workspace", label: "Go to Home", defaultAccel: "Mod+1" },
  { id: "tab_agents", section: "Navigation & Workspace", label: "Go to Apps & Agents", defaultAccel: "Mod+2" },
  { id: "tab_playbooks", section: "Navigation & Workspace", label: "Go to Rules & Skills", defaultAccel: "Mod+3" },
  { id: "tab_memory", section: "Navigation & Workspace", label: "Go to Memory", defaultAccel: "Mod+4" },
  { id: "tab_sources", section: "Navigation & Workspace", label: "Go to Sources", defaultAccel: "Mod+5" },
  { id: "tab_devices", section: "Navigation & Workspace", label: "Go to Devices", defaultAccel: "Mod+6" },
  { id: "tab_sync", section: "Navigation & Workspace", label: "Go to Sync & Settings tab", defaultAccel: "Mod+7" },

  // Editing & Preview
  { id: "toggle_preview", section: "Editing & Preview", label: "Toggle Edit / Preview", defaultAccel: "Mod+Shift+V" },
  { id: "toggle_split", section: "Editing & Preview", label: "Side by side Live Split Preview", defaultAccel: "Mod+Alt+V" },
  { id: "find_in_note", section: "Editing & Preview", label: "Find in current note", defaultAccel: "Mod+F" },
  { id: "save", section: "Editing & Preview", label: "Save current file or note", defaultAccel: "Mod+S" },
  { id: "new_item", section: "Editing & Preview", label: "New note, source, or skill", defaultAccel: "Mod+N" },

  // Memory & Sources
  { id: "filter", section: "Memory & Sources", label: "Filter notes or sources", defaultAccel: "Mod+Shift+F" },
  { id: "toggle_graph", section: "Memory & Sources", label: "Toggle Notes / Graph view", defaultAccel: "Mod+\\" },
  { id: "delete_note", section: "Memory & Sources", label: "Delete selected note or source", defaultAccel: "Mod+Backspace" },
];

export const KEYBINDING_DEF_MAP: Record<KeybindingActionId, KeybindingDef> = KEYBINDING_DEFS.reduce(
  (acc, def) => {
    acc[def.id] = def;
    return acc;
  },
  {} as Record<KeybindingActionId, KeybindingDef>
);

const STORAGE_CACHE_KEY = "memorydeck-keybindings-cache";

type Listener = () => void;
const listeners = new Set<Listener>();
let overridesState: Record<string, string> = (() => {
  try {
    const raw = localStorage.getItem(STORAGE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as Record<string, string>;
    }
  } catch {
    // ignore
  }
  return {};
})();
let recordingActive = false;

function emitChange() {
  for (const fn of listeners) fn();
}

export function setKeybindingRecording(active: boolean) {
  recordingActive = active;
}

export function isKeybindingRecording(): boolean {
  return recordingActive;
}

/** Hydrate overrides from Rust `~/.memorydeck/config.json` (and refresh fast local cache). */
export function hydrateKeybindings(overrides?: Record<string, string> | null) {
  const next: Record<string, string> = {};
  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (k in KEYBINDING_DEF_MAP && typeof v === "string") {
        const def = KEYBINDING_DEF_MAP[k as KeybindingActionId];
        const norm = v.trim();
        // Omit entries identical to default so overrides stay clean
        if (norm !== def.defaultAccel) {
          next[k] = norm;
        }
      }
    }
  }
  const prevJson = JSON.stringify(overridesState);
  const nextJson = JSON.stringify(next);
  if (prevJson === nextJson) return;
  overridesState = next;
  try {
    localStorage.setItem(STORAGE_CACHE_KEY, nextJson);
  } catch {
    // ignore
  }
  emitChange();
}

export function getKeybindingOverrides(): Record<string, string> {
  return { ...overridesState };
}

/** Return effective accelerator string for an action (`""` means explicitly unbound). */
export function getBinding(id: KeybindingActionId): string {
  if (Object.prototype.hasOwnProperty.call(overridesState, id)) {
    return overridesState[id];
  }
  return KEYBINDING_DEF_MAP[id].defaultAccel;
}

export function isCustomized(id: KeybindingActionId): boolean {
  return Object.prototype.hasOwnProperty.call(overridesState, id);
}

/** Map physical KeyboardEvent.code (immune to macOS Option dead-key remapping) to a canonical key name. */
export function normalizeEventKey(e: KeyboardEvent): string | null {
  const code = e.code || "";
  if (code.startsWith("Key") && code.length === 4) {
    return code.slice(3).toUpperCase();
  }
  if (code.startsWith("Digit") && code.length === 6) {
    return code.slice(5);
  }
  const codeMap: Record<string, string> = {
    Slash: "/",
    Backslash: "\\",
    Comma: ",",
    Period: ".",
    Semicolon: ";",
    Quote: "'",
    Minus: "-",
    Equal: "=",
    BracketLeft: "[",
    BracketRight: "]",
    Backquote: "`",
    Backspace: "Backspace",
    Delete: "Delete",
    Enter: "Enter",
    Space: "Space",
    Tab: "Tab",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
  };
  if (codeMap[code]) return codeMap[code];
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;

  const k = e.key;
  if (!k || k === "Meta" || k === "Control" || k === "Alt" || k === "Shift" || k === "CapsLock" || k === "Escape") {
    return null;
  }
  if (k === " ") return "Space";
  if (k.length === 1) return k.toUpperCase();
  if (
    k === "Backspace" ||
    k === "Delete" ||
    k === "Enter" ||
    k === "Tab" ||
    k.startsWith("Arrow") ||
    /^F([1-9]|1[0-2])$/.test(k)
  ) {
    return k;
  }
  return null;
}

export interface ParsedAccelerator {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

const isMacPlatform =
  typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

/** Convert a live KeyboardEvent into a canonical accelerator string for recording. */
export function recordEventToAccelerator(
  e: KeyboardEvent
): { ok: true; accel: string } | { ok: false; reason: "modifier_only" | "needs_modifier" | "cancel" } {
  if (e.key === "Escape") {
    return { ok: false, reason: "cancel" };
  }
  if (e.key === "Meta" || e.key === "Control" || e.key === "Alt" || e.key === "Shift") {
    return { ok: false, reason: "modifier_only" };
  }
  const key = normalizeEventKey(e);
  if (!key) {
    return { ok: false, reason: "modifier_only" };
  }
  const mod = isMacPlatform ? e.metaKey : e.ctrlKey;
  const ctrl = isMacPlatform ? e.ctrlKey : false;
  const alt = e.altKey;
  const shift = e.shiftKey;
  const isFn = /^F([1-9]|1[0-2])$/.test(key);

  if (!mod && !ctrl && !alt && !isFn) {
    return { ok: false, reason: "needs_modifier" };
  }

  const parts: string[] = [];
  if (mod) parts.push("Mod");
  if (ctrl) parts.push("Ctrl");
  if (alt) parts.push("Alt");
  if (shift) parts.push("Shift");
  parts.push(key);
  return { ok: true, accel: parts.join("+") };
}

export function parseAccelerator(accel: string): ParsedAccelerator | null {
  const trimmed = accel.trim();
  if (!trimmed) return null;
  const tokens = trimmed.split("+").map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return null;
  let mod = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let key = "";
  for (const t of tokens) {
    const low = t.toLowerCase();
    if (low === "mod" || low === "cmd" || low === "meta") mod = true;
    else if (low === "ctrl" || low === "control") ctrl = true;
    else if (low === "alt" || low === "opt" || low === "option") alt = true;
    else if (low === "shift") shift = true;
    else key = t.length === 1 ? t.toUpperCase() : t;
  }
  if (!key) return null;
  return { mod, ctrl, alt, shift, key };
}

/** Check if a KeyboardEvent matches the active binding for an action (returns false while recording). */
export function matchesBinding(e: KeyboardEvent, id: KeybindingActionId): boolean {
  if (recordingActive) return false;
  const accel = getBinding(id);
  const parsed = parseAccelerator(accel);
  if (!parsed) return false;

  const evKey = normalizeEventKey(e);
  if (!evKey || evKey.toLowerCase() !== parsed.key.toLowerCase()) return false;

  const evMod = isMacPlatform ? e.metaKey : e.ctrlKey;
  const evCtrl = isMacPlatform ? e.ctrlKey : false;

  // Backwards ergonomic tolerance on macOS when Ctrl isn't explicitly bound: only require exact modifiers
  if (evMod !== parsed.mod) return false;
  if (evCtrl !== parsed.ctrl) return false;
  if (e.altKey !== parsed.alt) return false;
  if (e.shiftKey !== parsed.shift) return false;
  return true;
}

const DISPLAY_KEY_MAP: Record<string, string> = {
  Backspace: "⌫",
  Delete: "⌦",
  Enter: "↵",
  Space: "Space",
  Tab: "⇥",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/** Format accelerator into individual keycap tokens (e.g. `["⌘", "⇧", "V"]`). */
export function formatBindingTokens(accel: string): string[] {
  const parsed = parseAccelerator(accel);
  if (!parsed) return [];
  const out: string[] = [];
  if (parsed.mod) out.push(isMacPlatform ? "⌘" : "Ctrl");
  if (parsed.ctrl) out.push(isMacPlatform ? "⌃" : "Ctrl");
  if (parsed.alt) out.push(isMacPlatform ? "⌥" : "Alt");
  if (parsed.shift) out.push(isMacPlatform ? "⇧" : "Shift");
  out.push(DISPLAY_KEY_MAP[parsed.key] ?? parsed.key);
  return out;
}

/** Format accelerator into compact inline text (e.g. `"⌘⇧V"` or `""` when unbound). */
export function formatBindingCompact(accel: string): string {
  const tokens = formatBindingTokens(accel);
  if (tokens.length === 0) return "";
  return isMacPlatform ? tokens.join("") : tokens.join("+");
}

/** Return another action currently using `accel`, if any. */
export function findConflict(
  accel: string,
  excludeId: KeybindingActionId
): KeybindingDef | null {
  const target = accel.trim().toLowerCase();
  if (!target) return null;
  for (const def of KEYBINDING_DEFS) {
    if (def.id === excludeId) continue;
    const current = getBinding(def.id).trim().toLowerCase();
    if (current && current === target) return def;
  }
  return null;
}

/** Reactive React hook that re-renders whenever user keybindings change. */
export function useKeybindings() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onChange = () => setTick((n) => n + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  return {
    overrides: overridesState,
    get: getBinding,
    compact: (id: KeybindingActionId) => formatBindingCompact(getBinding(id)),
    tokens: (id: KeybindingActionId) => formatBindingTokens(getBinding(id)),
    isCustomized,
    customizedCount: Object.keys(overridesState).length,
  };
}
