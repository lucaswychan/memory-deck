import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Blocks,
  BookMarked,
  BookOpen,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  Home,
  Laptop,
  Moon,
  Network,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Sun,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, VaultSearchHit } from "../types";
import type { NavTab } from "./Sidebar";

interface CommandPaletteProps {
  snapshot: DashboardSnapshot;
  dark: boolean;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenVaultPath: (relPath: string) => void;
  onNewMemoryNote: () => void;
  onNewSource: () => void;
  onNewSkill: () => void;
  onToggleTheme: () => void;
  onAutoDiscoverSyncAll: () => void;
  onSyncAllDevices: () => void;
  onConnectAgent: (agentId: string) => void;
  onSnapshotGit: () => void;
  onReindex: () => void;
}

interface PaletteItem {
  id: string;
  group: "command" | "memory";
  label: string;
  subtitle?: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  snapshot,
  dark,
  onClose,
  onNavigate,
  onOpenVaultPath,
  onNewMemoryNote,
  onNewSource,
  onNewSkill,
  onToggleTheme,
  onAutoDiscoverSyncAll,
  onSyncAllDevices,
  onConnectAgent,
  onSnapshotGit,
  onReindex,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<VaultSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.searchMcp(q);
        if (!cancelled) setHits(res.hits.slice(0, 6));
      } catch {
        if (!cancelled) setHits([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: "new-note",
        group: "command",
        label: "New memory note",
        shortcut: "⌘N",
        icon: <Plus className="w-3.5 h-3.5" />,
        run: () => {
          onNewMemoryNote();
          onClose();
        },
      },
      {
        id: "new-source",
        group: "command",
        label: "New reference source",
        icon: <BookMarked className="w-3.5 h-3.5" />,
        run: () => {
          onNewSource();
          onClose();
        },
      },
      {
        id: "new-skill",
        group: "command",
        label: "Create new skill",
        icon: <Plus className="w-3.5 h-3.5" />,
        run: () => {
          onNewSkill();
          onClose();
        },
      },
      {
        id: "sync-devices",
        group: "command",
        label: "Sync all devices",
        icon: <Laptop className="w-3.5 h-3.5" />,
        run: () => {
          onSyncAllDevices();
          onClose();
        },
      },
      {
        id: "sync",
        group: "command",
        label: "Sync all detected agents",
        icon: <RefreshCw className="w-3.5 h-3.5" />,
        run: () => {
          onAutoDiscoverSyncAll();
          onClose();
        },
      },
      ...snapshot.unconnected_detected.map((a) => ({
        id: `connect-${a.id}`,
        group: "command" as const,
        label: `Connect ${a.display_name}`,
        icon: <PlugZap className="w-3.5 h-3.5" />,
        run: () => {
          onConnectAgent(a.id);
          onClose();
        },
      })),
      {
        id: "toggle-theme",
        group: "command",
        label: dark ? "Switch to light mode" : "Switch to dark mode",
        icon: dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />,
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        id: "reindex",
        group: "command",
        label: "Refresh local search index",
        icon: <Search className="w-3.5 h-3.5" />,
        run: () => {
          onReindex();
          onClose();
        },
      },
      ...(snapshot.config.machine_role === "primary_historian"
        ? [
            {
              id: "snapshot",
              group: "command" as const,
              label: "Save Git snapshot",
              icon: <GitCommitHorizontal className="w-3.5 h-3.5" />,
              run: () => {
                onSnapshotGit();
                onClose();
              },
            },
          ]
        : []),
      { id: "go-home", group: "command", label: "Go to Home", shortcut: "⌘1", icon: <Home className="w-3.5 h-3.5" />, run: () => { onNavigate("home"); onClose(); } },
      { id: "go-agents", group: "command", label: "Go to Agents", shortcut: "⌘2", icon: <Blocks className="w-3.5 h-3.5" />, run: () => { onNavigate("agents"); onClose(); } },
      { id: "go-playbooks", group: "command", label: "Go to Playbooks", shortcut: "⌘3", icon: <BookOpen className="w-3.5 h-3.5" />, run: () => { onNavigate("playbooks"); onClose(); } },
      { id: "go-memory", group: "command", label: "Go to Memory", shortcut: "⌘4", icon: <Network className="w-3.5 h-3.5" />, run: () => { onNavigate("memory"); onClose(); } },
      { id: "go-sources", group: "command", label: "Go to Sources", shortcut: "⌘5", icon: <BookMarked className="w-3.5 h-3.5" />, run: () => { onNavigate("sources"); onClose(); } },
      { id: "go-devices", group: "command", label: "Go to Devices", shortcut: "⌘6", icon: <Laptop className="w-3.5 h-3.5" />, run: () => { onNavigate("devices"); onClose(); } },
      { id: "go-sync", group: "command", label: "Go to Sync", shortcut: "⌘7", icon: <GitBranch className="w-3.5 h-3.5" />, run: () => { onNavigate("sync"); onClose(); } },
    ];

    const qLower = query.trim().toLowerCase();
    const filteredActions = (qLower
      ? actions.filter((a) => a.label.toLowerCase().includes(qLower))
      : actions
    ).slice(0, 7);

    const hitItems: PaletteItem[] = hits.map((h) => ({
      id: `hit-${h.rel_path}`,
      group: "memory",
      label: h.title,
      subtitle: h.rel_path,
      icon: <FileText className="w-3.5 h-3.5" />,
      run: () => {
        onOpenVaultPath(h.rel_path);
        onClose();
      },
    }));

    return [...filteredActions, ...hitItems];
  }, [
    snapshot,
    dark,
    query,
    hits,
    onNewMemoryNote,
    onNewSource,
    onNewSkill,
    onToggleTheme,
    onAutoDiscoverSyncAll,
    onSyncAllDevices,
    onConnectAgent,
    onReindex,
    onSnapshotGit,
    onNavigate,
    onOpenVaultPath,
    onClose,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, hits.length]);

  useEffect(() => {
    const el = itemRefs.current[selectedIdx];
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (items.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (i + 1) % items.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (i - 1 + items.length) % items.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        items[selectedIdx]?.run();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, selectedIdx, onClose]);

  const commandItems = items.filter((i) => i.group === "command");
  const memoryItems = items.filter((i) => i.group === "memory");

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 flex items-start justify-center pt-20 p-4"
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
        <div className="px-4 py-3 border-b flex items-center gap-3" style={{ borderColor: "var(--hairline)" }}>
          <Search className="w-4 h-4 shrink-0" style={{ color: "var(--ink-3)" }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command or search memory…"
            className="flex-1 bg-transparent text-[13.5px] focus:outline-none"
            style={{ color: "var(--ink)" }}
          />
          <button onClick={onClose} className="p-1 rounded btn-ghost cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-1.5 space-y-1">
          {commandItems.map((act, idx) => (
            <button
              key={act.id}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              data-selected={selectedIdx === idx}
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={act.run}
              className="row-interactive w-full h-9 px-3 rounded-lg flex items-center justify-between gap-2.5 text-left text-xs font-medium cursor-pointer"
              style={{ color: selectedIdx === idx ? "var(--accent)" : "var(--ink)" }}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span style={{ color: selectedIdx === idx ? "var(--accent)" : "var(--ink-3)" }}>{act.icon}</span>
                <span className="truncate">{act.label}</span>
              </span>
              {act.shortcut && (
                <kbd className="text-[10.5px] font-mono tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                  {act.shortcut}
                </kbd>
              )}
            </button>
          ))}

          {(searching || memoryItems.length > 0) && (
            <div className="pt-1.5 mt-1 border-t" style={{ borderColor: "var(--hairline)" }}>
              <div className="px-3 py-1 text-[11px]" style={{ color: "var(--ink-3)" }}>
                {searching ? "Searching…" : "Memory matches"}
              </div>
              {memoryItems.map((m, mIdx) => {
                const flatIdx = commandItems.length + mIdx;
                const isSel = selectedIdx === flatIdx;
                return (
                  <button
                    key={m.id}
                    ref={(el) => {
                      itemRefs.current[flatIdx] = el;
                    }}
                    data-selected={isSel}
                    onMouseEnter={() => setSelectedIdx(flatIdx)}
                    onClick={m.run}
                    className="row-interactive w-full px-3 py-2 rounded-lg flex items-start gap-2.5 text-left cursor-pointer"
                  >
                    <span className="mt-0.5 shrink-0" style={{ color: isSel ? "var(--accent)" : "var(--ink-3)" }}>
                      {m.icon}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-xs font-medium truncate"
                        style={{ color: isSel ? "var(--accent)" : "var(--ink)" }}
                      >
                        {m.label}
                      </div>
                      <div className="text-[11px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                        {m.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {!searching && items.length === 0 && (
            <div className="py-8 text-center text-xs" style={{ color: "var(--ink-3)" }}>
              No matching commands or memory notes
            </div>
          )}
        </div>

        <div
          className="px-4 py-2 border-t flex items-center justify-between text-[11px]"
          style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}
        >
          <span>↑↓ navigate · ↵ open</span>
          <span>esc close</span>
        </div>
      </div>
    </div>
  );
}
