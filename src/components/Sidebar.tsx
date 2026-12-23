import React from "react";
import {
  Activity,
  Blocks,
  BookOpen,
  GitBranch,
  Moon,
  Network,
  RefreshCw,
  Search,
  ScrollText,
  Sun,
} from "lucide-react";
import type { DashboardSnapshot } from "../types";

export type NavTab = "overview" | "graph" | "registry" | "skills" | "activity" | "sync";

interface SidebarProps {
  active: NavTab;
  onSelect: (tab: NavTab) => void;
  snapshot: DashboardSnapshot | null;
  syncing: boolean;
  onAutoDiscoverSyncAll: () => void;
  onOpenPalette: () => void;
  dark: boolean;
  onToggleTheme: () => void;
}

export function Sidebar({
  active,
  onSelect,
  snapshot,
  syncing,
  onAutoDiscoverSyncAll,
  onOpenPalette,
  dark,
  onToggleTheme,
}: SidebarProps) {
  const newDetected = snapshot?.unconnected_detected.length ?? 0;
  const activeClaims = snapshot?.claims.filter((c) => c.status === "in_progress").length ?? 0;
  const conflicts = snapshot?.conflicts.length ?? 0;
  const dirtyGit = snapshot?.git.dirty_files.length ?? 0;

  const navItems: { id: NavTab; label: string; icon: React.ReactNode; count?: string }[] = [
    {
      id: "overview",
      label: "Overview",
      icon: <Activity className="w-4 h-4" strokeWidth={1.75} />,
      count: newDetected > 0 ? `+${newDetected}` : undefined,
    },
    {
      id: "graph",
      label: "Knowledge graph",
      icon: <Network className="w-4 h-4" strokeWidth={1.75} />,
      count: snapshot ? String(snapshot.knowledge_graph.nodes.length) : undefined,
    },
    {
      id: "registry",
      label: "Agents",
      icon: <Blocks className="w-4 h-4" strokeWidth={1.75} />,
      count: snapshot ? String(snapshot.agents.filter((a) => a.enabled).length) : undefined,
    },
    {
      id: "skills",
      label: "Playbooks & rules",
      icon: <BookOpen className="w-4 h-4" strokeWidth={1.75} />,
      count: snapshot ? String(snapshot.skills.length) : undefined,
    },
    {
      id: "activity",
      label: "Activity & locks",
      icon: <ScrollText className="w-4 h-4" strokeWidth={1.75} />,
      count: activeClaims > 0 ? String(activeClaims) : undefined,
    },
    {
      id: "sync",
      label: "Sync & Git",
      icon: <GitBranch className="w-4 h-4" strokeWidth={1.75} />,
      count: conflicts > 0 ? `${conflicts}!` : dirtyGit > 0 ? String(dirtyGit) : undefined,
    },
  ];

  const isPrimary = snapshot?.config.machine_role === "primary_historian";

  return (
    <aside
      className="w-56 shrink-0 h-screen flex flex-col border-r"
      style={{ backgroundColor: "var(--sidebar)", borderColor: "var(--hairline)" }}
    >
      {/* Native macOS traffic light drag zone */}
      <div className="h-10 macos-drag shrink-0" />

      {/* Identity */}
      <div className="px-4 pb-3">
        <div className="flex items-baseline justify-between">
          <span className="text-[15px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
            MemoryDeck
          </span>
          <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
            0.3
          </span>
        </div>
        <div className="mt-0.5 text-[11px] truncate" style={{ color: "var(--ink-2)" }}>
          {snapshot?.config.hostname ?? "Mac"} ({isPrimary ? "Historian" : "Secondary"})
        </div>

        {/* Search / Command trigger */}
        <button
          onClick={onOpenPalette}
          className="mt-3 w-full h-8 px-2.5 rounded-md border flex items-center justify-between text-xs transition-colors cursor-pointer"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--hairline)",
            color: "var(--ink-2)",
          }}
        >
          <span className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5" style={{ color: "var(--ink-3)" }} />
            <span>Search or jump</span>
          </span>
          <kbd
            className="text-[10px] font-mono px-1 py-0.5 rounded"
            style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-3)" }}
          >
            ⌘K
          </kbd>
        </button>
      </div>

      {/* Source list nav */}
      <nav className="flex-1 px-2.5 py-2 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => {
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              className="w-full h-8 px-2.5 rounded-md flex items-center justify-between text-[13px] transition-colors cursor-pointer"
              style={{
                backgroundColor: isActive ? "var(--accent-soft)" : "transparent",
                color: isActive ? "var(--accent)" : "var(--ink-2)",
                fontWeight: isActive ? 600 : 450,
              }}
            >
              <span className="flex items-center gap-2.5 truncate">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {item.count !== undefined && (
                <span
                  className="text-[11px] tabular"
                  style={{
                    color: item.count.startsWith("+")
                      ? "var(--ok)"
                      : item.count.endsWith("!")
                      ? "var(--err)"
                      : isActive
                      ? "var(--accent)"
                      : "var(--ink-3)",
                  }}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Footer actions */}
      <div
        className="p-3 border-t space-y-2"
        style={{ borderColor: "var(--hairline)" }}
      >
        <button
          onClick={onAutoDiscoverSyncAll}
          disabled={syncing}
          className="w-full h-8 px-3 rounded-md text-xs font-medium text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-55"
          style={{ backgroundColor: "var(--accent)" }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
          <span>{syncing ? "Syncing agents…" : "Sync all agents"}</span>
        </button>

        <div className="flex items-center justify-between px-1 pt-0.5">
          <span className="text-[11px] font-mono truncate max-w-[140px]" style={{ color: "var(--ink-3)" }}>
            ~/agent_vault
          </span>
          <button
            onClick={onToggleTheme}
            title={dark ? "Switch to Daylight" : "Switch to Graphite Dark"}
            className="p-1.5 rounded-md transition-colors cursor-pointer hover:opacity-80"
            style={{ color: "var(--ink-2)" }}
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </aside>
  );
}
