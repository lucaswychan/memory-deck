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
  Sparkles,
  Stethoscope,
  X,
  Zap,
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
    }, 240);
    return () => clearTimeout(timer);
  }, [query]);

  const actions = [
    {
      id: "auto-sync",
      label: "Auto-Discover & Sync All Detected Agents (1-Click)",
      hint: "Enables newly installed agents & wires Rules + Skills + Hybrid MCP",
      icon: <Zap className="w-4 h-4 text-sky-400" />,
      run: () => {
        onAutoDiscoverSyncAll();
        onClose();
      },
    },
    {
      id: "sync-enabled",
      label: "Sync / Repair Enabled Agents",
      hint: "Zero-token OS symlinks + surgical config merge",
      icon: <RefreshCw className="w-4 h-4 text-indigo-400" />,
      run: () => {
        onSyncAll();
        onClose();
      },
    },
    ...snapshot.unconnected_detected.map((a) => ({
      id: `connect-${a.id}`,
      label: `Connect & Sync ${a.display_name}`,
      hint: `Detected on this Mac — 1-click wire into ~/agent_vault`,
      icon: <PlugZap className="w-4 h-4 text-emerald-400" />,
      run: () => {
        onConnectAgent(a.id);
        onClose();
      },
    })),
    {
      id: "reindex",
      label: "Re-Index Local Hybrid Search (FTS5 + Ollama Vectors)",
      hint: `${snapshot.ollama_status.indexed_vectors}/${snapshot.ollama_status.indexed_notes} vectorized`,
      icon: <Sparkles className="w-4 h-4 text-violet-400" />,
      run: () => {
        onReindex();
        onClose();
      },
    },
    {
      id: "probe-mcp",
      label: "Probe Local MCP Health",
      hint: "Verify stdio JSON-RPC handshake and tools/list",
      icon: <Stethoscope className="w-4 h-4 text-sky-400" />,
      run: () => {
        onCheckMcp();
        onClose();
      },
    },
    ...(snapshot.config.machine_role === "primary_historian"
      ? [
          {
            id: "snapshot",
            label: "Snapshot Vault to Git",
            hint: `${snapshot.git.dirty_files.length} dirty file(s) on primary_historian`,
            icon: <GitCommitHorizontal className="w-4 h-4 text-amber-400" />,
            run: () => {
              onSnapshotGit();
              onClose();
            },
          },
        ]
      : []),
    {
      id: "nav-overview",
      label: "Go to Overview & Telemetry",
      hint: "Agent cards, Hermes gauges, Hybrid search",
      icon: <Activity className="w-4 h-4 text-slate-400" />,
      run: () => {
        onNavigate("overview");
        onClose();
      },
    },
    {
      id: "nav-graph",
      label: "Go to Knowledge Graph & Memory Studio",
      hint: `${snapshot.knowledge_graph.nodes.length} nodes · ${snapshot.knowledge_graph.edges.length} links`,
      icon: <Network className="w-4 h-4 text-slate-400" />,
      run: () => {
        onNavigate("graph");
        onClose();
      },
    },
    {
      id: "nav-registry",
      label: "Go to Dynamic Agent Registry",
      hint: `${snapshot.agents.length} adapters · Backups & Restore`,
      icon: <Blocks className="w-4 h-4 text-slate-400" />,
      run: () => {
        onNavigate("registry");
        onClose();
      },
    },
    {
      id: "nav-skills",
      label: "Go to Skills & Rules Matrix",
      hint: `${snapshot.skills.length} portable playbooks`,
      icon: <BookOpen className="w-4 h-4 text-slate-400" />,
      run: () => {
        onNavigate("skills");
        onClose();
      },
    },
    {
      id: "nav-sync",
      label: "Go to Multi-Mac Sync & Git Historian",
      hint: "Syncthing, Conflicts, MacBook 1-liner",
      icon: <GitBranch className="w-4 h-4 text-slate-400" />,
      run: () => {
        onNavigate("sync");
        onClose();
      },
    },
  ];

  const qLower = query.trim().toLowerCase();
  const filteredActions = qLower
    ? actions.filter(
        (a) =>
          a.label.toLowerCase().includes(qLower) ||
          a.hint.toLowerCase().includes(qLower)
      )
    : actions;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-start justify-center pt-20 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl bg-[#101624] border border-slate-700/80 shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-3">
          <Search className="w-4 h-4 text-sky-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Run a command, connect a detected agent, or hybrid-search your vault…"
            className="flex-1 bg-transparent text-sm text-white placeholder:text-slate-500 focus:outline-none"
          />
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-500 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto p-2 space-y-3">
          {/* Quick Actions */}
          {filteredActions.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                Quick Actions
              </div>
              <div className="space-y-0.5">
                {filteredActions.slice(0, 7).map((act) => (
                  <button
                    key={act.id}
                    onClick={act.run}
                    className="w-full px-3 py-2 rounded-lg hover:bg-indigo-500/15 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {act.icon}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-100 truncate">
                          {act.label}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{act.hint}</div>
                      </div>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">↵</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Hybrid Vault Search Hits */}
          {(searching || hits.length > 0) && (
            <div>
              <div className="px-2.5 py-1 flex items-center justify-between text-[10px] uppercase tracking-wider font-semibold text-slate-500">
                <span>Vault Hybrid Memory Matches</span>
                {searchMode && (
                  <span className="font-mono text-sky-400 normal-case">{searchMode}</span>
                )}
              </div>
              {searching ? (
                <div className="px-3 py-2 text-xs text-slate-400">Searching local hybrid index…</div>
              ) : (
                <div className="space-y-1">
                  {hits.map((hit) => (
                    <button
                      key={hit.rel_path}
                      onClick={() => {
                        onNavigate("graph");
                        onClose();
                      }}
                      className="w-full px-3 py-2 rounded-lg hover:bg-slate-800/70 text-left cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-indigo-300 truncate">
                          {hit.title}
                        </span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 uppercase">
                          {hit.match_mode}
                          {hit.semantic_sim ? ` ${(hit.semantic_sim * 100).toFixed(0)}%` : ""}
                        </span>
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 truncate">
                        {hit.rel_path}
                      </div>
                      <div className="text-[11px] text-slate-300 line-clamp-1 mt-0.5">
                        {hit.snippet}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-4 py-2 border-t border-slate-800 bg-[#0b0f18] flex items-center justify-between text-[10px] font-mono text-slate-500">
          <span>MemoryDeck Command Palette · Native Rust Hybrid MCP</span>
          <span>ESC to close</span>
        </div>
      </div>
    </div>
  );
}
