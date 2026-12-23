import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  Blocks,
  BookOpen,
  GitBranch,
  GitCommitHorizontal,
  Network,
  PlugZap,
  RefreshCw,
  Search,
  Stethoscope,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, VaultSearchHit } from "../types";
import type { NavTab } from "./Sidebar";

interface CommandPaletteProps {
  snapshot: DashboardSnapshot;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onSyncAll: () => void;
  onAutoDiscoverSyncAll: () => void;
  onConnectAgent: (agentId: string) => void;
  onCheckMcp: () => void;
  onSnapshotGit: () => void;
  onReindex: () => void;
}

export function CommandPalette({
  snapshot,
  onClose,
  onNavigate,
  onSyncAll,
  onAutoDiscoverSyncAll,
  onConnectAgent,
  onCheckMcp,
  onSnapshotGit,
  onReindex,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<VaultSearchHit[]>([]);
  const [searchMode, setSearchMode] = useState<string | null>(null);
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
      setSearchMode(null);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.searchMcp(q);
        setHits(res.hits.slice(0, 5));
        setSearchMode(res.search_mode);
      } catch {
        setHits([]);
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [query]);

  const actions = [
    {
      id: "auto-sync",
      label: "Sync all detected agents",
      hint: "Enable installed agents and link rules, skills, and MCP",
      icon: <RefreshCw className="w-4 h-4" />,
      run: () => {
        onAutoDiscoverSyncAll();
        onClose();
      },
    },
    ...snapshot.unconnected_detected.map((a) => ({
      id: `connect-${a.id}`,
      label: `Connect ${a.display_name}`,
      hint: "Enable and sync into ~/agent_vault",
      icon: <PlugZap className="w-4 h-4" />,
      run: () => {
        onConnectAgent(a.id);
        onClose();
      },
    })),
    {
      id: "repair",
      label: "Repair enabled agents",
      hint: "Re-verify symlinks and config files",
      icon: <RefreshCw className="w-4 h-4" />,
      run: () => {
        onSyncAll();
        onClose();
      },
    },
    {
      id: "reindex",
      label: "Refresh local search index",
      hint: `${snapshot.ollama_status.indexed_vectors} of ${snapshot.ollama_status.indexed_notes} notes vectorized`,
      icon: <Search className="w-4 h-4" />,
      run: () => {
        onReindex();
        onClose();
      },
    },
    {
      id: "probe",
      label: "Check MCP search health",
      hint: "Verify stdio JSON-RPC handshake",
      icon: <Stethoscope className="w-4 h-4" />,
      run: () => {
        onCheckMcp();
        onClose();
      },
    },
    ...(snapshot.config.machine_role === "primary_historian"
      ? [
          {
            id: "snapshot",
            label: "Snapshot vault to Git",
            hint: `${snapshot.git.dirty_files.length} changed files`,
            icon: <GitCommitHorizontal className="w-4 h-4" />,
            run: () => {
              onSnapshotGit();
              onClose();
            },
          },
        ]
      : []),
    { id: "nav-overview", label: "Go to Overview", hint: "", icon: <Activity className="w-4 h-4" />, run: () => { onNavigate("overview"); onClose(); } },
    { id: "nav-graph", label: "Go to Knowledge graph", hint: "", icon: <Network className="w-4 h-4" />, run: () => { onNavigate("graph"); onClose(); } },
    { id: "nav-registry", label: "Go to Agents", hint: "", icon: <Blocks className="w-4 h-4" />, run: () => { onNavigate("registry"); onClose(); } },
    { id: "nav-skills", label: "Go to Playbooks & rules", hint: "", icon: <BookOpen className="w-4 h-4" />, run: () => { onNavigate("skills"); onClose(); } },
    { id: "nav-sync", label: "Go to Sync & Git", hint: "", icon: <GitBranch className="w-4 h-4" />, run: () => { onNavigate("sync"); onClose(); } },
  ];

  const qLower = query.trim().toLowerCase();
  const filteredActions = qLower
    ? actions.filter(
        (a) => a.label.toLowerCase().includes(qLower) || a.hint.toLowerCase().includes(qLower)
      )
    : actions;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/35 flex items-start justify-center pt-20 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-xl border shadow-2xl overflow-hidden"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline-strong)" }}
      >
        <div className="px-4 py-3 border-b flex items-center gap-3" style={{ borderColor: "var(--hairline)" }}>
          <Search className="w-4 h-4 shrink-0" style={{ color: "var(--ink-3)" }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Run a command or search notes in ~/agent_vault…"
            className="flex-1 bg-transparent text-sm focus:outline-none"
            style={{ color: "var(--ink)" }}
          />
          <button onClick={onClose} className="p-1 cursor-pointer" style={{ color: "var(--ink-3)" }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2 space-y-2">
          {filteredActions.slice(0, 7).map((act) => (
            <button
              key={act.id}
              onClick={act.run}
              className="w-full px-3 py-2 rounded-md flex items-center gap-3 text-left transition-colors cursor-pointer hover:opacity-85"
              style={{ backgroundColor: "transparent", color: "var(--ink)" }}
              onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "var(--surface-subtle)")}
              onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
            >
              <span style={{ color: "var(--ink-2)" }}>{act.icon}</span>
              <div className="min-w-0">
                <div className="text-xs font-medium truncate">{act.label}</div>
                {act.hint && (
                  <div className="text-[11px] truncate" style={{ color: "var(--ink-3)" }}>
                    {act.hint}
                  </div>
                )}
              </div>
            </button>
          ))}

          {(searching || hits.length > 0) && (
            <div className="pt-2 border-t" style={{ borderColor: "var(--hairline)" }}>
              <div className="px-3 py-1 flex items-center justify-between text-[11px]" style={{ color: "var(--ink-3)" }}>
                <span>Vault matches</span>
                {searchMode && <span>{searchMode}</span>}
              </div>
              {searching ? (
                <div className="px-3 py-2 text-xs" style={{ color: "var(--ink-3)" }}>Searching…</div>
              ) : (
                hits.map((hit) => (
                  <button
                    key={hit.rel_path}
                    onClick={() => {
                      onNavigate("graph");
                      onClose();
                    }}
                    className="w-full px-3 py-2 rounded-md text-left cursor-pointer"
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "var(--surface-subtle)")}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-medium truncate" style={{ color: "var(--ink)" }}>
                        {hit.title}
                      </span>
                      <span className="text-[10px] tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                        {hit.match_mode}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                      {hit.rel_path}
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
