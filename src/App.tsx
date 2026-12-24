import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { DashboardSnapshot, SyncAllDevicesReport, SyncReport } from "./types";
import { Sidebar, type NavTab } from "./components/Sidebar";
import { TrayPopover } from "./components/TrayPopover";
import { OverviewView } from "./components/OverviewView";
import { KnowledgeGraphView } from "./components/KnowledgeGraphView";
import { RegistryView } from "./components/RegistryView";
import { SkillsRulesView } from "./components/SkillsRulesView";
import { DevicesView } from "./components/DevicesView";
import { SyncGitView } from "./components/SyncGitView";
import { OnboardingView } from "./components/OnboardingView";
import { CommandPalette } from "./components/CommandPalette";

function isPlaybookPath(relPath: string): boolean {
  return (
    relPath === "AGENTS.md" ||
    relPath === "MEMORY.md" ||
    relPath === "USER.md" ||
    relPath.startsWith("registry/") ||
    relPath.startsWith("03_skills/")
  );
}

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
  const [lastSyncReport, setLastSyncReport] = useState<SyncReport | null>(null);
  const [lastDeviceSync, setLastDeviceSync] = useState<SyncAllDevicesReport | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncingDevices, setSyncingDevices] = useState(false);
  const [enablingPeer, setEnablingPeer] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [requestedMemoryPath, setRequestedMemoryPath] = useState<string | null>(null);
  const [requestedPlaybookPath, setRequestedPlaybookPath] = useState<string | null>(null);
  const [playbooksDirty, setPlaybooksDirty] = useState(false);
  const [pendingNav, setPendingNav] = useState<{ tab: NavTab; path?: string } | null>(null);

  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("memorydeck-theme", dark ? "dark" : "light");
  }, [dark]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const notify = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4200);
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

  const commitNavigation = useCallback((targetTab: NavTab, path?: string) => {
    setPlaybooksDirty(false);
    setPendingNav(null);
    if (path) {
      if (targetTab === "playbooks") {
        setRequestedPlaybookPath(path);
      } else if (targetTab === "memory") {
        setRequestedMemoryPath(path);
      }
    }
    setTab(targetTab);
  }, []);

  const handleSelectTab = useCallback(
    (nextTab: NavTab) => {
      if (nextTab === tab) return;
      if (tab === "playbooks" && playbooksDirty) {
        setPendingNav({ tab: nextTab });
        return;
      }
      commitNavigation(nextTab);
    },
    [tab, playbooksDirty, commitNavigation]
  );

  const handleOpenVaultPath = useCallback(
    (relPath: string) => {
      const dest: NavTab = isPlaybookPath(relPath) ? "playbooks" : "memory";
      if (tab === "playbooks" && playbooksDirty && dest !== "playbooks") {
        setPendingNav({ tab: dest, path: relPath });
        return;
      }
      commitNavigation(dest, relPath);
    },
    [tab, playbooksDirty, commitNavigation]
  );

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

  const handleSyncAllDevices = useCallback(async () => {
    setSyncingDevices(true);
    try {
      const rep = await api.syncAllDevices();
      setLastDeviceSync(rep);
      await refresh();
      notify(rep.summary);
    } catch (e) {
      notify(`Device sync failed: ${String(e)}`);
    } finally {
      setSyncingDevices(false);
    }
  }, [notify, refresh]);

  const handleEnablePeerSync = useCallback(async () => {
    setEnablingPeer(true);
    try {
      const msg = await api.enablePeerSync();
      await refresh();
      notify(msg);
    } catch (e) {
      notify(String(e));
    } finally {
      setEnablingPeer(false);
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
    return (
      <OnboardingView
        snapshot={snapshot}
        onBootstrap={handleBootstrap}
        onRefresh={refresh}
      />
    );
  }

  const isSplitPane =
    tab === "agents" || tab === "playbooks" || tab === "memory" || tab === "devices";

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: "var(--canvas)", color: "var(--ink)" }}
    >
      <Sidebar
        active={tab}
        onSelect={handleSelectTab}
        snapshot={snapshot}
        onOpenPalette={() => setShowPalette(true)}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
        playbooksDirty={playbooksDirty}
      />

      <main className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden relative">
        {/* Native macOS titlebar drag & double-click zoom region (Tauri v2 native handler) */}
        <div
          data-tauri-drag-region
          className="h-7 w-full absolute top-0 left-0 z-10 pointer-events-auto"
        />

        {/* Inline Unsaved Changes Guard when switching tabs away from Playbooks */}
        {pendingNav && (
          <div
            className="px-10 pt-8 pb-3 border-b flex items-center justify-between gap-3 text-xs shrink-0 z-20"
            style={{ backgroundColor: "var(--warn-soft)", borderColor: "var(--hairline)" }}
          >
            <span className="font-medium" style={{ color: "var(--warn)" }}>
              You have unsaved edits in Playbooks. Discard changes and leave?
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPendingNav(null)}
                className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer font-medium"
              >
                Keep editing
              </button>
              <button
                onClick={() => commitNavigation(pendingNav.tab, pendingNav.path)}
                className="h-7 px-2.5 rounded-md cursor-pointer font-medium text-white"
                style={{ backgroundColor: "var(--err)" }}
              >
                Discard &amp; switch
              </button>
            </div>
          </div>
        )}

        {loadErr ? (
          <div className="p-10 pt-12 space-y-3 text-xs" style={{ color: "var(--err)" }}>
            <div>Could not load MemoryDeck: {loadErr}</div>
            <button onClick={refresh} className="h-8 px-3 rounded-lg btn-subtle cursor-pointer">
              Retry
            </button>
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
                requestedFile={requestedPlaybookPath}
                onConsumeRequestedFile={() => setRequestedPlaybookPath(null)}
                onDirtyChange={setPlaybooksDirty}
                onOpenVaultPath={handleOpenVaultPath}
                onRefresh={refresh}
                onNotify={notify}
              />
            )}
            {tab === "memory" && (
              <KnowledgeGraphView
                snapshot={snapshot}
                requestedPath={requestedMemoryPath}
                onConsumeRequestedPath={() => setRequestedMemoryPath(null)}
                onOpenVaultPath={handleOpenVaultPath}
                onRefresh={refresh}
                onNotify={notify}
              />
            )}
            {tab === "devices" && (
              <DevicesView
                snapshot={snapshot}
                syncingDevices={syncingDevices}
                enablingPeer={enablingPeer}
                lastDeviceSync={lastDeviceSync}
                onSyncAllDevices={handleSyncAllDevices}
                onEnablePeerSync={handleEnablePeerSync}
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
                onRefresh={refresh}
                onOpenVaultPath={handleOpenVaultPath}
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
                onOpenVaultPath={handleOpenVaultPath}
                onOpenDevices={() => handleSelectTab("devices")}
                onRefresh={refresh}
                onNotify={notify}
              />
            )}
          </div>
        )}

        {/* Quiet floating bottom-right status notification */}
        {toast && (
          <div
            className="fixed bottom-5 right-6 z-40 max-w-md px-3.5 py-2.5 rounded-xl border text-xs font-medium leading-snug"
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
          onNavigate={handleSelectTab}
          onOpenVaultPath={handleOpenVaultPath}
          onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
          onSyncAllDevices={handleSyncAllDevices}
          onConnectAgent={handleConnectAgent}
          onSnapshotGit={handleSnapshotGit}
          onReindex={handleReindex}
        />
      )}
    </div>
  );
}
