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
import { KnowledgeGraphView } from "./components/KnowledgeGraphView";
import { RegistryView } from "./components/RegistryView";
import { SkillsRulesView } from "./components/SkillsRulesView";
import { ActivityView } from "./components/ActivityView";
import { SyncGitView } from "./components/SyncGitView";
import { OnboardingView } from "./components/OnboardingView";
import { CommandPalette } from "./components/CommandPalette";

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
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("memorydeck-theme") === "dark";
  });
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [mcpHealth, setMcpHealth] = useState<McpHealthReport | null>(null);
  const [lastSyncReport, setLastSyncReport] = useState<SyncReport | null>(null);
  const [liveEvents, setLiveEvents] = useState<VaultChangeEvent[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [checkingMcp, setCheckingMcp] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("memorydeck-theme", dark ? "dark" : "light");
  }, [dark]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 5000);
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
          ? `Search server ready (${rep.tool_count} tools, ${rep.latency_ms} ms)`
          : rep.message
      );
    } catch (e) {
      notify(`Health check failed: ${String(e)}`);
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
          `Synced ${rep.synced_agents} agent(s), ${rep.backed_up_files} backup(s), ${rep.errors} errors`
        );
      } catch (e) {
        notify(`Sync failed: ${String(e)}`);
      } finally {
        setSyncing(false);
      }
    },
    [notify, refresh]
  );

  const handleAutoDiscoverSyncAll = useCallback(async () => {
    setSyncing(true);
    try {
      const rep = await api.autoDiscoverSyncAll();
      setLastSyncReport(rep);
      await refresh();
      notify(`Synced ${rep.synced_agents} detected agent(s)`);
    } catch (e) {
      notify(`Sync failed: ${String(e)}`);
    } finally {
      setSyncing(false);
    }
  }, [notify, refresh]);

  const handleConnectAgent = useCallback(
    async (agentId: string) => {
      setSyncing(true);
      try {
        const rep = await api.connectAgentOneClick(agentId);
        setLastSyncReport(rep);
        await refresh();
        notify(`Connected ${agentId}`);
      } catch (e) {
        notify(`Could not connect ${agentId}: ${String(e)}`);
      } finally {
        setSyncing(false);
      }
    },
    [notify, refresh]
  );

  const handleReindex = useCallback(async () => {
    try {
      const st = await api.reindexHybrid();
      await refresh();
      notify(`Indexed ${st.total_notes} notes (${st.total_vectors} vectors)`);
    } catch (e) {
      notify(`Index refresh failed: ${String(e)}`);
    }
  }, [notify, refresh]);

  const handleSnapshotGit = useCallback(async () => {
    try {
      const msg = await api.gitSnapshot("memorydeck");
      await refresh();
      notify(msg);
    } catch (e) {
      notify(String(e));
    }
  }, [notify, refresh]);

  const handleBootstrap = useCallback(async () => {
    try {
      const rep = await api.bootstrapFreshVault();
      setLastSyncReport(rep);
      await refresh();
      notify(`Initialized vault and synced ${rep.synced_agents} agent(s)`);
    } catch (e) {
      notify(`Setup failed: ${String(e)}`);
    }
  }, [notify, refresh]);

  useEffect(() => {
    refresh();
    api.checkMcpHealth().then(setMcpHealth).catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowPalette((prev) => !prev);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        refresh();
      }
    };
    window.addEventListener("keydown", onKeyDown);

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

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unsubs.forEach((u) => u());
    };
  }, [refresh]);

  if (snapshot && !snapshot.vault_initialized) {
    return <OnboardingView snapshot={snapshot} onBootstrap={handleBootstrap} />;
  }

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: "var(--canvas)", color: "var(--ink)" }}
    >
      <Sidebar
        active={tab}
        onSelect={setTab}
        snapshot={snapshot}
        syncing={syncing}
        onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
        onOpenPalette={() => setShowPalette(true)}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
      />

      <main className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden">
        {/* Clean macOS drag bar + ephemeral action toast */}
        <header
          className="h-10 shrink-0 macos-drag border-b px-8 flex items-center justify-end"
          style={{ borderColor: "var(--hairline)", backgroundColor: "var(--canvas)" }}
        >
          {toast && (
            <div
              className="macos-no-drag px-3 py-1 rounded-md border text-xs max-w-lg truncate"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline-strong)",
                color: "var(--ink)",
              }}
            >
              {toast}
            </div>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-8 py-7">
          {loadErr ? (
            <div
              className="p-4 rounded-lg text-xs"
              style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
            >
              Could not load vault telemetry: {loadErr}
            </div>
          ) : !snapshot ? (
            <div className="h-full flex items-center justify-center text-xs" style={{ color: "var(--ink-3)" }}>
              Loading…
            </div>
          ) : (
            <div className="max-w-5xl mx-auto pb-12">
              {tab === "overview" && (
                <OverviewView
                  snapshot={snapshot}
                  mcpHealth={mcpHealth}
                  onRefresh={refresh}
                  onSyncAll={handleSyncAll}
                  onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
                  onConnectAgent={handleConnectAgent}
                  onCheckMcp={checkMcp}
                  onReindex={handleReindex}
                  onNotify={notify}
                  checkingMcp={checkingMcp}
                  syncing={syncing}
                />
              )}
              {tab === "graph" && (
                <KnowledgeGraphView
                  snapshot={snapshot}
                  onRefresh={refresh}
                  onNotify={notify}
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

      {showPalette && snapshot && (
        <CommandPalette
          snapshot={snapshot}
          onClose={() => setShowPalette(false)}
          onNavigate={setTab}
          onSyncAll={() => handleSyncAll()}
          onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
          onConnectAgent={handleConnectAgent}
          onCheckMcp={checkMcp}
          onSnapshotGit={handleSnapshotGit}
          onReindex={handleReindex}
        />
      )}
    </div>
  );
}
