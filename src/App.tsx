import React, { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import type { DashboardSnapshot, McpHealthReport, SyncReport } from "./types";
import { Sidebar, type NavTab } from "./components/Sidebar";
import { TrayPopover } from "./components/TrayPopover";
import { OverviewView } from "./components/OverviewView";
import { KnowledgeGraphView } from "./components/KnowledgeGraphView";
import { RegistryView } from "./components/RegistryView";
import { SkillsRulesView } from "./components/SkillsRulesView";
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
  const [tab, setTab] = useState<NavTab>("home");
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("memorydeck-theme") === "dark";
  });
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [mcpHealth, setMcpHealth] = useState<McpHealthReport | null>(null);
  const [lastSyncReport, setLastSyncReport] = useState<SyncReport | null>(null);
  const [syncing, setSyncing] = useState(false);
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
    }, 4500);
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

  const handleSyncAll = useCallback(
    async (agentId?: string) => {
      setSyncing(true);
      try {
        const rep = await api.syncAll(agentId ?? null);
        setLastSyncReport(rep);
        await refresh();
        notify(
          rep.errors === 0
            ? `Synced ${rep.synced_agents} agent(s)`
            : `Synced with ${rep.errors} error(s)`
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
      notify(`All ${rep.synced_agents} detected agents are in sync`);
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
      notify(`Indexed ${st.total_notes} notes`);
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
      notify(`Ready — synced ${rep.synced_agents} agent(s)`);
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
    api.onVaultChanged(() => refresh()).then((u) => unsubs.push(u));
    api.onTraySyncComplete(() => refresh()).then((u) => unsubs.push(u));

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unsubs.forEach((u) => u());
    };
  }, [refresh]);

  if (snapshot && !snapshot.vault_initialized) {
    return <OnboardingView snapshot={snapshot} onBootstrap={handleBootstrap} />;
  }

  const isSplitPane = tab === "agents" || tab === "playbooks" || tab === "memory";

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: "var(--canvas)", color: "var(--ink)" }}
    >
      <Sidebar
        active={tab}
        onSelect={setTab}
        snapshot={snapshot}
        onOpenPalette={() => setShowPalette(true)}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
      />

      <main className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden relative">
        {/* Native macOS titlebar drag & double-click zoom region */}
        <div
          data-tauri-drag-region
          className="h-7 w-full macos-drag absolute top-0 left-0 z-10 pointer-events-auto"
        />

        {loadErr ? (
          <div className="p-10 text-xs" style={{ color: "var(--err)" }}>
            Could not load MemoryDeck: {loadErr}
          </div>
        ) : !snapshot ? (
          <div className="h-full flex items-center justify-center text-xs" style={{ color: "var(--ink-3)" }}>
            Loading…
          </div>
        ) : isSplitPane ? (
          <div className="flex-1 min-h-0 overflow-hidden">
            {tab === "agents" && (
              <RegistryView
                snapshot={snapshot}
                lastSyncReport={lastSyncReport}
                syncing={syncing}
                onSyncAll={handleSyncAll}
                onRefresh={refresh}
                onNotify={notify}
              />
            )}
            {tab === "playbooks" && (
              <SkillsRulesView
                snapshot={snapshot}
                onRefresh={refresh}
                onNotify={notify}
              />
            )}
            {tab === "memory" && (
              <KnowledgeGraphView
                snapshot={snapshot}
                onRefresh={refresh}
                onNotify={notify}
              />
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            {tab === "home" && (
              <OverviewView
                snapshot={snapshot}
                mcpHealth={mcpHealth}
                onRefresh={refresh}
                onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
                onConnectAgent={handleConnectAgent}
                onReindex={handleReindex}
                onNotify={notify}
                syncing={syncing}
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

        {/* Quiet floating bottom-right status pill */}
        {toast && (
          <div
            className="fixed bottom-5 right-6 z-40 px-3.5 py-2 rounded-full border text-xs font-medium"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              color: "var(--ink)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            {toast}
          </div>
        )}
      </main>

      {showPalette && snapshot && (
        <CommandPalette
          snapshot={snapshot}
          onClose={() => setShowPalette(false)}
          onNavigate={setTab}
          onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
          onConnectAgent={handleConnectAgent}
          onSnapshotGit={handleSnapshotGit}
          onReindex={handleReindex}
        />
      )}
    </div>
  );
}
