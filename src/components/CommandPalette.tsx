import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownCircle,
  Blocks,
  BookMarked,
  BookOpen,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  Home,
  Keyboard,
  Laptop,
  Moon,
  Network,
  PanelLeft,
  Pin,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, VaultSearchHit } from "../types";
import type { NavTab } from "./Sidebar";
import { useKeybindings } from "../utils/keybindings";
import { SnippetText } from "./NoteFindBar";

interface CommandPaletteProps {
  snapshot: DashboardSnapshot;
  dark: boolean;
  initialQuery?: string;
  sidebarCollapsed: boolean;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onOpenVaultPath: (relPath: string, findQuery?: string) => void;
  onNewMemoryNote: () => void;
  onNewSource: () => void;
  onNewSkill: () => void;
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onOpenConsolidate: () => void;
  onCheckForUpdates: () => void;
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
  snippet?: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  snapshot,
  dark,
  initialQuery = "",
  sidebarCollapsed,
  onClose,
  onNavigate,
  onOpenVaultPath,
  onNewMemoryNote,
  onNewSource,
  onNewSkill,
  onToggleTheme,
  onToggleSidebar,
  onOpenSettings,
  onOpenShortcuts,
  onOpenConsolidate,
  onCheckForUpdates,
  onAutoDiscoverSyncAll,
  onSyncAllDevices,
  onConnectAgent,
  onSnapshotGit,
  onReindex,
}: CommandPaletteProps) {
  const [query, setQuery] = useState(initialQuery);
  const [hits, setHits] = useState<VaultSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const kb = useKeybindings();
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    inputRef.current?.focus();
    const len = inputRef.current?.value.length ?? 0;
    inputRef.current?.setSelectionRange(len, len);
  }, [initialQuery]);

  const isCommandOnlyMode = query.trimStart().startsWith(">");
  const normalizedQuery = isCommandOnlyMode ? query.trimStart().slice(1).trim() : query.trim();

  useEffect(() => {
    if (isCommandOnlyMode || normalizedQuery.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.searchMcp(normalizedQuery);
        if (!cancelled) setHits(res.hits.slice(0, 10));
      } catch {
        if (!cancelled) setHits([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isCommandOnlyMode, normalizedQuery]);

  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: "new-note",
        group: "command",
        label: "New memory note",
        shortcut: kb.compact("new_item") || undefined,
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
        id: "consolidate-memory",
        group: "command",
        label: "Consolidate memory (Dream / Deep Dream)",
        subtitle: "Draft quick updates or run Deep Dream across all older notes",
        icon: <Sparkles className="w-3.5 h-3.5" />,
        run: () => {
          onClose();
          onOpenConsolidate();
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
        id: "toggle-sidebar",
        group: "command",
        label: sidebarCollapsed ? "Show primary sidebar" : "Hide primary sidebar",
        shortcut: kb.compact("toggle_sidebar") || undefined,
        icon: <PanelLeft className="w-3.5 h-3.5" />,
        run: () => {
          onToggleSidebar();
          onClose();
        },
      },
      {
        id: "open-settings",
        group: "command",
        label: "Open Settings (Appearance, Liquid Glass & Sync)",
        shortcut: kb.compact("open_settings") || undefined,
        icon: <Settings className="w-3.5 h-3.5" />,
        run: () => {
          onClose();
          onOpenSettings();
        },
      },
      {
        id: "check-updates",
        group: "command",
        label: "Check for MemoryDeck updates",
        subtitle: snapshot.app_version ?? "1.0.10",
        icon: <ArrowDownCircle className="w-3.5 h-3.5" />,
        run: () => {
          onClose();
          onCheckForUpdates();
        },
      },
      {
        id: "shortcuts",
        group: "command",
        label: "Keyboard shortcuts",
        shortcut: kb.compact("open_shortcuts") || undefined,
        icon: <Keyboard className="w-3.5 h-3.5" />,
        run: () => {
          onClose();
          onOpenShortcuts();
        },
      },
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
      { id: "go-home", group: "command", label: "Go to Home", shortcut: kb.compact("tab_home") || undefined, icon: <Home className="w-3.5 h-3.5" />, run: () => { onNavigate("home"); onClose(); } },
      { id: "go-agents", group: "command", label: "Go to Apps & Agents", shortcut: kb.compact("tab_agents") || undefined, icon: <Blocks className="w-3.5 h-3.5" />, run: () => { onNavigate("agents"); onClose(); } },
      { id: "go-playbooks", group: "command", label: "Go to Rules & Skills", shortcut: kb.compact("tab_playbooks") || undefined, icon: <BookOpen className="w-3.5 h-3.5" />, run: () => { onNavigate("playbooks"); onClose(); } },
      { id: "go-memory", group: "command", label: "Go to Memory", shortcut: kb.compact("tab_memory") || undefined, icon: <Network className="w-3.5 h-3.5" />, run: () => { onNavigate("memory"); onClose(); } },
      { id: "go-sources", group: "command", label: "Go to Sources", shortcut: kb.compact("tab_sources") || undefined, icon: <BookMarked className="w-3.5 h-3.5" />, run: () => { onNavigate("sources"); onClose(); } },
      { id: "go-devices", group: "command", label: "Go to Devices", shortcut: kb.compact("tab_devices") || undefined, icon: <Laptop className="w-3.5 h-3.5" />, run: () => { onNavigate("devices"); onClose(); } },
      { id: "go-sync", group: "command", label: "Go to Sync & Journals", shortcut: kb.compact("tab_sync") || undefined, icon: <GitBranch className="w-3.5 h-3.5" />, run: () => { onNavigate("sync"); onClose(); } },
    ];

    const qLower = normalizedQuery.toLowerCase();
    const maxActions = isCommandOnlyMode ? 14 : qLower ? 7 : 5;
    const filteredActions = (qLower
      ? actions.filter(
          (a) =>
            a.label.toLowerCase().includes(qLower) ||
            (a.subtitle?.toLowerCase().includes(qLower) ?? false)
        )
      : actions
    ).slice(0, maxActions);

    let hitItems: PaletteItem[] = [];
    if (!isCommandOnlyMode) {
      if (hits.length > 0) {
        hitItems = hits.map((h) => ({
          id: `hit-${h.rel_path}`,
          group: "memory",
          label: h.title,
          subtitle: h.rel_path,
          snippet: h.snippet,
          icon: <FileText className="w-3.5 h-3.5" />,
          run: () => {
            onOpenVaultPath(h.rel_path, normalizedQuery || undefined);
            onClose();
          },
        }));
      } else if (!qLower) {
        // Show pinned & recent notes immediately on empty ⌘P / ⌘K Quick Open
        const pinnedSet = new Set(snapshot.config.pinned_paths ?? []);
        const nodeByPath = new Map(snapshot.knowledge_graph.nodes.map((n) => [n.rel_path, n]));
        const quickList: PaletteItem[] = [];
        for (const p of snapshot.config.pinned_paths ?? []) {
          const node = nodeByPath.get(p);
          if (!node) continue;
          quickList.push({
            id: `pin-${p}`,
            group: "memory",
            label: node.label,
            subtitle: p,
            icon: <Pin className="w-3.5 h-3.5" />,
            run: () => {
              onOpenVaultPath(p);
              onClose();
            },
          });
        }
        const recent = [...snapshot.memory_notes, ...snapshot.sources]
          .sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""))
          .filter((n) => !pinnedSet.has(n.rel_path))
          .slice(0, Math.max(0, 6 - quickList.length));
        for (const r of recent) {
          quickList.push({
            id: `recent-${r.rel_path}`,
            group: "memory",
            label: r.title,
            subtitle: r.rel_path,
            icon: <FileText className="w-3.5 h-3.5" />,
            run: () => {
              onOpenVaultPath(r.rel_path);
              onClose();
            },
          });
        }
        hitItems = quickList;
      }
    }

    return [...filteredActions, ...hitItems];
  }, [
    snapshot,
    dark,
    sidebarCollapsed,
    isCommandOnlyMode,
    normalizedQuery,
    hits,
    onNewMemoryNote,
    onNewSource,
    onNewSkill,
    onOpenConsolidate,
    onToggleTheme,
    onToggleSidebar,
    onOpenSettings,
    onOpenShortcuts,
    onCheckForUpdates,
    onAutoDiscoverSyncAll,
    onSyncAllDevices,
    onConnectAgent,
    onReindex,
    onSnapshotGit,
    onNavigate,
    onOpenVaultPath,
    onClose,
    kb,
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
        e.stopImmediatePropagation();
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
      data-modal="true"
      onClick={onClose}
      className="glass-modal-veil fixed inset-0 z-50 flex items-start justify-center pt-20 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-panel glass-bevel w-full max-w-lg rounded-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b flex items-center gap-3" style={{ borderColor: "var(--hairline)" }}>
          <Search className="w-4 h-4 shrink-0" style={{ color: "var(--ink-3)" }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isCommandOnlyMode ? "Type a command…" : "Search memory notes or type > for commands…"}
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
              className="glass-nav-item w-full h-9 px-3 rounded-[10px] flex items-center justify-between gap-2.5 text-left text-xs font-medium cursor-pointer"
              style={{ color: selectedIdx === idx ? "var(--accent)" : "var(--ink)" }}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span style={{ color: selectedIdx === idx ? "var(--accent)" : "var(--ink-3)" }}>{act.icon}</span>
                <span className="truncate">{act.label}</span>
                {act.subtitle && (
                  <span className="text-[11px] font-normal truncate" style={{ color: "var(--ink-3)" }}>
                    {act.subtitle}
                  </span>
                )}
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
                {searching ? "Searching…" : normalizedQuery ? "Memory matches" : "Pinned & recent"}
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
                    className="glass-nav-item w-full px-3 py-2 rounded-[10px] flex items-start gap-2.5 text-left cursor-pointer"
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
                      {m.snippet && (
                        <div className="text-[11px] line-clamp-2 mt-0.5 leading-[1.45]" style={{ color: "var(--ink-2)" }}>
                          <SnippetText snippet={m.snippet} />
                        </div>
                      )}
                      <div className="text-[10.5px] font-mono truncate mt-0.5" style={{ color: "var(--ink-3)" }}>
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
          <span>↑↓ navigate · ↵ open · &gt; commands</span>
          <span>{[kb.compact("command_palette"), "esc"].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
    </div>
  );
}
