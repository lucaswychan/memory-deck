import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ArrowDownCircle, PanelLeftOpen } from "lucide-react";
import { api } from "./api";
import type {
  DashboardSnapshot,
  SyncAllDevicesReport,
  SyncReport,
  ToastAction,
  UpdateInfo,
  UpdateProgress,
} from "./types";
import { Sidebar, type NavTab } from "./components/Sidebar";
import { OverviewView } from "./components/OverviewView";
import type { SettingsSection } from "./components/SettingsModal";
import { hydrateKeybindings, matchesBinding, useKeybindings } from "./utils/keybindings";
import {
  applyLiquidGlassVars,
  loadLocalGlassPrefs,
  normalizeGlassStyle,
  normalizeGlassTransparency,
  saveLocalGlassPrefs,
  type LiquidGlassPrefs,
} from "./utils/liquidGlass";

// Split TrayPopover and MobileApp completely from Dashboard views so each runtime stays ultra-light
const TrayPopover = lazy(() =>
  import("./components/TrayPopover").then((m) => ({ default: m.TrayPopover }))
);
const MobileApp = lazy(() =>
  import("./mobile/MobileApp").then((m) => ({ default: m.MobileApp }))
);
const RegistryView = lazy(() =>
  import("./components/RegistryView").then((m) => ({ default: m.RegistryView }))
);
const SkillsRulesView = lazy(() =>
  import("./components/SkillsRulesView").then((m) => ({ default: m.SkillsRulesView }))
);
const KnowledgeGraphView = lazy(() =>
  import("./components/KnowledgeGraphView").then((m) => ({ default: m.KnowledgeGraphView }))
);
const SourcesView = lazy(() =>
  import("./components/SourcesView").then((m) => ({ default: m.SourcesView }))
);
const DevicesView = lazy(() =>
  import("./components/DevicesView").then((m) => ({ default: m.DevicesView }))
);
const SyncGitView = lazy(() =>
  import("./components/SyncGitView").then((m) => ({ default: m.SyncGitView }))
);
const OnboardingView = lazy(() =>
  import("./components/OnboardingView").then((m) => ({ default: m.OnboardingView }))
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal }))
);
const ConsolidateDrawer = lazy(() =>
  import("./components/ConsolidateDrawer").then((m) => ({ default: m.ConsolidateDrawer }))
);
const UpdateModal = lazy(() =>
  import("./components/UpdateModal").then((m) => ({ default: m.UpdateModal }))
);

const TAB_ORDER: NavTab[] = ["home", "agents", "playbooks", "memory", "sources", "devices", "sync"];

function isPlaybookPath(relPath: string): boolean {
  return (
    relPath === "AGENTS.md" ||
    relPath === "MEMORY.md" ||
    relPath === "USER.md" ||
    relPath === "04_progress/active_context.md" ||
    relPath.startsWith("01_context/") ||
    relPath.startsWith("registry/") ||
    relPath.startsWith("03_skills/")
  );
}

export default function App() {
  const viewParam =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("view")
      : null;

  if (viewParam === "tray") {
    return (
      <Suspense fallback={null}>
        <TrayPopover />
      </Suspense>
    );
  }

  if (viewParam === "mobile") {
    return (
      <Suspense fallback={null}>
        <MobileApp />
      </Suspense>
    );
  }

  return <DashboardApp />;
}

function DashboardApp() {
  const [tab, setTab] = useState<NavTab>("home");
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const saved = localStorage.getItem("memorydeck-theme");
    if (saved) return saved === "dark";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  });
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [lastSyncReport, setLastSyncReport] = useState<SyncReport | null>(null);
  const [lastDeviceSync, setLastDeviceSync] = useState<SyncAllDevicesReport | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncingDevices, setSyncingDevices] = useState(false);
  const [enablingPeer, setEnablingPeer] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [paletteInitialQuery, setPaletteInitialQuery] = useState("");
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [glassPrefs, setGlassPrefs] = useState<LiquidGlassPrefs>(() => loadLocalGlassPrefs());
  const kb = useKeybindings();
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("memorydeck-sidebar-collapsed") === "true";
  });
  const [toast, setToast] = useState<{ message: string; action?: ToastAction } | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [vaultRevision, setVaultRevision] = useState(0);
  const [lastChangedPaths, setLastChangedPaths] = useState<string[]>([]);

  const [requestedMemoryPath, setRequestedMemoryPath] = useState<string | null>(null);
  const [requestedSourcePath, setRequestedSourcePath] = useState<string | null>(null);
  const [requestedPlaybookPath, setRequestedPlaybookPath] = useState<string | null>(null);
  const [requestedFindQuery, setRequestedFindQuery] = useState<string | null>(null);
  const [requestedMemoryTag, setRequestedMemoryTag] = useState<string | null>(null);
  const [requestedCreateNote, setRequestedCreateNote] = useState(false);
  const [requestedCreateSource, setRequestedCreateSource] = useState(false);
  const [requestedCreateSkill, setRequestedCreateSkill] = useState(false);
  const [showConsolidate, setShowConsolidate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateAwaitingRestart, setUpdateAwaitingRestart] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const relaunchFallbackTimerRef = useRef<number | null>(null);
  const [playbooksDirty, setPlaybooksDirty] = useState(false);
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [sourcesDirty, setSourcesDirty] = useState(false);
  const [pendingNav, setPendingNav] = useState<{
    tab: NavTab;
    path?: string;
    findQuery?: string;
    createIntent?: "note" | "source" | "skill";
    memoryTag?: string;
  } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const refreshInFlightRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const windowRevealedRef = useRef(false);
  const themeMountedRef = useRef(false);

  // Synchronous before-paint CSS theme & Liquid Glass variable application (prevents Frame 1 opaque flash)
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("memorydeck-theme", dark ? "dark" : "light");
    applyLiquidGlassVars(glassPrefs, dark);
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      document.documentElement.classList.add("desktop-glass");
    }
  }, [dark, glassPrefs]);

  // Native NSWindow appearance sync only after mount so startup reveal never invalidates NSGlassEffectView
  useEffect(() => {
    if (!themeMountedRef.current) {
      themeMountedRef.current = true;
      return;
    }
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void api.setAppTheme(dark).catch(() => {});
    }
  }, [dark]);

  // Reveal main window only after initial snapshot (or error) renders its first styled frame (zero blink)
  useEffect(() => {
    if (windowRevealedRef.current) return;
    if (snapshot === null && loadErr === null) return;
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    windowRevealedRef.current = true;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const win = getCurrentWindow();
        void win.show().then(() => win.setFocus()).catch(() => {});
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [snapshot, loadErr]);

  useEffect(() => {
    localStorage.setItem("memorydeck-sidebar-collapsed", sidebarCollapsed ? "true" : "false");
  }, [sidebarCollapsed]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (relaunchFallbackTimerRef.current !== null) {
        window.clearTimeout(relaunchFallbackTimerRef.current);
      }
    };
  }, []);

  // Warm-preload secondary views during browser idle time so tab switches have zero suspense flash
  useEffect(() => {
    const preload = () => {
      void import("./components/RegistryView");
      void import("./components/SkillsRulesView");
      void import("./components/KnowledgeGraphView");
      void import("./components/SourcesView");
      void import("./components/DevicesView");
      void import("./components/SyncGitView");
      void import("./components/CommandPalette");
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(preload, { timeout: 1200 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(preload, 300);
    return () => window.clearTimeout(t);
  }, []);

  const notify = useCallback((message: string, action?: ToastAction) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ message, action });
    toastTimerRef.current = window.setTimeout(
      () => {
        setToast(null);
        toastTimerRef.current = null;
      },
      action ? 6800 : 4200
    );
  }, []);

  // Coalesced snapshot refresh: prevents overlapping watcher + mutation refresh stampedes
  const refresh = useCallback(async () => {
    if (refreshInFlightRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshInFlightRef.current = true;
    try {
      const s = await api.getSnapshot();
      setSnapshot(s);
      setLoadErr(null);
    } catch (e) {
      setLoadErr(String(e));
    } finally {
      refreshInFlightRef.current = false;
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        void refresh();
      }
    }
  }, []);

  const commitNavigation = useCallback(
    (
      targetTab: NavTab,
      path?: string,
      createIntent?: "note" | "source" | "skill",
      memoryTag?: string,
      findQuery?: string
    ) => {
      if (targetTab !== tab) {
        setPlaybooksDirty(false);
        setMemoryDirty(false);
        setSourcesDirty(false);
      }
      setPendingNav(null);
      if (path) {
        if (targetTab === "playbooks") {
          setRequestedPlaybookPath(path);
        } else if (targetTab === "sources") {
          setRequestedSourcePath(path);
        } else if (targetTab === "memory") {
          setRequestedMemoryPath(path);
        }
      }
      setRequestedFindQuery(findQuery?.trim() ? findQuery.trim() : null);
      if (memoryTag && targetTab === "memory") {
        setRequestedMemoryTag(memoryTag);
      }
      setTab(targetTab);
      if (createIntent === "note") setRequestedCreateNote(true);
      else if (createIntent === "source") setRequestedCreateSource(true);
      else if (createIntent === "skill") setRequestedCreateSkill(true);
    },
    [tab]
  );

  const hasUnsavedInCurrentTab =
    (tab === "playbooks" && playbooksDirty) ||
    (tab === "memory" && memoryDirty) ||
    (tab === "sources" && sourcesDirty);

  const handleSelectTab = useCallback(
    (nextTab: NavTab) => {
      if (nextTab === tab) return;
      if (hasUnsavedInCurrentTab) {
        setPendingNav({ tab: nextTab });
        return;
      }
      commitNavigation(nextTab);
    },
    [tab, hasUnsavedInCurrentTab, commitNavigation]
  );

  const handleOpenVaultPath = useCallback(
    (relPath: string, findQuery?: string) => {
      const dest: NavTab = isPlaybookPath(relPath)
        ? "playbooks"
        : relPath.startsWith("06_sources/")
        ? "sources"
        : "memory";
      if (hasUnsavedInCurrentTab && dest !== tab) {
        setPendingNav({ tab: dest, path: relPath, findQuery });
        return;
      }
      commitNavigation(dest, relPath, undefined, undefined, findQuery);
    },
    [tab, hasUnsavedInCurrentTab, commitNavigation]
  );

  const handleNewMemoryNote = useCallback(() => {
    if (tab === "memory") {
      setRequestedCreateNote(true);
      return;
    }
    if (hasUnsavedInCurrentTab) {
      setPendingNav({ tab: "memory", createIntent: "note" });
      return;
    }
    commitNavigation("memory", undefined, "note");
  }, [tab, hasUnsavedInCurrentTab, commitNavigation]);

  const handleNewSource = useCallback(() => {
    if (tab === "sources") {
      setRequestedCreateSource(true);
      return;
    }
    if (hasUnsavedInCurrentTab) {
      setPendingNav({ tab: "sources", createIntent: "source" });
      return;
    }
    commitNavigation("sources", undefined, "source");
  }, [tab, hasUnsavedInCurrentTab, commitNavigation]);

  const handleNewSkill = useCallback(() => {
    if (tab === "playbooks") {
      setRequestedCreateSkill(true);
      return;
    }
    if (hasUnsavedInCurrentTab) {
      setPendingNav({ tab: "playbooks", createIntent: "skill" });
      return;
    }
    commitNavigation("playbooks", undefined, "skill");
  }, [tab, hasUnsavedInCurrentTab, commitNavigation]);

  const handleTogglePin = useCallback(
    async (relPath: string) => {
      try {
        const pins = await api.togglePinNote(relPath);
        await refresh();
        const isPinned = pins.includes(relPath);
        notify(isPinned ? `Pinned ${relPath.split("/").pop()}` : `Unpinned ${relPath.split("/").pop()}`);
      } catch (e) {
        notify(`Could not update pin: ${String(e)}`);
      }
    },
    [refresh, notify]
  );

  const handleFilterMemoryTag = useCallback(
    (tag: string) => {
      if (hasUnsavedInCurrentTab && tab !== "memory") {
        setPendingNav({ tab: "memory", memoryTag: tag });
        return;
      }
      commitNavigation("memory", undefined, undefined, tag);
    },
    [hasUnsavedInCurrentTab, tab, commitNavigation]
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

  const handleBootstrap = useCallback(
    async (selectedAgentIds?: string[]) => {
      try {
        const rep = await api.bootstrapFreshVault(selectedAgentIds ?? null);
        setLastSyncReport(rep);
        await refresh();
        notify(
          rep.synced_agents > 0
            ? `Ready — connected ${rep.synced_agents} tool(s)`
            : "Shared memory folder is ready"
        );
      } catch (e) {
        notify(`Setup failed: ${String(e)}`);
      }
    },
    [notify, refresh]
  );

  const openVaultPathRef = useRef(handleOpenVaultPath);
  openVaultPathRef.current = handleOpenVaultPath;

  useEffect(() => {
    refresh();

    let disposed = false;
    let vaultDebounce: number | null = null;
    const scheduleRefresh = () => {
      if (vaultDebounce !== null) window.clearTimeout(vaultDebounce);
      vaultDebounce = window.setTimeout(() => {
        vaultDebounce = null;
        void refresh();
      }, 120);
    };

    const unsubs: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((u) => {
        if (disposed) u();
        else unsubs.push(u);
      });
    };

    register(
      api.onVaultChanged((ev) => {
        if (ev.paths && ev.paths.length > 0) {
          setLastChangedPaths(ev.paths);
          setVaultRevision((r) => r + 1);
        }
        scheduleRefresh();
      })
    );
    register(api.onTraySyncComplete(() => scheduleRefresh()));
    register(
      api.onOpenVaultPath((relPath) => {
        if (relPath) openVaultPathRef.current(relPath);
      })
    );
    register(
      api.onUpdateProgress((prog) => {
        setUpdateProgress(prog);
      })
    );

    return () => {
      disposed = true;
      if (vaultDebounce !== null) window.clearTimeout(vaultDebounce);
      unsubs.forEach((u) => u());
    };
  }, [refresh]);

  // Silent background check for app updates (3s after launch, then every 6 hours)
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let cancelled = false;
    const runSilentCheck = () => {
      void api
        .checkForUpdates(false)
        .then((info) => {
          if (!cancelled) setUpdateInfo(info);
        })
        .catch(() => {
          // Offline or rate-limited: fail silently in the background
        });
    };
    const startupTimer = window.setTimeout(runSilentCheck, 3000);
    const periodicTimer = window.setInterval(runSilentCheck, 6 * 60 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(startupTimer);
      window.clearInterval(periodicTimer);
    };
  }, []);

  const handleCheckForUpdates = useCallback(async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const info = await api.checkForUpdates(true);
      setUpdateInfo(info);
      if (info.update_available) {
        setSettingsSection(null);
        setShowUpdateModal(true);
      } else if (info.latest_version !== info.current_version && !info.supported_arch) {
        notify(
          `MemoryDeck ${info.latest_version} is available on GitHub (one click updates require Apple Silicon)`
        );
      } else if (info.latest_version !== info.current_version) {
        notify(
          `MemoryDeck ${info.latest_version} is still finishing setup on the server. Try again in a few minutes.`
        );
      } else {
        notify(`MemoryDeck ${info.current_version} is up to date`);
      }
    } catch (e) {
      notify(String(e));
    } finally {
      setCheckingUpdate(false);
    }
  }, [checkingUpdate, notify]);

  const handleInstallAppUpdate = useCallback(async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateAwaitingRestart(false);
    setUpdateError(null);
    setUpdateProgress({
      stage: "checking",
      percent: 5,
      message: "Preparing update…",
    });
    try {
      const res = await api.installAppUpdate();
      if (!res.relaunch_scheduled) {
        setInstallingUpdate(false);
        setUpdateAwaitingRestart(true);
        return;
      }
      if (relaunchFallbackTimerRef.current !== null) {
        window.clearTimeout(relaunchFallbackTimerRef.current);
      }
      relaunchFallbackTimerRef.current = window.setTimeout(() => {
        relaunchFallbackTimerRef.current = null;
        setInstallingUpdate(false);
        setUpdateAwaitingRestart(true);
      }, 4500);
    } catch (e) {
      setUpdateError(String(e));
      setInstallingUpdate(false);
    }
  }, [installingUpdate]);

  useEffect(() => {
    if (snapshot?.config) {
      hydrateKeybindings(snapshot.config.keybindings);
      if (
        snapshot.config.glass_style !== undefined ||
        snapshot.config.glass_transparency !== undefined
      ) {
        const next: LiquidGlassPrefs = {
          style: normalizeGlassStyle(snapshot.config.glass_style),
          transparency: normalizeGlassTransparency(snapshot.config.glass_transparency),
        };
        setGlassPrefs((prev) =>
          prev.style === next.style && prev.transparency === next.transparency ? prev : next
        );
        saveLocalGlassPrefs(next);
      }
    }
  }, [snapshot?.config]);

  const handlePreviewGlass = useCallback((next: LiquidGlassPrefs) => {
    const clean: LiquidGlassPrefs = {
      style: normalizeGlassStyle(next.style),
      transparency: normalizeGlassTransparency(next.transparency),
    };
    setGlassPrefs(clean);
  }, []);

  const handleCommitGlass = useCallback(async (next: LiquidGlassPrefs) => {
    const clean: LiquidGlassPrefs = {
      style: normalizeGlassStyle(next.style),
      transparency: normalizeGlassTransparency(next.transparency),
    };
    setGlassPrefs(clean);
    saveLocalGlassPrefs(clean);
    try {
      await api.setLiquidGlass(clean.style, clean.transparency, true);
      setSnapshot((s) =>
        s
          ? {
              ...s,
              config: {
                ...s.config,
                glass_style: clean.style,
                glass_transparency: clean.transparency,
              },
            }
          : s
      );
    } catch {
      // Browser preview fallback: local CSS vars already applied
    }
  }, []);

  const handleSaveKeybindings = useCallback(
    async (nextOverrides: Record<string, string>) => {
      const prev = snapshot?.config.keybindings ?? {};
      hydrateKeybindings(nextOverrides);
      try {
        const updatedCfg = await api.saveKeybindings(nextOverrides);
        hydrateKeybindings(updatedCfg.keybindings);
        setSnapshot((s) => (s ? { ...s, config: updatedCfg } : s));
        const count = Object.keys(updatedCfg.keybindings ?? {}).length;
        notify(count === 0 ? "Reset keyboard shortcuts to defaults" : "Saved keyboard shortcuts");
      } catch (e) {
        hydrateKeybindings(prev);
        notify(`Could not save shortcuts: ${String(e)}`);
      }
    },
    [snapshot?.config.keybindings, notify]
  );

  // Customizable macOS keyboard shortcuts (defaults match VS Code)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (installingUpdate) {
        e.preventDefault();
        return;
      }
      if (showUpdateModal) {
        return;
      }
      if (matchesBinding(e, "command_palette")) {
        e.preventDefault();
        setSettingsSection(null);
        if (showPalette && paletteInitialQuery === ">") {
          setShowPalette(false);
        } else {
          setPaletteInitialQuery(">");
          setShowPalette(true);
        }
        return;
      }

      if (matchesBinding(e, "quick_open") || matchesBinding(e, "search_commands")) {
        e.preventDefault();
        setSettingsSection(null);
        if (showPalette && paletteInitialQuery === "") {
          setShowPalette(false);
        } else {
          setPaletteInitialQuery("");
          setShowPalette(true);
        }
        return;
      }

      if (matchesBinding(e, "open_settings")) {
        e.preventDefault();
        setShowPalette(false);
        setSettingsSection((prev) => (prev === "appearance" ? null : "appearance"));
        return;
      }

      if (matchesBinding(e, "open_shortcuts")) {
        const el = document.activeElement as HTMLElement | null;
        const tag = (el?.tagName ?? "").toLowerCase();
        if (
          !settingsSection &&
          (tag === "input" || tag === "textarea" || tag === "select" || el?.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        setShowPalette(false);
        setSettingsSection((prev) => (prev === "shortcuts" ? null : "shortcuts"));
        return;
      }

      if (showPalette || settingsSection !== null || document.querySelector('[data-modal="true"]')) {
        return;
      }

      if (matchesBinding(e, "toggle_sidebar")) {
        e.preventDefault();
        setSidebarCollapsed((prev) => !prev);
        return;
      }

      if (matchesBinding(e, "refresh")) {
        e.preventDefault();
        void refresh();
        return;
      }

      const tabBindings: Array<["tab_home" | "tab_agents" | "tab_playbooks" | "tab_memory" | "tab_sources" | "tab_devices" | "tab_sync", NavTab]> = [
        ["tab_home", "home"],
        ["tab_agents", "agents"],
        ["tab_playbooks", "playbooks"],
        ["tab_memory", "memory"],
        ["tab_sources", "sources"],
        ["tab_devices", "devices"],
        ["tab_sync", "sync"],
      ];
      for (const [actId, target] of tabBindings) {
        if (matchesBinding(e, actId)) {
          e.preventDefault();
          handleSelectTab(target);
          return;
        }
      }

      if (matchesBinding(e, "new_item")) {
        if (tab === "memory") {
          e.preventDefault();
          setRequestedCreateNote(true);
        } else if (tab === "sources") {
          e.preventDefault();
          setRequestedCreateSource(true);
        } else if (tab === "playbooks") {
          e.preventDefault();
          setRequestedCreateSkill(true);
        } else if (tab === "home") {
          e.preventDefault();
          handleNewMemoryNote();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    refresh,
    handleSelectTab,
    handleNewMemoryNote,
    tab,
    showPalette,
    paletteInitialQuery,
    settingsSection,
    installingUpdate,
    showUpdateModal,
  ]);

  if (snapshot && !snapshot.vault_initialized) {
    return (
      <Suspense fallback={null}>
        <OnboardingView
          snapshot={snapshot}
          onBootstrap={handleBootstrap}
          onRefresh={refresh}
        />
      </Suspense>
    );
  }

  const isSplitPane =
    tab === "agents" ||
    tab === "playbooks" ||
    tab === "memory" ||
    tab === "sources" ||
    tab === "devices";

  const viewFallback = (
    <div className="h-full flex items-center justify-center text-xs" style={{ color: "var(--ink-3)" }}>
      Loading…
    </div>
  );

  return (
    <div
      className="glass-window-shell flex h-screen w-screen overflow-hidden"
      style={{ color: "var(--ink)" }}
    >
      {!sidebarCollapsed && (
        <Sidebar
          active={tab}
          onSelect={handleSelectTab}
          snapshot={snapshot}
          onOpenPalette={() => {
            setPaletteInitialQuery("");
            setShowPalette(true);
          }}
          onOpenSettings={() => setSettingsSection("appearance")}
          onToggleSidebar={() => setSidebarCollapsed(true)}
          dark={dark}
          onToggleTheme={() => setDark((d) => !d)}
          playbooksDirty={playbooksDirty}
          memoryDirty={memoryDirty}
          sourcesDirty={sourcesDirty}
          updateInfo={updateInfo}
          onOpenUpdate={() => {
            setUpdateError(null);
            setShowUpdateModal(true);
          }}
        />
      )}

      <main
        className={`glass-stage glass-bevel flex-1 flex flex-col min-w-0 h-[calc(100vh-20px)] my-2.5 mr-2.5 ${
          sidebarCollapsed ? "ml-2.5" : "ml-1.5"
        } rounded-[20px] overflow-hidden relative`}
      >
        {/* Native macOS titlebar drag & double-click zoom region (compact 20px strip so scrolled content stays clickable) */}
        <div
          data-tauri-drag-region
          className="h-5 w-full absolute top-0 left-0 z-10 pointer-events-auto"
        />

        {sidebarCollapsed && (
          <div className="fixed top-2.5 left-[80px] z-20 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title={`Show sidebar${kb.compact("toggle_sidebar") ? ` (${kb.compact("toggle_sidebar")})` : ""}`}
              className="glass-pill h-7 px-2 rounded-full inline-flex items-center justify-center cursor-pointer"
              style={{ color: "var(--ink-2)" }}
            >
              <PanelLeftOpen className="w-3.5 h-3.5" />
            </button>
            {updateInfo?.update_available && (
              <button
                type="button"
                onClick={() => {
                  setUpdateError(null);
                  setShowUpdateModal(true);
                }}
                className="glass-pill h-7 px-2.5 rounded-full inline-flex items-center gap-1.5 text-[11.5px] font-medium cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                <ArrowDownCircle className="w-3.5 h-3.5" />
                <span className="tabular">Update · {updateInfo.latest_version}</span>
              </button>
            )}
          </div>
        )}

        {/* Inline Unsaved Changes Guard when switching tabs away from Playbooks or Memory */}
        {pendingNav && (
          <div
            className="px-10 pt-8 pb-3 border-b flex items-center justify-between gap-3 text-xs shrink-0 z-20"
            style={{ backgroundColor: "var(--warn-soft)", borderColor: "var(--hairline)" }}
          >
            <span className="font-medium" style={{ color: "var(--warn)" }}>
              You have unsaved edits in {tab === "memory" ? "Memory" : tab === "sources" ? "Sources" : "Rules & Skills"}. Discard changes and leave?
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPendingNav(null)}
                className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer font-medium"
              >
                Keep editing
              </button>
              <button
                onClick={() =>
                  commitNavigation(
                    pendingNav.tab,
                    pendingNav.path,
                    pendingNav.createIntent,
                    pendingNav.memoryTag,
                    pendingNav.findQuery
                  )
                }
                className="h-7 px-2.5 rounded-md cursor-pointer font-medium text-white"
                style={{ backgroundColor: "var(--err-solid)" }}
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
          viewFallback
        ) : isSplitPane ? (
          <div className="flex-1 min-h-0 overflow-hidden">
            <Suspense fallback={viewFallback}>
              {tab === "agents" && (
                <RegistryView
                  snapshot={snapshot}
                  lastSyncReport={lastSyncReport}
                  syncing={syncing}
                  onSyncAll={handleSyncAll}
                  onConnectAgent={handleConnectAgent}
                  onOpenVaultPath={handleOpenVaultPath}
                  onRefresh={refresh}
                  onNotify={notify}
                />
              )}
              {tab === "playbooks" && (
                <SkillsRulesView
                  snapshot={snapshot}
                  requestedFile={requestedPlaybookPath}
                  onConsumeRequestedFile={() => setRequestedPlaybookPath(null)}
                  initialFindQuery={requestedFindQuery}
                  onConsumeInitialFindQuery={() => setRequestedFindQuery(null)}
                  requestedCreateSkill={requestedCreateSkill}
                  onConsumeCreateSkill={() => setRequestedCreateSkill(false)}
                  paletteOpen={showPalette || settingsSection !== null || showConsolidate || showUpdateModal}
                  vaultRevision={vaultRevision}
                  lastChangedPaths={lastChangedPaths}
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
                  initialFindQuery={requestedFindQuery}
                  onConsumeInitialFindQuery={() => setRequestedFindQuery(null)}
                  requestedTag={requestedMemoryTag}
                  onConsumeRequestedTag={() => setRequestedMemoryTag(null)}
                  requestedCreateNote={requestedCreateNote}
                  onConsumeCreateNote={() => setRequestedCreateNote(false)}
                  paletteOpen={showPalette || settingsSection !== null || showConsolidate || showUpdateModal}
                  vaultRevision={vaultRevision}
                  lastChangedPaths={lastChangedPaths}
                  onTogglePin={handleTogglePin}
                  onDirtyChange={setMemoryDirty}
                  onOpenVaultPath={handleOpenVaultPath}
                  onRefresh={refresh}
                  onNotify={notify}
                />
              )}
              {tab === "sources" && (
                <SourcesView
                  snapshot={snapshot}
                  requestedPath={requestedSourcePath}
                  onConsumeRequestedPath={() => setRequestedSourcePath(null)}
                  initialFindQuery={requestedFindQuery}
                  onConsumeInitialFindQuery={() => setRequestedFindQuery(null)}
                  requestedCreateSource={requestedCreateSource}
                  onConsumeCreateSource={() => setRequestedCreateSource(false)}
                  paletteOpen={showPalette || settingsSection !== null || showConsolidate || showUpdateModal}
                  vaultRevision={vaultRevision}
                  lastChangedPaths={lastChangedPaths}
                  onTogglePin={handleTogglePin}
                  onDirtyChange={setSourcesDirty}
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
            </Suspense>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            {tab === "home" && (
              <OverviewView
                snapshot={snapshot}
                onRefresh={refresh}
                onOpenVaultPath={handleOpenVaultPath}
                onNewMemoryNote={handleNewMemoryNote}
                onTogglePin={handleTogglePin}
                onFilterMemoryTag={handleFilterMemoryTag}
                onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
                onConnectAgent={handleConnectAgent}
                onReindex={handleReindex}
                onOpenConsolidate={() => setShowConsolidate(true)}
                onNotify={notify}
                syncing={syncing}
              />
            )}
            {tab === "sync" && (
              <Suspense fallback={viewFallback}>
                <SyncGitView
                  snapshot={snapshot}
                  onOpenVaultPath={handleOpenVaultPath}
                  onOpenDevices={() => handleSelectTab("devices")}
                  onOpenSettings={() => setSettingsSection("general")}
                  onRefresh={refresh}
                  onNotify={notify}
                />
              </Suspense>
            )}
          </div>
        )}
      </main>

      {showPalette && snapshot && (
        <Suspense fallback={null}>
          <CommandPalette
            snapshot={snapshot}
            dark={dark}
            initialQuery={paletteInitialQuery}
            sidebarCollapsed={sidebarCollapsed}
            onClose={() => setShowPalette(false)}
            onNavigate={handleSelectTab}
            onOpenVaultPath={handleOpenVaultPath}
            onNewMemoryNote={handleNewMemoryNote}
            onNewSource={handleNewSource}
            onNewSkill={handleNewSkill}
            onToggleTheme={() => setDark((d) => !d)}
            onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
            onOpenSettings={() => setSettingsSection("appearance")}
            onOpenShortcuts={() => setSettingsSection("shortcuts")}
            onOpenConsolidate={() => setShowConsolidate(true)}
            onCheckForUpdates={() => void handleCheckForUpdates()}
            onAutoDiscoverSyncAll={handleAutoDiscoverSyncAll}
            onSyncAllDevices={handleSyncAllDevices}
            onConnectAgent={handleConnectAgent}
            onSnapshotGit={handleSnapshotGit}
            onReindex={handleReindex}
          />
        </Suspense>
      )}

      {settingsSection !== null && snapshot && (
        <Suspense fallback={null}>
          <SettingsModal
            snapshot={snapshot}
            initialSection={settingsSection}
            dark={dark}
            onSetDark={setDark}
            glassPrefs={glassPrefs}
            onPreviewGlass={handlePreviewGlass}
            onCommitGlass={handleCommitGlass}
            onSaveKeybindings={handleSaveKeybindings}
            onReindex={handleReindex}
            onRefresh={refresh}
            onNotify={notify}
            updateInfo={updateInfo}
            checkingUpdate={checkingUpdate}
            onCheckForUpdates={handleCheckForUpdates}
            onOpenUpdateModal={() => {
              setUpdateError(null);
              setShowUpdateModal(true);
            }}
            onClose={() => setSettingsSection(null)}
          />
        </Suspense>
      )}

      {showUpdateModal && updateInfo && (
        <Suspense fallback={null}>
          <UpdateModal
            updateInfo={updateInfo}
            installing={installingUpdate}
            awaitingManualRestart={updateAwaitingRestart}
            progress={updateProgress}
            error={updateError}
            hasUnsavedEdits={playbooksDirty || memoryDirty || sourcesDirty}
            onInstall={handleInstallAppUpdate}
            onClose={() => {
              if (!installingUpdate) {
                setShowUpdateModal(false);
                setUpdateError(null);
                setUpdateAwaitingRestart(false);
              }
            }}
          />
        </Suspense>
      )}

      {showConsolidate && snapshot && (
        <Suspense fallback={null}>
          <ConsolidateDrawer
            configDreamAgent={snapshot.config.dream_agent ?? ""}
            configDreamModels={snapshot.config.dream_agent_models}
            onClose={() => setShowConsolidate(false)}
            onOpenVaultPath={handleOpenVaultPath}
            onRefresh={refresh}
            onNotify={notify}
          />
        </Suspense>
      )}

      {/* Quiet floating bottom-right Liquid Glass toast above all modals */}
      {toast && (
        <div
          className="animate-toast-in glass-pill fixed bottom-5 right-6 z-[70] max-w-md px-4 py-2.5 rounded-2xl text-xs font-medium leading-snug flex items-center gap-3"
          style={{ color: "var(--ink)" }}
        >
          <span className="min-w-0">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                const act = toast.action;
                setToast(null);
                act?.onClick();
              }}
              className="px-2 py-1 rounded-md text-xs font-semibold cursor-pointer shrink-0"
              style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
