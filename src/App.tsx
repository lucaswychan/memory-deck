import React, { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import type {
  DashboardSnapshot,
  McpHealthReport,
  SyncReport,
  VaultChangeEvent,
} from "./types";
import { Sidebar, type NavTab } from "./components/Sidebar";
import { TrayPopover } from "./components/TrayPopover";
import { OverviewView } from "./components/OverviewView";
import { RegistryView } from "./components/RegistryView";
import { SkillsRulesView } from "./components/SkillsRulesView";
import { ActivityView } from "./components/ActivityView";
import { SyncGitView } from "./components/SyncGitView";

export default function App() {
  const isTray =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("view") === "tray";

  if (isTray) {
    return <TrayPopover />;
  }

  return <DashboardApp />;
}

function DashboardApp() {
  const [tab, setTab] = useState<NavTab>("overview");
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [mcpHealth, setMcpHealth] = useState<McpHealthReport | null>(null);
  const [lastSyncReport, setLastSyncReport] = useState<SyncReport | null>(null);
  const [liveEvents, setLiveEvents] = useState<VaultChangeEvent[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [checkingMcp, setCheckingMcp] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 5500);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await api.getSnapshot();
      setSnapshot(s);
      setLoadErr(null);
    } catch (e) {
      setLoadErr(String(e));
    }
  }, []);

  const checkMcp = useCallback(async () => {
    setCheckingMcp(true);
    try {
      const rep = await api.checkMcpHealth();
      setMcpHealth(rep);
      notify(
        rep.reachable
          ? `MCP healthy (${rep.engine_active}, ${rep.tool_count} tools, ${rep.latency_ms}ms)`
          : `MCP probe warning: ${rep.message}`
      );
    } catch (e) {
      notify(`MCP check error: ${String(e)}`);
    } finally {
      setCheckingMcp(false);
    }
  }, [notify]);

  const handleSyncAll = useCallback(
    async (agentId?: string) => {
      setSyncing(true);
      try {
        const rep = await api.syncAll(agentId ?? null);
        setLastSyncReport(rep);
        await refresh();
        notify(
          `Synced ${rep.synced_agents} agent(s) · ${rep.backed_up_files} backup(s) · ${rep.warnings} warn · ${rep.errors} err`
        );
      } catch (e) {
        notify(`Sync failed: ${String(e)}`);
      } finally {
        setSyncing(false);
      }
    },
    [notify, refresh]
  );

  useEffect(() => {
    refresh();
    // Run a non-blocking initial MCP health check on startup
    api
      .checkMcpHealth()
      .then(setMcpHealth)
      .catch(() => {});

    const unsubs: Array<() => void> = [];
    api
      .onVaultChanged((ev) => {
        if (ev && ev.paths) {
          setLiveEvents((prev) => [ev, ...prev].slice(0, 30));
        }
        refresh();
      })
      .then((u) => unsubs.push(u));
    api.onTraySyncComplete(() => refresh()).then((u) => unsubs.push(u));

    return () => unsubs.forEach((u) => u());
  }, [refresh]);

  return (
    <div className="flex h-screen w-screen bg-[#0b0e14] text-slate-100 overflow-hidden">
      <Sidebar
        active={tab}
        onSelect={setTab}
        snapshot={snapshot}
        syncing={syncing}
        onSyncAll={() => handleSyncAll()}
      />

      <main className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden">
        {/* Top macOS drag strip + live notification toast */}
        <header className="h-10 shrink-0 macos-drag border-b border-slate-800/60 bg-[#0d111a]/90 px-6 flex items-center justify-between">
          <div className="text-[11px] font-mono text-slate-500">
            MemoryDeck · Local-First Multi-Agent Vault Infrastructure
          </div>
          {toast && (
            <div className="macos-no-drag px-3 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/35 text-[11px] text-indigo-200 max-w-lg truncate">
              {toast}
            </div>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-7 py-6">
          {loadErr ? (
            <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-sm text-rose-300">
              Failed to load MemoryDeck snapshot: {loadErr}
            </div>
          ) : !snapshot ? (
            <div className="h-full flex items-center justify-center text-sm text-slate-400">
              Loading MemoryDeck telemetry…
            </div>
          ) : (
            <div className="max-w-6xl mx-auto pb-10">
              {tab === "overview" && (
                <OverviewView
                  snapshot={snapshot}
                  mcpHealth={mcpHealth}
                  onRefresh={refresh}
                  onSyncAll={handleSyncAll}
                  onCheckMcp={checkMcp}
                  checkingMcp={checkingMcp}
                  syncing={syncing}
                />
              )}
              {tab === "registry" && (
                <RegistryView
                  snapshot={snapshot}
                  lastSyncReport={lastSyncReport}
                  syncing={syncing}
                  onSyncAll={handleSyncAll}
                  onRefresh={refresh}
                  onNotify={notify}
                />
              )}
              {tab === "skills" && (
                <SkillsRulesView
                  snapshot={snapshot}
                  onRefresh={refresh}
                  onNotify={notify}
                />
              )}
              {tab === "activity" && (
                <ActivityView
                  snapshot={snapshot}
                  liveEvents={liveEvents}
                  onRefresh={refresh}
                  onNotify={notify}
                />
              )}
              {tab === "sync" && (
                <SyncGitView
                  snapshot={snapshot}
                  onRefresh={refresh}
                  onNotify={notify}
                />
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
