import React from "react";
import {
  Blocks,
  BookOpen,
  GitBranch,
  Home,
  Moon,
  Network,
  Search,
  Sun,
} from "lucide-react";
import type { DashboardSnapshot } from "../types";

export type NavTab = "home" | "agents" | "playbooks" | "memory" | "sync";

interface SidebarProps {
  active: NavTab;
  onSelect: (tab: NavTab) => void;
  snapshot: DashboardSnapshot | null;
  onOpenPalette: () => void;
  dark: boolean;
  onToggleTheme: () => void;
}

export function Sidebar({
  active,
  onSelect,
  snapshot,
  onOpenPalette,
  dark,
  onToggleTheme,
}: SidebarProps) {
  const newDetected = snapshot?.unconnected_detected.length ?? 0;
  const enabledCount = snapshot?.agents.filter((a) => a.enabled).length ?? 0;
  const conflicts = snapshot?.conflicts.length ?? 0;
  const dirtyGit = snapshot?.git.dirty_files.length ?? 0;

  const navItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: string; alert?: boolean }[] = [
    {
      id: "home",
      label: "Home",
      icon: <Home className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: newDetected > 0 ? `+${newDetected}` : undefined,
    },
    {
      id: "agents",
      label: "Agents",
      icon: <Blocks className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(enabledCount) : undefined,
    },
    {
      id: "playbooks",
      label: "Playbooks",
      icon: <BookOpen className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(snapshot.skills.length) : undefined,
    },
    {
      id: "memory",
      label: "Memory",
      icon: <Network className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(snapshot.knowledge_graph.nodes.length) : undefined,
    },
    {
      id: "sync",
      label: "Sync",
      icon: <GitBranch className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: conflicts > 0 ? `${conflicts}!` : dirtyGit > 0 ? String(dirtyGit) : undefined,
      alert: conflicts > 0,
    },
  ];

  return (
    <aside
      className="w-[216px] shrink-0 h-screen flex flex-col border-r"
      style={{ backgroundColor: "var(--sidebar)", borderColor: "var(--hairline)" }}
    >
      {/* Traffic lights drag & double-click zoom clearance */}
      <div data-tauri-drag-region className="h-10 macos-drag shrink-0" />

      <div className="px-3.5 pb-3">
        <div className="px-1.5 flex items-baseline justify-between">
          <span className="text-[14px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
            MemoryDeck
          </span>
          <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
            1.0
          </span>
        </div>

        <button
          onClick={onOpenPalette}
          className="mt-3 w-full h-8 px-2.5 rounded-lg flex items-center justify-between text-xs btn-subtle cursor-pointer"
          style={{ color: "var(--ink-2)" }}
        >
          <span className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5" style={{ color: "var(--ink-3)" }} />
            <span>Search</span>
          </span>
          <kbd className="text-[10.5px] tabular" style={{ color: "var(--ink-3)" }}>
            ⌘K
          </kbd>
        </button>
      </div>

      <nav className="flex-1 px-2.5 py-1 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => {
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              data-selected={isActive}
              className="row-interactive w-full h-8 px-2.5 rounded-lg flex items-center justify-between text-[13px] cursor-pointer"
              style={{
                color: isActive ? "var(--accent)" : "var(--ink-2)",
                fontWeight: isActive ? 560 : 450,
              }}
            >
              <span className="flex items-center gap-2.5 truncate">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined && (
                <span
                  className="text-[11px] tabular"
                  style={{
                    color: item.alert
                      ? "var(--err)"
                      : item.badge.startsWith("+")
                      ? "var(--ok)"
                      : isActive
                      ? "var(--accent)"
                      : "var(--ink-3)",
                  }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div
        className="px-3.5 py-3 border-t flex items-center justify-between"
        style={{ borderColor: "var(--hairline)" }}
      >
        <span className="text-[11px] font-mono truncate max-w-[140px]" style={{ color: "var(--ink-3)" }}>
          ~/agent_vault
        </span>
        <button
          onClick={onToggleTheme}
          title={dark ? "Switch to light mode" : "Switch to dark mode"}
          className="p-1.5 rounded-md btn-ghost cursor-pointer"
        >
          {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>
      </div>
    </aside>
  );
}
