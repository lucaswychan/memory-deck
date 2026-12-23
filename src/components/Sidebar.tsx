import React from "react";
import {
  Activity,
  Blocks,
  BookOpen,
  GitBranch,
  Layers3,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { DashboardSnapshot } from "../types";

export type NavTab = "overview" | "registry" | "skills" | "activity" | "sync";

interface SidebarProps {
  active: NavTab;
  onSelect: (tab: NavTab) => void;
  snapshot: DashboardSnapshot | null;
  syncing: boolean;
  onSyncAll: () => void;
}

export function Sidebar({ active, onSelect, snapshot, syncing, onSyncAll }: SidebarProps) {
  const unhealthyCount =
    snapshot?.agents.filter((a) => a.enabled && (a.overall_status === "red" || a.overall_status === "amber"))
      .length ?? 0;
  const activeClaimsCount =
    snapshot?.claims.filter((c) => c.status === "in_progress").length ?? 0;
  const syncAlerts =
    (snapshot?.conflicts.length ?? 0) + (snapshot?.git.dirty_files.length ? 1 : 0);

  const items: { id: NavTab; label: string; icon: React.ReactNode; badge?: number; badgeTone?: string }[] = [
    {
      id: "overview",
      label: "Overview & Telemetry",
      icon: <Activity className="w-4 h-4" />,
      badge: unhealthyCount > 0 ? unhealthyCount : undefined,
      badgeTone: "bg-amber-500/20 text-amber-300 border-amber-500/30",
    },
    {
      id: "registry",
      label: "Agent Registry",
      icon: <Blocks className="w-4 h-4" />,
      badge: snapshot?.agents.filter((a) => a.enabled).length,
      badgeTone: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
    },
    {
      id: "skills",
      label: "Skills & Rules Matrix",
      icon: <BookOpen className="w-4 h-4" />,
      badge: snapshot?.skills.length,
      badgeTone: "bg-slate-800 text-slate-300 border-slate-700",
    },
    {
      id: "activity",
      label: "Activity & Claims",
      icon: <Sparkles className="w-4 h-4" />,
      badge: activeClaimsCount > 0 ? activeClaimsCount : undefined,
      badgeTone: "bg-sky-500/20 text-sky-300 border-sky-500/30",
    },
    {
      id: "sync",
      label: "Multi-Mac Sync & Git",
      icon: <GitBranch className="w-4 h-4" />,
      badge: syncAlerts > 0 ? syncAlerts : undefined,
      badgeTone:
        (snapshot?.conflicts.length ?? 0) > 0
          ? "bg-rose-500/20 text-rose-300 border-rose-500/30"
          : "bg-slate-800 text-slate-300 border-slate-700",
    },
  ];

  const isPrimary = snapshot?.config.machine_role === "primary_historian";

  return (
    <aside className="w-64 shrink-0 h-screen bg-[#0f1420] border-r border-slate-800/80 flex flex-col">
      {/* macOS traffic light drag area */}
      <div className="h-10 macos-drag shrink-0" />

      {/* Brand */}
      <div className="px-4 pb-4 border-b border-slate-800/70">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-sky-400 p-[1px] shadow-lg shadow-indigo-500/20">
            <div className="w-full h-full rounded-[11px] bg-[#101626] flex items-center justify-center">
              <Layers3 className="w-5 h-5 text-sky-300" />
            </div>
          </div>
          <div>
            <h1 className="text-[15px] font-semibold tracking-tight text-white leading-tight">
              MemoryDeck
            </h1>
            <p className="text-[11px] text-slate-400 font-mono truncate max-w-[155px]">
              {snapshot?.config.hostname ?? "Mac node"}
            </p>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2">
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-md border font-medium ${
              isPrimary
                ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                : "bg-sky-500/15 text-sky-300 border-sky-500/30"
            }`}
          >
            <ShieldCheck className="w-3 h-3" />
            {isPrimary ? "Primary Historian" : "Secondary Node"}
          </span>
          <span className="text-[10px] text-slate-500 font-mono">v0.1.0</span>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
        {items.map((item) => {
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-[13px] font-medium transition-all ${
                isActive
                  ? "bg-indigo-500/15 text-white border border-indigo-500/30 shadow-sm"
                  : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/50 border border-transparent"
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <span className={isActive ? "text-sky-300" : "text-slate-500"}>{item.icon}</span>
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined && (
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded-full border font-mono ${
                    item.badgeTone ?? "bg-slate-800 text-slate-300 border-slate-700"
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Footer Quick Sync */}
      <div className="p-3 border-t border-slate-800/70 space-y-2">
        <button
          onClick={onSyncAll}
          disabled={syncing}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 disabled:opacity-60 text-white text-xs font-semibold shadow-md shadow-indigo-900/30 transition-all cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
          {syncing ? "Syncing Agents…" : "Sync / Repair All"}
        </button>
        <div className="px-2 py-1.5 rounded-md bg-slate-900/70 border border-slate-800/80">
          <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
            Obsidian Vault
          </div>
          <div className="text-[11px] font-mono text-slate-300 truncate">
            {snapshot?.config.vault_path ?? "~/agent_vault"}
          </div>
        </div>
      </div>
    </aside>
  );
}
