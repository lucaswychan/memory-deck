import React from "react";
import {
  ArrowDownCircle,
  Blocks,
  BookMarked,
  BookOpen,
  GitBranch,
  Home,
  Laptop,
  Moon,
  Network,
  PanelLeftClose,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import type { DashboardSnapshot, UpdateInfo } from "../types";
import { useKeybindings } from "../utils/keybindings";
import { LiquidGlassTrack } from "./LiquidGlassTrack";

export type NavTab = "home" | "agents" | "playbooks" | "memory" | "sources" | "devices" | "sync";

interface SidebarProps {
  active: NavTab;
  onSelect: (tab: NavTab) => void;
  snapshot: DashboardSnapshot | null;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  dark: boolean;
  onToggleTheme: () => void;
  playbooksDirty?: boolean;
  memoryDirty?: boolean;
  sourcesDirty?: boolean;
  updateInfo?: UpdateInfo | null;
  onOpenUpdate?: () => void;
}

function formatShortPath(p?: string): string {
  if (!p) return "~/agent_memory";
  return p.replace(/^\/Users\/[^/]+/, "~");
}

export function Sidebar({
  active,
  onSelect,
  snapshot,
  onOpenPalette,
  onOpenSettings,
  onToggleSidebar,
  dark,
  onToggleTheme,
  playbooksDirty = false,
  memoryDirty = false,
  sourcesDirty = false,
  updateInfo = null,
  onOpenUpdate,
}: SidebarProps) {
  const kb = useKeybindings();
  const newDetected = snapshot?.unconnected_detected.length ?? 0;
  const enabledCount = snapshot?.agents.filter((a) => a.enabled).length ?? 0;
  const conflicts = snapshot?.conflicts.length ?? 0;
  const dirtyGit = snapshot?.git.dirty_files.length ?? 0;

  const navItems: {
    id: NavTab;
    label: string;
    shortcut: string;
    icon: React.ReactNode;
    badge?: string;
    alert?: boolean;
    dot?: boolean;
  }[] = [
    {
      id: "home",
      label: "Home",
      shortcut: kb.compact("tab_home"),
      icon: <Home className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: newDetected > 0 ? `+${newDetected}` : undefined,
    },
    {
      id: "agents",
      label: "Apps & Agents",
      shortcut: kb.compact("tab_agents"),
      icon: <Blocks className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(enabledCount + snapshot.chat_apps.filter((c) => c.live_memory_connected).length) : undefined,
    },
    {
      id: "playbooks",
      label: "Rules & Skills",
      shortcut: kb.compact("tab_playbooks"),
      icon: <BookOpen className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(snapshot.skills.length) : undefined,
      dot: playbooksDirty,
    },
    {
      id: "memory",
      label: "Memory",
      shortcut: kb.compact("tab_memory"),
      icon: <Network className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(snapshot.memory_notes.length + snapshot.journals.length) : undefined,
      dot: memoryDirty,
    },
    {
      id: "sources",
      label: "Sources",
      shortcut: kb.compact("tab_sources"),
      icon: <BookMarked className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(snapshot.sources.length) : undefined,
      dot: sourcesDirty,
    },
    {
      id: "devices",
      label: "Devices",
      shortcut: kb.compact("tab_devices"),
      icon: <Laptop className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: snapshot ? String(snapshot.devices_count) : undefined,
    },
    {
      id: "sync",
      label: "Sync",
      shortcut: kb.compact("tab_sync"),
      icon: <GitBranch className="w-[15px] h-[15px]" strokeWidth={1.75} />,
      badge: conflicts > 0 ? `${conflicts}!` : dirtyGit > 0 ? String(dirtyGit) : undefined,
      alert: conflicts > 0,
    },
  ];

  const vaultDisplay = formatShortPath(snapshot?.config.vault_path);

  return (
    <aside className="glass-sidebar glass-bevel w-[220px] shrink-0 h-[calc(100vh-20px)] my-2.5 ml-2.5 mr-1.5 rounded-[20px] flex flex-col overflow-hidden">
      {/* Traffic lights drag & double-click zoom clearance (fits inside floating glass island) */}
      <div data-tauri-drag-region className="h-9 shrink-0" />

      <div className="px-3.5 pb-3">
        <div data-tauri-drag-region className="px-2 flex items-baseline justify-between cursor-default">
          <span
            data-tauri-drag-region
            className="text-[14px] font-semibold tracking-tight"
            style={{ color: "var(--ink)" }}
          >
            MemoryDeck
          </span>
          <span data-tauri-drag-region className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
            {snapshot?.app_version ?? "1.0.10"}
          </span>
        </div>

        <button
          onClick={onOpenPalette}
          title={`Quick Open & Command Palette (${[kb.compact("search_commands"), kb.compact("quick_open"), kb.compact("command_palette")].filter(Boolean).join(" / ")})`}
          className="glass-search-capsule mt-3 w-full h-8 px-3 rounded-full flex items-center justify-between text-xs cursor-pointer"
          style={{ color: "var(--ink-2)" }}
        >
          <span className="flex items-center gap-2">
            <Search className="w-3.5 h-3.5" style={{ color: "var(--ink-3)" }} />
            <span>Search</span>
          </span>
          <kbd className="text-[10.5px] tabular" style={{ color: "var(--ink-3)" }}>
            {kb.compact("search_commands") || kb.compact("quick_open") || ""}
          </kbd>
        </button>
      </div>

      <nav className="flex-1 px-2.5 py-1 overflow-y-auto flex flex-col">
        <LiquidGlassTrack
          orientation="vertical"
          variant="sidebar"
          ariaLabel="Main navigation"
          value={active}
          liveSelect={!(playbooksDirty || memoryDirty || sourcesDirty)}
          onChange={onSelect}
          className="flex flex-col gap-1"
          itemClassName="w-full h-[34px] px-3 rounded-[12px] flex items-center justify-between text-[13px] transition-colors hover:bg-[var(--row-hover)] data-[selected=true]:hover:bg-transparent"
          itemStyle={({ highlighted }) => ({
            color: highlighted ? "var(--accent)" : "var(--ink-2)",
            fontWeight: highlighted ? 590 : 470,
          })}
          options={navItems.map((item) => ({
            id: item.id,
            title: item.shortcut ? `${item.label} (${item.shortcut})` : item.label,
            content: ({ highlighted }) => (
              <>
                <span className="flex items-center gap-2.5 truncate">
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                  {item.dot && (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: "var(--accent)" }}
                      title="Unsaved changes"
                    />
                  )}
                </span>
                {item.badge !== undefined && (
                  <span
                    className="text-[11px] tabular"
                    style={{
                      color: item.alert
                        ? "var(--err)"
                        : item.badge.startsWith("+")
                        ? "var(--ok)"
                        : highlighted
                        ? "var(--accent)"
                        : "var(--ink-3)",
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </>
            ),
          }))}
        />
        {/* Empty glass region below nav supports native macOS window dragging */}
        <div data-tauri-drag-region className="flex-1 min-h-4" />
      </nav>

      {/* Calm, unmistakable 1-click update pill shown only when a newer verified version exists */}
      {updateInfo?.update_available && onOpenUpdate && (
        <div className="px-2.5 pb-2">
          <button
            type="button"
            onClick={onOpenUpdate}
            className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-[12px] font-medium cursor-pointer transition-all"
            style={{
              backgroundColor: "var(--accent-soft)",
              color: "var(--accent)",
              boxShadow: "0 0 0 0.5px var(--accent), inset 0 1px 0 var(--glass-specular)",
            }}
          >
            <span className="flex items-center gap-2 min-w-0">
              <ArrowDownCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Update available</span>
            </span>
            <span className="text-[11px] font-mono tabular shrink-0">
              {updateInfo.latest_version}
            </span>
          </button>
        </div>
      )}

      <div
        data-tauri-drag-region
        className="px-3 py-2.5 border-t flex items-center justify-between gap-1.5"
        style={{ borderColor: "var(--hairline)" }}
      >
        <span
          data-tauri-drag-region
          className="text-[11px] font-mono truncate max-w-[100px] pl-1"
          style={{ color: "var(--ink-3)" }}
          title={snapshot?.config.vault_path ?? "~/agent_memory"}
        >
          {vaultDisplay}
        </span>
        <div
          className="flex items-center gap-0.5 shrink-0 p-0.5 rounded-full"
          style={{
            backgroundColor: "var(--glass-control)",
            boxShadow: "0 0 0 0.5px var(--glass-rim-outer), inset 0 1px 0 var(--glass-specular)",
          }}
        >
          <button
            onClick={onOpenSettings}
            title={`Settings${kb.compact("open_settings") ? ` (${kb.compact("open_settings")})` : ""}`}
            aria-label="Settings"
            className="p-1.5 rounded-full btn-ghost cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onToggleSidebar}
            title={`Hide sidebar${kb.compact("toggle_sidebar") ? ` (${kb.compact("toggle_sidebar")})` : ""}`}
            aria-label="Hide sidebar"
            className="p-1.5 rounded-full btn-ghost cursor-pointer"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onToggleTheme}
            title={dark ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
            className="p-1.5 rounded-full btn-ghost cursor-pointer"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </aside>
  );
}
