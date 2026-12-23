import React, { useEffect, useRef, useState } from "react";
import {
  Blocks,
  BookOpen,
  GitBranch,
  GitCommitHorizontal,
  Home,
  Network,
  PlugZap,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, VaultSearchHit } from "../types";
import type { NavTab } from "./Sidebar";

interface CommandPaletteProps {
  snapshot: DashboardSnapshot;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onAutoDiscoverSyncAll: () => void;
  onConnectAgent: (agentId: string) => void;
  onSnapshotGit: () => void;
  onReindex: () => void;
}

export function CommandPalette({
  snapshot,
  onClose,
  onNavigate,
  onAutoDiscoverSyncAll,
  onConnectAgent,
  onSnapshotGit,
  onReindex,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<VaultSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.searchMcp(q);
        setHits(res.hits.slice(0, 5));
      } catch {
        setHits([]);
      } finally {
        setSearching(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  const actions = [
    {
      id: "sync",
      label: "Sync all detected agents",
      icon: <RefreshCw className="w-3.5 h-3.5" />,
      run: () => {
        onAutoDiscoverSyncAll();
        onClose();
      },
    },
    ...snapshot.unconnected_detected.map((a) => ({
      id: `connect-${a.id}`,
      label: `Connect ${a.display_name}`,
      icon: <PlugZap className="w-3.5 h-3.5" />,
      run: () => {
        onConnectAgent(a.id);
        onClose();
      },
    })),
    {
      id: "reindex",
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
            label: "Save Git snapshot",
            icon: <GitCommitHorizontal className="w-3.5 h-3.5" />,
            run: () => {
              onSnapshotGit();
              onClose();
            },
          },
        ]
      : []),
    { id: "go-home", label: "Go to Home", icon: <Home className="w-3.5 h-3.5" />, run: () => { onNavigate("home"); onClose(); } },
    { id: "go-agents", label: "Go to Agents", icon: <Blocks className="w-3.5 h-3.5" />, run: () => { onNavigate("agents"); onClose(); } },
    { id: "go-playbooks", label: "Go to Playbooks", icon: <BookOpen className="w-3.5 h-3.5" />, run: () => { onNavigate("playbooks"); onClose(); } },
    { id: "go-memory", label: "Go to Memory", icon: <Network className="w-3.5 h-3.5" />, run: () => { onNavigate("memory"); onClose(); } },
    { id: "go-sync", label: "Go to Sync", icon: <GitBranch className="w-3.5 h-3.5" />, run: () => { onNavigate("sync"); onClose(); } },
  ];

  const qLower = query.trim().toLowerCase();
  const filtered = qLower
    ? actions.filter((a) => a.label.toLowerCase().includes(qLower))
    : actions;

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
          {filtered.slice(0, 7).map((act) => (
            <button
              key={act.id}
              onClick={act.run}
              className="row-interactive w-full h-9 px-3 rounded-lg flex items-center gap-2.5 text-left text-xs font-medium cursor-pointer"
              style={{ color: "var(--ink)" }}
            >
              <span style={{ color: "var(--ink-3)" }}>{act.icon}</span>
              <span className="truncate">{act.label}</span>
            </button>
          ))}

          {(searching || hits.length > 0) && (
            <div className="pt-1.5 mt-1 border-t" style={{ borderColor: "var(--hairline)" }}>
              <div className="px-3 py-1 text-[11px]" style={{ color: "var(--ink-3)" }}>
                {searching ? "Searching…" : "Memory matches"}
              </div>
              {hits.map((h) => (
                <button
                  key={h.rel_path}
                  onClick={() => {
                    onNavigate("memory");
                    onClose();
                  }}
                  className="row-interactive w-full px-3 py-2 rounded-lg text-left cursor-pointer"
                >
                  <div className="text-xs font-medium truncate" style={{ color: "var(--ink)" }}>
                    {h.title}
                  </div>
                  <div className="text-[11px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                    {h.rel_path}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
