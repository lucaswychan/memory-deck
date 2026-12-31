import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowUpDown,
  BookOpen,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { resolveWikilinkPath } from "../components/MarkdownView";
import { LiquidGlassTrack } from "../components/LiquidGlassTrack";
import { getMobileTransport, MobileAuthError } from "./mobileApi";
import type {
  IosSyncConfig,
  MobileNotePayload,
  MobileNoteSummary,
  MobileSaveOutcome,
  MobileSaveRequest,
  MobileSearchResponse,
  MobileSnapshot,
} from "./mobileTypes";
import { NoteReaderSheet } from "./NoteReaderSheet";
import { CaptureSheet } from "./CaptureSheet";
import { MagneticGlassButton } from "./MagneticGlassButton";
import { SwipeableNoteRow } from "./SwipeableNoteRow";
import { useEdgeSwipeBack } from "./useEdgeSwipeBack";

type MobileTab = "recall" | "memory" | "sources" | "skills" | "sync";
type ThemePref = "system" | "light" | "dark";
const MOBILE_TAB_ORDER: MobileTab[] = ["recall", "memory", "sources", "skills", "sync"];

const CORE_PILLS: Array<{ path: string; label: string; dot: string }> = [
  { path: "MEMORY.md", label: "Memory", dot: "var(--accent)" },
  { path: "USER.md", label: "Profile", dot: "var(--ok)" },
  { path: "AGENTS.md", label: "Rules", dot: "var(--ink-2)" },
  { path: "04_progress/active_context.md", label: "Focus", dot: "var(--warn)" },
];

function noteTypeDotColor(noteType: string, folder: string): string {
  if (folder === "source" || noteType === "source") return "var(--accent-sources)";
  if (folder === "journal" || noteType === "journal") return "var(--accent-hover)";
  if (noteType === "decision") return "var(--accent)";
  if (noteType === "fact") return "var(--ok)";
  if (noteType === "lesson") return "var(--warn)";
  return "var(--ink-3)";
}

function canEditSummary(n: MobileNoteSummary): boolean {
  return (
    n.rel_path === "MEMORY.md" ||
    n.rel_path === "USER.md" ||
    n.rel_path === "04_progress/active_context.md" ||
    n.rel_path.startsWith("02_memory/") ||
    n.rel_path.startsWith("05_journals/") ||
    n.rel_path.startsWith("06_sources/")
  );
}

function canDeleteSummary(n: MobileNoteSummary): boolean {
  return (
    (n.rel_path.startsWith("02_memory/") && !n.rel_path.startsWith("02_memory/templates/")) ||
    n.rel_path.startsWith("05_journals/") ||
    n.rel_path.startsWith("06_sources/")
  );
}

function cleanSnippet(raw: string): string {
  return raw
    .replace(/^>\s*/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/^[-*•]\s+/, "")
    .replace(/\*/g, "")
    .trim();
}

function formatRelativeHkt(unixSec: number, nowSec?: number): string {
  if (!unixSec) return "";
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const diff = Math.max(0, now - unixSec);
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Hong_Kong",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(unixSec * 1000));
  } catch {
    return "";
  }
}

function applyThemePreference(pref: ThemePref) {
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const isDark = pref === "dark" || (pref === "system" && prefersDark);
  document.documentElement.classList.toggle("dark", isDark);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", isDark ? "#0d1014" : "#eef2f5");
  }
}

function MemoryDeckGlyph() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2.5L21 7.5L12 12.5L3 7.5L12 2.5Z" fill="#0E567D" />
      <path
        d="M3 12L12 17L21 12"
        stroke="#2F78A0"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3 16.5L12 21.5L21 16.5"
        stroke="#7EB2CF"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function MobileApp() {
  const transport = useMemo(() => getMobileTransport(), []);
  const isNative = transport.mode === "native_ios";

  const [tab, setTab] = useState<MobileTab>("recall");
  const [tabHistory, setTabHistory] = useState<MobileTab[]>([]);
  const [tabTransitionDir, setTabTransitionDir] = useState<"left" | "right" | null>(null);
  const [readerSwipeProgress, setReaderSwipeProgress] = useState(0);
  const rootShellRef = useRef<HTMLDivElement>(null);
  const dockDragStartTabRef = useRef<MobileTab | null>(null);
  const [themePref, setThemePref] = useState<ThemePref>(() => {
    try {
      const saved = localStorage.getItem("memorydeck-mobile-theme");
      if (saved === "light" || saved === "dark" || saved === "system") return saved;
    } catch {
      // ignore
    }
    return "system";
  });

  // Auth state (Web /app mode requires passcode cookie; Native iOS starts unlocked offline)
  const [authChecked, setAuthChecked] = useState(isNative);
  const [unlocked, setUnlocked] = useState(isNative);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [showPasscode, setShowPasscode] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [lockoutSecs, setLockoutSecs] = useState(0);

  // Notes data & live freshness
  const [snapshot, setSnapshot] = useState<MobileSnapshot | null>(null);
  const [syncConfig, setSyncConfig] = useState<IosSyncConfig | null>(null);
  const [loadingSnap, setLoadingSnap] = useState(false);
  const [lastRefreshedSec, setLastRefreshedSec] = useState<number>(0);
  const [clockSec, setClockSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const lastAutoRefreshRef = useRef<number>(0);

  // Scroll hairline + pull-to-refresh state
  const scrollRef = useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [pullPx, setPullPx] = useState(0);
  const pullStartYRef = useRef<number | null>(null);
  const pullTriggeredRef = useRef(false);

  // Recall search state
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<MobileSearchResponse | null>(null);

  // Memory & Sources filters, inline search, sorting, swipe & multi-select
  const [memFilter, setMemFilter] = useState<
    "all" | "decision" | "fact" | "lesson" | "journal" | "root"
  >("all");
  const [activeOnly, setActiveOnly] = useState(false);
  const [memSearch, setMemSearch] = useState("");
  const [memSort, setMemSort] = useState<"recent" | "title">("recent");
  const [srcTag, setSrcTag] = useState<string>("all");
  const [srcSearch, setSrcSearch] = useState("");
  const [srcSort, setSrcSort] = useState<"recent" | "title">("recent");
  const [openSwipeRowId, setOpenSwipeRowId] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [batchConfirmDelete, setBatchConfirmDelete] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);

  // Slide-over Reader Backstack
  const [readerStack, setReaderStack] = useState<string[]>([]);
  const [readerNote, setReaderNote] = useState<MobileNotePayload | null>(null);
  const [loadingReader, setLoadingReader] = useState(false);
  const readerReqRef = useRef(0);

  // Capture / Edit sheet
  const [captureOpen, setCaptureOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<MobileNotePayload | null>(null);

  // Native iOS Mac pairing & sync controls
  const [serverUrlInput, setServerUrlInput] = useState("");
  const [pairPasscodeInput, setPairPasscodeInput] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncAuthExpired, setSyncAuthExpired] = useState(false);
  const [lastSyncMsg, setLastSyncMsg] = useState<string | null>(null);
  const serverUrlInitializedRef = useRef(false);

  // Quiet toast
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  // Activate scoped mobile root class & theme-color
  useEffect(() => {
    document.documentElement.classList.add("mobile-root");
    return () => {
      document.documentElement.classList.remove("mobile-root");
    };
  }, []);

  // Tick relative clock every 30s so "Updated just now" stays accurate
  useEffect(() => {
    const id = window.setInterval(() => setClockSec(Math.floor(Date.now() / 1000)), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    applyThemePreference(themePref);
    try {
      localStorage.setItem("memorydeck-mobile-theme", themePref);
    } catch {
      // ignore
    }
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq || themePref !== "system") return;
    const onChange = () => applyThemePreference("system");
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [themePref]);

  // Countdown timer on 429 rate-limit lockout
  useEffect(() => {
    if (lockoutSecs <= 0) return;
    const t = window.setInterval(() => {
      setLockoutSecs((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockoutSecs]);

  const loadSnapshot = useCallback(
    async (opts?: { forceRefresh?: boolean; announce?: boolean }) => {
      const forceRefresh = Boolean(opts?.forceRefresh);
      setLoadingSnap(true);
      try {
        const [snap, cfg] = await Promise.all([
          transport.getSnapshot(forceRefresh),
          transport.getSyncConfig(),
        ]);
        setSnapshot(snap);
        const now = Math.floor(Date.now() / 1000);
        setLastRefreshedSec(now);
        setClockSec(now);
        if (cfg) {
          setSyncConfig(cfg);
          if (cfg.server_url && !serverUrlInitializedRef.current) {
            serverUrlInitializedRef.current = true;
            setServerUrlInput(cfg.server_url);
          }
        }
        if (opts?.announce) {
          const count = snap.notes.filter((n) => n.folder !== "skill").length;
          notify(`Updated · ${count} notes`);
        }
      } catch (e) {
        if (e instanceof MobileAuthError && e.status === 401) {
          setUnlocked(false);
        } else {
          notify(e instanceof Error ? e.message : String(e));
        }
      } finally {
        setLoadingSnap(false);
      }
    },
    [transport, notify]
  );

  // Initial auth probe (/app web mode) + snapshot load
  useEffect(() => {
    let cancelled = false;
    async function boot() {
      if (!isNative) {
        try {
          const res = await transport.checkAuth();
          if (!cancelled) {
            setUnlocked(res.authenticated);
            setAuthChecked(true);
            if (res.authenticated) {
              void loadSnapshot({ forceRefresh: false });
            }
          }
        } catch {
          if (!cancelled) {
            setUnlocked(false);
            setAuthChecked(true);
          }
        }
      } else {
        void loadSnapshot({ forceRefresh: false });
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [isNative, transport]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset scroll hairline, open swipe tray & multi-select on tab change
  useEffect(() => {
    setScrolled(false);
    setOpenSwipeRowId(null);
    setSelectMode(false);
    setSelectedPaths(new Set());
    setBatchConfirmDelete(false);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [tab]);

  // Debounced 140ms Recall search
  useEffect(() => {
    if (!unlocked) return;
    const q = query.trim();
    if (q.length < 2) {
      setSearchRes(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await transport.search(q, 15);
        if (!cancelled) setSearchRes(res);
      } catch (e) {
        if (!cancelled) {
          if (e instanceof MobileAuthError && e.status === 401) {
            setUnlocked(false);
          } else {
            setSearchRes(null);
          }
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, unlocked, transport]);

  const knownPaths = useMemo(
    () => (snapshot?.notes ?? []).map((n) => n.rel_path),
    [snapshot?.notes]
  );

  const openNoteAtPath = useCallback(
    async (relPath: string, push = true) => {
      const id = ++readerReqRef.current;
      if (push) {
        setReaderStack((prev) =>
          prev[prev.length - 1] === relPath ? prev : [...prev, relPath]
        );
      }
      setLoadingReader(true);
      try {
        const payload = await transport.readNote(relPath);
        if (readerReqRef.current === id) {
          setReaderNote(payload);
        }
      } catch (e) {
        if (readerReqRef.current === id) {
          if (e instanceof MobileAuthError && e.status === 401) {
            setReaderStack([]);
            setUnlocked(false);
          } else {
            notify(`Could not open ${relPath}`);
            if (push) {
              setReaderStack((prev) => prev.slice(0, -1));
            }
          }
        }
      } finally {
        if (readerReqRef.current === id) setLoadingReader(false);
      }
    },
    [transport, notify]
  );

  const handleSyncNow = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const rep = await transport.syncNow();
      setSyncAuthExpired(false);
      const parts = [];
      if (rep.pushed > 0) parts.push(`pushed ${rep.pushed}`);
      if (rep.pulled > 0) parts.push(`pulled ${rep.pulled}`);
      if (rep.conflicts_created > 0) parts.push(`${rep.conflicts_created} conflict copy`);
      const summary =
        parts.length > 0
          ? `Synced (${parts.join(", ")}) · ${rep.total_indexed} notes`
          : `Up to date · ${rep.total_indexed} notes`;
      setLastSyncMsg(summary);
      notify(summary);
      await loadSnapshot({ forceRefresh: false });
    } catch (err) {
      if (err instanceof MobileAuthError && err.status === 401) {
        setSyncAuthExpired(true);
        setLastSyncMsg("Mac session expired or revoked. Re-enter your passcode below.");
        notify("Mac session expired. Relink in Sync tab.");
      } else {
        notify(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSyncing(false);
    }
  }, [syncing, transport, notify, loadSnapshot]);

  const handleRefresh = useCallback(
    async (announce = true) => {
      if (loadingSnap || syncing) return;
      if (isNative && syncConfig?.server_url) {
        await handleSyncNow();
      } else {
        await loadSnapshot({ forceRefresh: true, announce });
      }
      if (query.trim().length >= 2) {
        void transport.search(query.trim(), 15).then(setSearchRes).catch(() => {});
      }
      if (readerStack.length > 0) {
        void openNoteAtPath(readerStack[readerStack.length - 1], false);
      }
    },
    [loadingSnap, syncing, isNative, syncConfig?.server_url, handleSyncNow, loadSnapshot, query, transport, readerStack, openNoteAtPath]
  );

  // Automatic silent refresh when returning to the iPhone app from background
  useEffect(() => {
    if (!unlocked) return;
    const maybeAutoRefresh = () => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      if (captureOpen) return;
      const nowMs = Date.now();
      if (nowMs - lastAutoRefreshRef.current < 3000) return;
      lastAutoRefreshRef.current = nowMs;
      void handleRefresh(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeAutoRefresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", maybeAutoRefresh);
    window.addEventListener("focus", maybeAutoRefresh);
    window.addEventListener("online", maybeAutoRefresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", maybeAutoRefresh);
      window.removeEventListener("focus", maybeAutoRefresh);
      window.removeEventListener("online", maybeAutoRefresh);
    };
  }, [unlocked, captureOpen, handleRefresh]);

  // Smooth pull-to-refresh touch handlers
  const cancelPullToRefresh = useCallback(() => {
    pullStartYRef.current = null;
    pullTriggeredRef.current = false;
    setPullPx(0);
  }, []);

  const navigateToTab = useCallback(
    (nextTab: MobileTab, opts?: { pushHistory?: boolean; dir?: "left" | "right" }) => {
      if (nextTab === tab) return;
      const prevIdx = MOBILE_TAB_ORDER.indexOf(tab);
      const nextIdx = MOBILE_TAB_ORDER.indexOf(nextTab);
      setTabTransitionDir(opts?.dir ?? (nextIdx > prevIdx ? "right" : "left"));
      if (opts?.pushHistory !== false) {
        setTabHistory((prev) => {
          const next = prev[prev.length - 1] === tab ? prev : [...prev, tab];
          return next.slice(-20);
        });
      }
      setTab(nextTab);
    },
    [tab]
  );

  const canSwipeBackRoot =
    unlocked &&
    readerStack.length === 0 &&
    !captureOpen &&
    (selectMode || (tab === "recall" && query.trim().length > 0) || tabHistory.length > 0);

  const handleRootEdgeBack = useCallback(() => {
    if (selectMode) {
      setSelectMode(false);
      setSelectedPaths(new Set());
      setBatchConfirmDelete(false);
      return;
    }
    if (tab === "recall" && query.trim().length > 0) {
      setQuery("");
      setSearchRes(null);
      return;
    }
    setTabHistory((prev) => {
      if (prev.length === 0) return prev;
      const target = prev[prev.length - 1];
      setTabTransitionDir("left");
      setTab(target);
      return prev.slice(0, -1);
    });
  }, [selectMode, tab, query]);

  const rootSwipe = useEdgeSwipeBack(rootShellRef, {
    enabled: canSwipeBackRoot,
    edgeWidth: 44,
    commitRatio: 0.28,
    commitVelocity: 0.42,
    onLock: cancelPullToRefresh,
    onCommit: handleRootEdgeBack,
  });

  const handleTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (loadingSnap || syncing) return;
    const x = e.touches[0]?.clientX ?? 999;
    // Leave leftmost edge strip exclusively for interactive edge-swipe back
    if (canSwipeBackRoot && x <= 44) {
      pullStartYRef.current = null;
      return;
    }
    const el = scrollRef.current;
    if (!el || el.scrollTop > 2) {
      pullStartYRef.current = null;
      return;
    }
    pullStartYRef.current = e.touches[0]?.clientY ?? null;
    pullTriggeredRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLElement>) => {
    if (pullStartYRef.current === null) return;
    const el = scrollRef.current;
    if (!el || el.scrollTop > 2) {
      pullStartYRef.current = null;
      setPullPx(0);
      return;
    }
    const dy = (e.touches[0]?.clientY ?? pullStartYRef.current) - pullStartYRef.current;
    if (dy <= 6) {
      setPullPx(0);
      return;
    }
    // Rubber-band damping capped at 74px
    const damped = Math.min(74, Math.round((dy - 6) * 0.45));
    setPullPx(damped);
    pullTriggeredRef.current = damped >= 52;
  };

  const handleTouchEnd = () => {
    if (pullTriggeredRef.current) {
      void handleRefresh(true);
    }
    pullStartYRef.current = null;
    pullTriggeredRef.current = false;
    setPullPx(0);
  };

  const handleBackFromReader = useCallback(() => {
    setReaderSwipeProgress(0);
    if (readerStack.length <= 1) {
      readerReqRef.current += 1;
      setReaderStack([]);
      setReaderNote(null);
      return;
    }
    const nextStack = readerStack.slice(0, -1);
    setReaderStack(nextStack);
    void openNoteAtPath(nextStack[nextStack.length - 1], false);
  }, [readerStack, openNoteAtPath]);

  const handleWikilink = useCallback(
    (target: string) => {
      const resolved = resolveWikilinkPath(target, knownPaths);
      if (resolved) {
        void openNoteAtPath(resolved, true);
        return;
      }
      const clean = target.split("#")[0].trim().replace(/^\.?\//, "");
      if (clean && (clean.includes("/") || clean.endsWith(".md"))) {
        const direct = clean.endsWith(".md") ? clean : `${clean}.md`;
        void openNoteAtPath(direct, true);
      } else {
        notify(`Note not found: ${target}`);
      }
    },
    [knownPaths, openNoteAtPath, notify]
  );

  const handleCopyCitation = useCallback(
    async (relPath: string) => {
      const slug = relPath.replace(/\.md$/i, "");
      const cite = `[[${slug}]]`;
      try {
        await navigator.clipboard.writeText(cite);
        notify(`Copied ${cite}`);
      } catch {
        notify(cite);
      }
    },
    [notify]
  );

  const handleSaveNote = useCallback(
    async (req: MobileSaveRequest): Promise<MobileSaveOutcome> => {
      const outcome = await transport.saveNote(req);
      if (outcome.ok) {
        await loadSnapshot({ forceRefresh: false });
        if (query.trim().length >= 2) {
          void transport.search(query.trim(), 15).then(setSearchRes).catch(() => {});
        }
        const openTarget = outcome.conflict_rel_path || outcome.rel_path;
        if (outcome.conflict && outcome.conflict_rel_path) {
          notify(`Saved conflict copy: ${outcome.conflict_rel_path.split("/").pop()}`);
        } else {
          notify(req.mode === "create" ? "Saved note" : "Note updated");
        }
        if (readerStack.length > 0 && openTarget) {
          void openNoteAtPath(openTarget, Boolean(outcome.conflict_rel_path));
        }
      }
      return outcome;
    },
    [transport, loadSnapshot, notify, readerStack.length, openNoteAtPath, query]
  );

  const handleQuickEditPath = useCallback(
    async (relPath: string) => {
      setOpenSwipeRowId(null);
      try {
        const payload = await transport.readNote(relPath);
        if (!payload.writable) {
          notify("This note is read-only on mobile");
          return;
        }
        setEditingNote(payload);
        setCaptureOpen(true);
      } catch (err) {
        if (err instanceof MobileAuthError && err.status === 401) {
          if (!isNative) {
            setUnlocked(false);
          } else {
            setSyncAuthExpired(true);
            notify("Mac session expired. Relink in Sync tab.");
          }
        } else {
          notify(err instanceof Error ? err.message : `Could not open ${relPath}`);
        }
      }
    },
    [transport, notify, isNative]
  );

  const toggleSelectPath = useCallback((relPath: string) => {
    setBatchConfirmDelete(false);
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedPaths(new Set());
    setBatchConfirmDelete(false);
  }, []);

  const handleBatchDelete = useCallback(async () => {
    const targets = [...selectedPaths];
    if (targets.length === 0 || batchDeleting) return;
    if (!batchConfirmDelete) {
      setBatchConfirmDelete(true);
      return;
    }
    setBatchDeleting(true);
    let deleted = 0;
    let failed = 0;
    try {
      for (const relPath of targets) {
        try {
          await transport.deleteNote(relPath);
          deleted += 1;
        } catch (err) {
          if (err instanceof MobileAuthError && err.status === 401) {
            if (!isNative) {
              setUnlocked(false);
            } else {
              setSyncAuthExpired(true);
              notify("Mac session expired. Relink in Sync tab.");
            }
            break;
          }
          failed += 1;
        }
      }
      setReaderStack((prev) => prev.filter((p) => !selectedPaths.has(p)));
      exitSelectMode();
      await loadSnapshot({ forceRefresh: false });
      if (query.trim().length >= 2) {
        void transport.search(query.trim(), 15).then(setSearchRes).catch(() => {});
      }
      if (deleted > 0) {
        notify(
          failed > 0
            ? `Deleted ${deleted} note${deleted === 1 ? "" : "s"} (${failed} skipped)`
            : `Deleted ${deleted} note${deleted === 1 ? "" : "s"} (backups saved)`
        );
      } else if (failed > 0) {
        notify("Could not delete selected notes");
      }
    } finally {
      setBatchDeleting(false);
    }
  }, [
    selectedPaths,
    batchDeleting,
    batchConfirmDelete,
    transport,
    isNative,
    notify,
    exitSelectMode,
    loadSnapshot,
    query,
  ]);

  const handleDeleteNote = useCallback(
    async (relPath: string) => {
      try {
        await transport.deleteNote(relPath);
        const remaining = readerStack.filter((p) => p !== relPath);
        setReaderStack(remaining);
        if (remaining.length > 0) {
          void openNoteAtPath(remaining[remaining.length - 1], false);
        } else {
          setReaderNote(null);
        }
        await loadSnapshot({ forceRefresh: false });
        if (query.trim().length >= 2) {
          void transport.search(query.trim(), 15).then(setSearchRes).catch(() => {});
        }
        notify("Deleted note (backup saved)");
      } catch (err) {
        if (err instanceof MobileAuthError && err.status === 401) {
          if (!isNative) {
            setReaderStack([]);
            setUnlocked(false);
          } else {
            setSyncAuthExpired(true);
            notify("Mac session expired. Relink in Sync tab.");
          }
        } else {
          notify(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [transport, readerStack, openNoteAtPath, loadSnapshot, query, notify, isNative]
  );

  const handlePasscodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcodeInput.trim() || authLoading || lockoutSecs > 0) return;
    setAuthLoading(true);
    setAuthError(null);
    try {
      await transport.login(passcodeInput.trim());
      setPasscodeInput("");
      setUnlocked(true);
      await loadSnapshot({ forceRefresh: false });
    } catch (err) {
      if (err instanceof MobileAuthError && err.status === 429) {
        const secs = err.retryAfterSecs ?? 30;
        setLockoutSecs(secs);
        setAuthError(null);
      } else {
        setAuthError(err instanceof Error ? err.message : "Invalid passcode");
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLinkMac = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverUrlInput.trim() || !pairPasscodeInput.trim() || syncing) return;
    setSyncing(true);
    try {
      const rep = await transport.linkMac(serverUrlInput, pairPasscodeInput);
      setPairPasscodeInput("");
      setSyncAuthExpired(false);
      const msg = `Synced ${rep.pulled} notes · ${rep.total_indexed} indexed`;
      setLastSyncMsg(msg);
      notify(msg);
      await loadSnapshot({ forceRefresh: false });
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleLogout = async () => {
    try {
      await transport.logout();
      if (!isNative) {
        setUnlocked(false);
        setSnapshot(null);
      } else {
        setSyncConfig(null);
        notify("Unlinked Mac connection");
      }
    } catch (err) {
      notify(String(err));
    }
  };

  // Derived note collections (templates already excluded server-side and client-side)
  const notes = useMemo(
    () =>
      (snapshot?.notes ?? []).filter(
        (n) => !n.rel_path.includes("/templates/") && !n.rel_path.startsWith("templates/")
      ),
    [snapshot?.notes]
  );

  const rootByPath = useMemo(() => {
    const map = new Map<string, MobileNoteSummary>();
    for (const n of notes) {
      if (n.folder === "root") map.set(n.rel_path, n);
    }
    return map;
  }, [notes]);

  const recentNotes = useMemo(
    () => notes.filter((n) => n.folder !== "skill" && n.folder !== "root").slice(0, 16),
    [notes]
  );

  const memoryNotes = useMemo(() => {
    const q = memSearch.trim().toLowerCase();
    const list = notes.filter((n) => {
      if (n.folder !== "memory" && n.folder !== "journal" && n.folder !== "root") return false;
      if (activeOnly && n.status === "superseded") return false;
      if (memFilter === "root") {
        if (n.folder !== "root") return false;
      } else if (memFilter === "journal") {
        if (n.folder !== "journal" && n.note_type !== "journal") return false;
      } else if (memFilter !== "all") {
        if (n.note_type !== memFilter) return false;
      }
      if (q) {
        const hay = `${n.title} ${n.snippet} ${n.tags.join(" ")} ${n.rel_path}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (memSort === "title") {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [notes, memFilter, activeOnly, memSearch, memSort]);

  const sourceNotes = useMemo(() => notes.filter((n) => n.folder === "source"), [notes]);
  const skillNotes = useMemo(() => notes.filter((n) => n.folder === "skill"), [notes]);
  const conflictNotes = useMemo(() => notes.filter((n) => n.is_conflict), [notes]);

  const sourceTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of sourceNotes) {
      for (const t of s.tags) {
        const clean = t.trim().toLowerCase();
        if (!clean || clean === "source") continue;
        counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([tag]) => tag);
  }, [sourceNotes]);

  const filteredSources = useMemo(() => {
    const q = srcSearch.trim().toLowerCase();
    const list = sourceNotes.filter((s) => {
      if (srcTag !== "all" && !s.tags.some((t) => t.toLowerCase() === srcTag)) return false;
      if (q) {
        const hay = `${s.title} ${s.snippet} ${s.tags.join(" ")} ${s.rel_path}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (srcSort === "title") {
      return [...list].sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [sourceNotes, srcTag, srcSearch, srcSort]);

  const isStandalonePwa =
    typeof window !== "undefined" &&
    (window.matchMedia?.("(display-mode: standalone)").matches ||
      Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone));

  // Loading auth gate
  if (!authChecked) {
    return (
      <div
        className="mobile-shell h-[100dvh] w-screen flex items-center justify-center"
        style={{ backgroundColor: "var(--canvas)", color: "var(--ink-3)" }}
      >
        <span className="text-[14px]">Connecting…</span>
      </div>
    );
  }

  // Passcode Unlock Screen (Web /app mode)
  if (!unlocked) {
    const hostLabel = typeof window !== "undefined" ? window.location.host : "MemoryDeck";
    return (
      <div
        className="mobile-shell h-[100dvh] w-screen flex flex-col items-center justify-center px-6"
        style={{
          backgroundColor: "var(--canvas)",
          color: "var(--ink)",
          paddingTop: "env(safe-area-inset-top, 0px)",
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
        }}
      >
        <form onSubmit={handlePasscodeSubmit} className="w-full max-w-[340px] space-y-5">
          <div className="flex flex-col items-center text-center space-y-2.5">
            <div
              className="w-12 h-12 rounded-[14px] border flex items-center justify-center"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline-strong)",
              }}
            >
              <MemoryDeckGlyph />
            </div>
            <h1 className="text-[22px] font-semibold tracking-[-0.025em]">MemoryDeck</h1>
            <p className="text-[14px]" style={{ color: "var(--ink-2)" }}>
              Enter passcode to unlock <span className="font-mono text-[12.5px]">{hostLabel}</span>
            </p>
          </div>

          <div className="relative">
            <input
              type={showPasscode ? "text" : "password"}
              value={passcodeInput}
              onChange={(e) => setPasscodeInput(e.target.value)}
              placeholder="MemoryDeck passcode"
              autoComplete="current-password"
              enterKeyHint="go"
              className="w-full h-12 pl-3.5 pr-12 rounded-[12px] border font-mono"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline-strong)",
                color: "var(--ink)",
              }}
            />
            <button
              type="button"
              onClick={() => setShowPasscode((v) => !v)}
              aria-label={showPasscode ? "Hide passcode" : "Show passcode"}
              className="w-11 h-11 absolute right-0.5 top-0.5 inline-flex items-center justify-center cursor-pointer"
              style={{ color: "var(--ink-3)" }}
            >
              {showPasscode ? <EyeOff className="w-[18px] h-[18px]" /> : <Eye className="w-[18px] h-[18px]" />}
            </button>
          </div>

          {(authError || lockoutSecs > 0) && (
            <div
              className="px-3.5 py-2.5 rounded-[11px] text-[13px] font-medium text-center"
              style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
            >
              {lockoutSecs > 0 ? `Too many attempts. Try again in ${lockoutSecs}s.` : authError}
            </div>
          )}

          <button
            type="submit"
            disabled={authLoading || lockoutSecs > 0 || !passcodeInput.trim()}
            className="mobile-press w-full h-12 rounded-[12px] text-[15px] font-semibold btn-primary cursor-pointer disabled:opacity-45"
          >
            {authLoading ? "Unlocking…" : "Unlock MemoryDeck"}
          </button>

          <p className="text-center text-[12px]" style={{ color: "var(--ink-3)" }}>
            Session uses an HttpOnly cookie. Passcode is never stored in localStorage.
          </p>
        </form>
      </div>
    );
  }

  const tabTitles: Record<MobileTab, string> = {
    recall: "Recall",
    memory: "Memory",
    sources: "Sources",
    skills: "Skills",
    sync: "Sync",
  };

  const backLabel =
    readerStack.length > 1
      ? readerStack[readerStack.length - 2].split("/").pop()?.replace(/\.md$/i, "") || "Back"
      : tabTitles[tab];

  const syncBadgeDot = (snapshot?.dirty_count ?? 0) > 0 || (snapshot?.conflict_count ?? 0) > 0;
  const isBusyRefreshing = loadingSnap || syncing;

  const statusText = isBusyRefreshing
    ? "Updating…"
    : !isNative
    ? `${snapshot?.hostname || "Mac"} · ${lastRefreshedSec ? formatRelativeHkt(lastRefreshedSec, clockSec) : "Live"}`
    : syncConfig?.server_url
    ? `${syncConfig.linked_mac_name || "Mac"} · ${lastRefreshedSec ? formatRelativeHkt(lastRefreshedSec, clockSec) : "Linked"}`
    : `Offline · ${notes.length} notes`;

  const statusDotColor = isBusyRefreshing
    ? "var(--accent)"
    : !isNative
    ? "var(--ok)"
    : syncConfig?.server_url
    ? "var(--accent)"
    : "var(--ink-3)";

  const rootBackLabel = selectMode
    ? "Done"
    : tab === "recall" && query.trim().length > 0
    ? "Recall"
    : tabHistory.length > 0
    ? tabTitles[tabHistory[tabHistory.length - 1]]
    : "";

  const visibleDeletablePaths = (
    tab === "memory" ? memoryNotes : tab === "sources" ? filteredSources : []
  )
    .filter(canDeleteSummary)
    .map((n) => n.rel_path);

  const allVisibleSelected =
    visibleDeletablePaths.length > 0 &&
    visibleDeletablePaths.every((p) => selectedPaths.has(p));

  const isRootSwiping = rootSwipe.dragging || rootSwipe.exiting || rootSwipe.dragX > 0;
  const isReaderOpen = readerStack.length > 0;
  const tabAnimClass =
    tabTransitionDir === "right"
      ? "animate-ios-tab-right"
      : tabTransitionDir === "left"
      ? "animate-ios-tab-left"
      : "";

  return (
    <div
      ref={rootShellRef}
      className="mobile-shell h-[100dvh] w-screen flex flex-col overflow-hidden relative"
      style={{ backgroundColor: "var(--canvas)", color: "var(--ink)" }}
    >
      {/* Underlying Root Layer (supports iOS UINavigationController parallax when NoteReaderSheet swipes back) */}
      <div
        className="flex-1 flex flex-col min-h-0 overflow-hidden relative"
        style={{
          transform: isReaderOpen
            ? `translate3d(${(-20 * (1 - readerSwipeProgress)).toFixed(2)}%, 0, 0)`
            : isRootSwiping
            ? `translate3d(${Math.min(rootSwipe.dragX * 0.85, 360).toFixed(1)}px, 0, 0)`
            : undefined,
          transition:
            rootSwipe.dragging || (isReaderOpen && readerSwipeProgress > 0 && readerSwipeProgress < 1)
              ? "none"
              : "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
          willChange: isReaderOpen || isRootSwiping ? "transform" : undefined,
        }}
      >
        {/* Crisp Solid Top Header — sits cleanly below iOS status bar with zero blur artifact */}
        <header
          className="shrink-0 z-20 px-4 pb-2.5 flex items-center justify-between gap-3 transition-colors"
          style={{
            paddingTop: "calc(env(safe-area-inset-top, 0px) + 10px)",
            backgroundColor: "var(--canvas)",
            borderBottom: scrolled ? "1px solid var(--hairline)" : "1px solid transparent",
          }}
        >
          <div className="min-w-0">
            <h1 className="text-[26px] font-semibold tracking-[-0.026em] leading-[1.12]">
              {tabTitles[tab]}
            </h1>
            <div
              className="mt-0.5 flex items-center gap-1.5 text-[12px] tabular truncate"
              style={{ color: "var(--ink-3)" }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: statusDotColor }}
              />
              <span className="truncate">{statusText}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <MagneticGlassButton
              onClick={() => void handleRefresh(true)}
              disabled={isBusyRefreshing}
              ariaLabel="Refresh notes"
              className="ios-liquid-orb w-9 h-9 rounded-full inline-flex items-center justify-center disabled:opacity-60"
              style={{ color: "var(--ink-2)" }}
            >
              <RefreshCw
                className={`w-[16px] h-[16px] ${isBusyRefreshing ? "animate-spin" : ""}`}
                strokeWidth={2}
              />
            </MagneticGlassButton>

            <MagneticGlassButton
              onClick={() => {
                setEditingNote(null);
                setCaptureOpen(true);
              }}
              ariaLabel="New note"
              className="btn-primary w-9 h-9 rounded-full inline-flex items-center justify-center text-white"
            >
              <Plus className="w-[19px] h-[19px]" strokeWidth={2.2} />
            </MagneticGlassButton>
          </div>
        </header>

        {/* Main Scrollable Content Area with Pull-to-Refresh */}
        <main
          ref={scrollRef}
          onScroll={(e) => {
            setScrolled(e.currentTarget.scrollTop > 4);
            if (openSwipeRowId !== null) setOpenSwipeRowId(null);
          }}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className="flex-1 mobile-scroll px-4"
          style={{ paddingBottom: "calc(98px + env(safe-area-inset-bottom, 0px))" }}
        >
        {/* Pull-to-Refresh Indicator */}
        {(pullPx > 8 || isBusyRefreshing) && (
          <div
            className="flex items-center justify-center overflow-hidden transition-[height] duration-150"
            style={{ height: pullPx > 8 ? `${Math.min(44, pullPx)}px` : "32px" }}
          >
            <div
              className="inline-flex items-center gap-1.5 text-[12px] font-medium"
              style={{ color: "var(--ink-3)" }}
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isBusyRefreshing ? "animate-spin" : ""}`}
                style={{
                  transform: !isBusyRefreshing ? `rotate(${Math.min(270, pullPx * 4)}deg)` : undefined,
                }}
              />
              <span>
                {isBusyRefreshing
                  ? "Refreshing notes…"
                  : pullPx >= 52
                  ? "Release to refresh"
                  : "Pull to refresh"}
              </span>
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 1: RECALL (SEARCH + PINNED CONTEXT + RECENT NOTES)       */}
        {/* ============================================================ */}
        {tab === "recall" && (
          <div key="tab-recall" className={`space-y-5 pt-1 ${tabAnimClass}`}>
            {/* Clean Recessed Search Bar */}
            <div
              className="h-[42px] rounded-[12px] px-3.5 flex items-center gap-2.5"
              style={{ backgroundColor: "var(--sidebar)" }}
            >
              <Search className="w-[16px] h-[16px] shrink-0" style={{ color: "var(--ink-3)" }} />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search memory, rules, sources…"
                enterKeyHint="search"
                autoCorrect="off"
                autoCapitalize="none"
                className="flex-1 bg-transparent outline-none"
                style={{ color: "var(--ink)" }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="w-8 h-8 -mr-1.5 inline-flex items-center justify-center cursor-pointer"
                  style={{ color: "var(--ink-3)" }}
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {query.trim().length >= 2 ? (
              <section className="space-y-2">
                <div
                  className="px-1 flex items-center justify-between text-[12.5px] tabular"
                  style={{ color: "var(--ink-3)" }}
                >
                  <span>
                    {searching
                      ? "Searching…"
                      : searchRes
                      ? `${searchRes.hits.length} matches`
                      : "No results"}
                  </span>
                  {searchRes && <span>{searchRes.latency_ms} ms</span>}
                </div>

                {!searching && searchRes && searchRes.hits.length === 0 ? (
                  <div
                    className="rounded-[16px] border px-4 py-9 text-center text-[14px]"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline)",
                      color: "var(--ink-3)",
                    }}
                  >
                    No notes matching &ldquo;{query.trim()}&rdquo;
                  </div>
                ) : (
                  <div
                    className="rounded-[16px] border overflow-hidden divide-y"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline)",
                    }}
                  >
                    {(searchRes?.hits ?? []).map((hit) => (
                      <button
                        key={hit.rel_path}
                        type="button"
                        onClick={() => void openNoteAtPath(hit.rel_path)}
                        className="mobile-row w-full text-left px-4 py-3.5 block cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          <span className="text-[15px] font-medium leading-[1.35] line-clamp-2">
                            {hit.title}
                          </span>
                          {hit.semantic_sim && (
                            <span
                              className="shrink-0 mt-0.5 text-[11.5px] font-medium tabular"
                              style={{ color: "var(--accent)" }}
                            >
                              {Math.round(hit.semantic_sim * 100)}%
                            </span>
                          )}
                        </div>
                        {hit.snippet && (
                          <p
                            className="mt-1 text-[13px] leading-[1.42] line-clamp-2"
                            style={{ color: "var(--ink-2)" }}
                          >
                            {cleanSnippet(hit.snippet)}
                          </p>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ) : (
              <>
                {/* Compact Horizontal Pinned Strip (replaces bulky 2x2 monospace grid) */}
                {rootByPath.size > 0 && (
                  <section className="space-y-2">
                    <div className="px-1 text-[13px] font-medium" style={{ color: "var(--ink-3)" }}>
                      Pinned
                    </div>
                    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                      {CORE_PILLS.filter((p) => rootByPath.has(p.path)).map((pill) => (
                        <button
                          key={pill.path}
                          type="button"
                          onClick={() => void openNoteAtPath(pill.path)}
                          className="mobile-press shrink-0 h-10 px-3.5 rounded-full border inline-flex items-center gap-2 text-[13.5px] font-medium cursor-pointer"
                          style={{
                            backgroundColor: "var(--surface)",
                            borderColor: "var(--hairline)",
                            color: "var(--ink)",
                          }}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: pill.dot }}
                          />
                          <span>{pill.label}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {/* Recent Notes Feed */}
                <section className="space-y-2">
                  <div className="px-1 flex items-center justify-between text-[13px]">
                    <span className="font-medium" style={{ color: "var(--ink-3)" }}>
                      Recent
                    </span>
                    <span className="text-[12px] tabular" style={{ color: "var(--ink-3)" }}>
                      {notes.filter((n) => n.folder !== "skill").length} notes
                    </span>
                  </div>

                  {loadingSnap && !snapshot ? (
                    <div className="py-12 text-center text-[13.5px]" style={{ color: "var(--ink-3)" }}>
                      Loading notes…
                    </div>
                  ) : recentNotes.length === 0 ? (
                    <div
                      className="rounded-[16px] border px-5 py-8 text-center space-y-2"
                      style={{
                        backgroundColor: "var(--surface)",
                        borderColor: "var(--hairline)",
                      }}
                    >
                      <div className="text-[15px] font-medium">No notes yet</div>
                      <p className="text-[13px]" style={{ color: "var(--ink-2)" }}>
                        {isNative
                          ? "Link your Mac in the Sync tab, or tap + to write your first note."
                          : "Tap + above to save a note or research source."}
                      </p>
                    </div>
                  ) : (
                    <div
                      className="rounded-[16px] border overflow-hidden divide-y"
                      style={{
                        backgroundColor: "var(--surface)",
                        borderColor: "var(--hairline)",
                      }}
                    >
                      {recentNotes.map((item) => {
                        const preview = cleanSnippet(item.snippet);
                        return (
                          <SwipeableNoteRow
                            key={item.rel_path}
                            rowId={`recent:${item.rel_path}`}
                            isOpen={openSwipeRowId === `recent:${item.rel_path}`}
                            onOpenChange={setOpenSwipeRowId}
                            canEdit={canEditSummary(item)}
                            canDelete={canDeleteSummary(item)}
                            onTap={() => void openNoteAtPath(item.rel_path)}
                            onQuickEdit={() => void handleQuickEditPath(item.rel_path)}
                            onQuickDelete={() => handleDeleteNote(item.rel_path)}
                          >
                            <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="text-[15px] font-medium leading-[1.35] line-clamp-2">
                                  {item.title}
                                </div>
                                {preview && (
                                  <div
                                    className="text-[13px] leading-[1.4] line-clamp-1"
                                    style={{ color: "var(--ink-2)" }}
                                  >
                                    {preview}
                                  </div>
                                )}
                                <div
                                  className="flex items-center justify-between gap-2 text-[12px] tabular pt-0.5"
                                  style={{ color: "var(--ink-3)" }}
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="inline-flex items-center gap-1.5 shrink-0">
                                      <span
                                        className="w-1.5 h-1.5 rounded-full shrink-0"
                                        style={{
                                          backgroundColor: noteTypeDotColor(item.note_type, item.folder),
                                        }}
                                      />
                                      <span className="capitalize">{item.note_type}</span>
                                    </span>
                                    {item.dirty && (
                                      <span
                                        className="text-[11px] font-medium truncate"
                                        style={{ color: "var(--warn)" }}
                                      >
                                        Pending sync
                                      </span>
                                    )}
                                  </div>
                                  <span className="shrink-0">
                                    {formatRelativeHkt(item.mtime_unix, clockSec)}
                                  </span>
                                </div>
                              </div>
                              <ChevronRight
                                className="w-4 h-4 shrink-0 opacity-45"
                                style={{ color: "var(--ink-3)" }}
                              />
                            </div>
                          </SwipeableNoteRow>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 2: MEMORY                                                */}
        {/* ============================================================ */}
        {tab === "memory" && (
          <div key="tab-memory" className={`space-y-3 pt-1 ${tabAnimClass}`}>
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "decision", label: "Decisions" },
                  { id: "fact", label: "Facts" },
                  { id: "lesson", label: "Lessons" },
                  { id: "journal", label: "Journals" },
                  { id: "root", label: "Pinned" },
                ] as const
              ).map((chip) => {
                const active = memFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setMemFilter(chip.id)}
                    className="mobile-press shrink-0 h-9 px-3.5 rounded-full text-[13px] font-medium cursor-pointer border"
                    style={{
                      backgroundColor: active ? "var(--ink)" : "var(--surface)",
                      borderColor: active ? "var(--ink)" : "var(--hairline)",
                      color: active ? "var(--canvas)" : "var(--ink-2)",
                    }}
                  >
                    {chip.label}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => setActiveOnly((v) => !v)}
                className="mobile-press shrink-0 h-9 px-3 rounded-full text-[12.5px] font-medium cursor-pointer border"
                style={{
                  backgroundColor: activeOnly ? "var(--ok-soft)" : "var(--surface)",
                  borderColor: "var(--hairline)",
                  color: activeOnly ? "var(--ok)" : "var(--ink-2)",
                }}
              >
                Active only
              </button>
            </div>

            {/* Inline Filter, Sort & Select Controls */}
            <div className="flex items-center gap-2">
              <div
                className="flex-1 h-10 rounded-[11px] px-3 flex items-center gap-2"
                style={{ backgroundColor: "var(--sidebar)" }}
              >
                <Search className="w-[15px] h-[15px] shrink-0" style={{ color: "var(--ink-3)" }} />
                <input
                  type="search"
                  value={memSearch}
                  onChange={(e) => setMemSearch(e.target.value)}
                  placeholder="Filter memory…"
                  autoCorrect="off"
                  autoCapitalize="none"
                  className="flex-1 min-w-0 bg-transparent outline-none"
                  style={{ color: "var(--ink)" }}
                />
                {memSearch && (
                  <button
                    type="button"
                    onClick={() => setMemSearch("")}
                    aria-label="Clear filter"
                    className="w-7 h-7 -mr-1 inline-flex items-center justify-center cursor-pointer"
                    style={{ color: "var(--ink-3)" }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setMemSort((s) => (s === "recent" ? "title" : "recent"))}
                aria-label="Toggle sort order"
                className="mobile-press shrink-0 h-10 px-3 rounded-[11px] border inline-flex items-center gap-1.5 text-[12.5px] font-medium cursor-pointer"
                style={{
                  backgroundColor: "var(--surface)",
                  borderColor: "var(--hairline)",
                  color: "var(--ink-2)",
                }}
              >
                <ArrowUpDown className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{memSort === "recent" ? "Recent" : "A–Z"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpenSwipeRowId(null);
                  if (selectMode) {
                    exitSelectMode();
                  } else {
                    setSelectMode(true);
                  }
                }}
                className="mobile-press shrink-0 h-10 px-3 rounded-[11px] border inline-flex items-center gap-1.5 text-[12.5px] font-medium cursor-pointer"
                style={{
                  backgroundColor: selectMode ? "var(--accent-soft)" : "var(--surface)",
                  borderColor: selectMode ? "var(--accent)" : "var(--hairline)",
                  color: selectMode ? "var(--accent)" : "var(--ink-2)",
                }}
              >
                <CheckSquare className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{selectMode ? "Done" : "Select"}</span>
              </button>
            </div>

            <div
              className="rounded-[16px] border overflow-hidden divide-y"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline)",
              }}
            >
              {memoryNotes.length === 0 ? (
                <div className="px-4 py-9 text-center text-[13.5px]" style={{ color: "var(--ink-3)" }}>
                  No notes matching this filter.
                </div>
              ) : (
                memoryNotes.map((n) => {
                  const preview = cleanSnippet(n.snippet);
                  const coreMatch = CORE_PILLS.find((c) => c.path === n.rel_path);
                  const deletable = canDeleteSummary(n);
                  return (
                    <SwipeableNoteRow
                      key={n.rel_path}
                      rowId={`memory:${n.rel_path}`}
                      isOpen={openSwipeRowId === `memory:${n.rel_path}`}
                      onOpenChange={setOpenSwipeRowId}
                      canEdit={canEditSummary(n)}
                      canDelete={deletable}
                      selectMode={selectMode}
                      selectable={deletable}
                      selected={selectedPaths.has(n.rel_path)}
                      onToggleSelect={() => toggleSelectPath(n.rel_path)}
                      onTap={() => void openNoteAtPath(n.rel_path)}
                      onQuickEdit={() => void handleQuickEditPath(n.rel_path)}
                      onQuickDelete={() => handleDeleteNote(n.rel_path)}
                    >
                      <div
                        className={`px-4 py-3.5 flex items-center justify-between gap-3 ${
                          n.status === "superseded" ? "opacity-55" : ""
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-[15px] font-medium leading-[1.35] line-clamp-2">
                            {coreMatch ? coreMatch.label : n.title}
                          </div>
                          {preview && (
                            <div
                              className="text-[13px] leading-[1.4] line-clamp-1"
                              style={{ color: "var(--ink-2)" }}
                            >
                              {preview}
                            </div>
                          )}
                          <div
                            className="flex items-center justify-between gap-2 text-[12px] tabular pt-0.5"
                            style={{ color: "var(--ink-3)" }}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="inline-flex items-center gap-1.5 shrink-0">
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{ backgroundColor: noteTypeDotColor(n.note_type, n.folder) }}
                                />
                                <span className="capitalize">
                                  {n.note_type === "root" ? "Pinned" : n.note_type}
                                </span>
                              </span>
                              {n.status === "superseded" && (
                                <span className="text-[11px] font-medium" style={{ color: "var(--warn)" }}>
                                  Superseded
                                </span>
                              )}
                              {n.folder === "journal" && n.tags[0] && (
                                <span className="font-mono text-[11px] truncate">#{n.tags[0]}</span>
                              )}
                            </div>
                            <span className="shrink-0">{formatRelativeHkt(n.mtime_unix, clockSec)}</span>
                          </div>
                        </div>
                        {!selectMode && (
                          <ChevronRight
                            className="w-4 h-4 shrink-0 opacity-45"
                            style={{ color: "var(--ink-3)" }}
                          />
                        )}
                      </div>
                    </SwipeableNoteRow>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 3: SOURCES                                               */}
        {/* ============================================================ */}
        {tab === "sources" && (
          <div key="tab-sources" className={`space-y-3 pt-1 ${tabAnimClass}`}>
            {sourceTags.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setSrcTag("all")}
                  className="mobile-press shrink-0 h-8 px-3 rounded-full text-[12.5px] font-medium cursor-pointer border"
                  style={{
                    backgroundColor: srcTag === "all" ? "var(--accent-sources-solid)" : "var(--surface)",
                    borderColor: srcTag === "all" ? "var(--accent-sources-solid)" : "var(--hairline)",
                    color: srcTag === "all" ? "#ffffff" : "var(--ink-2)",
                  }}
                >
                  All
                </button>
                {sourceTags.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setSrcTag(t)}
                    className="mobile-press shrink-0 h-8 px-3 rounded-full text-[12.5px] font-mono cursor-pointer border"
                    style={{
                      backgroundColor: srcTag === t ? "var(--accent-sources-solid)" : "var(--surface)",
                      borderColor: srcTag === t ? "var(--accent-sources-solid)" : "var(--hairline)",
                      color: srcTag === t ? "#ffffff" : "var(--ink-2)",
                    }}
                  >
                    #{t}
                  </button>
                ))}
              </div>
            )}

            {/* Inline Filter, Sort & Select Controls */}
            <div className="flex items-center gap-2">
              <div
                className="flex-1 h-10 rounded-[11px] px-3 flex items-center gap-2"
                style={{ backgroundColor: "var(--sidebar)" }}
              >
                <Search className="w-[15px] h-[15px] shrink-0" style={{ color: "var(--ink-3)" }} />
                <input
                  type="search"
                  value={srcSearch}
                  onChange={(e) => setSrcSearch(e.target.value)}
                  placeholder="Filter sources…"
                  autoCorrect="off"
                  autoCapitalize="none"
                  className="flex-1 min-w-0 bg-transparent outline-none"
                  style={{ color: "var(--ink)" }}
                />
                {srcSearch && (
                  <button
                    type="button"
                    onClick={() => setSrcSearch("")}
                    aria-label="Clear filter"
                    className="w-7 h-7 -mr-1 inline-flex items-center justify-center cursor-pointer"
                    style={{ color: "var(--ink-3)" }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setSrcSort((s) => (s === "recent" ? "title" : "recent"))}
                aria-label="Toggle sort order"
                className="mobile-press shrink-0 h-10 px-3 rounded-[11px] border inline-flex items-center gap-1.5 text-[12.5px] font-medium cursor-pointer"
                style={{
                  backgroundColor: "var(--surface)",
                  borderColor: "var(--hairline)",
                  color: "var(--ink-2)",
                }}
              >
                <ArrowUpDown className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{srcSort === "recent" ? "Recent" : "A–Z"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpenSwipeRowId(null);
                  if (selectMode) {
                    exitSelectMode();
                  } else {
                    setSelectMode(true);
                  }
                }}
                className="mobile-press shrink-0 h-10 px-3 rounded-[11px] border inline-flex items-center gap-1.5 text-[12.5px] font-medium cursor-pointer"
                style={{
                  backgroundColor: selectMode ? "var(--accent-soft)" : "var(--surface)",
                  borderColor: selectMode ? "var(--accent)" : "var(--hairline)",
                  color: selectMode ? "var(--accent)" : "var(--ink-2)",
                }}
              >
                <CheckSquare className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{selectMode ? "Done" : "Select"}</span>
              </button>
            </div>

            <div
              className="rounded-[16px] border overflow-hidden divide-y"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline)",
              }}
            >
              {filteredSources.length === 0 ? (
                <div className="px-4 py-9 text-center text-[13.5px]" style={{ color: "var(--ink-3)" }}>
                  {srcSearch.trim() || srcTag !== "all"
                    ? "No sources matching this filter."
                    : "No organized sources yet. Tap + above to file a paper, article, or book note."}
                </div>
              ) : (
                filteredSources.map((s) => {
                  const preview = cleanSnippet(s.snippet);
                  const deletable = canDeleteSummary(s);
                  return (
                    <SwipeableNoteRow
                      key={s.rel_path}
                      rowId={`sources:${s.rel_path}`}
                      isOpen={openSwipeRowId === `sources:${s.rel_path}`}
                      onOpenChange={setOpenSwipeRowId}
                      canEdit={canEditSummary(s)}
                      canDelete={deletable}
                      selectMode={selectMode}
                      selectable={deletable}
                      selected={selectedPaths.has(s.rel_path)}
                      onToggleSelect={() => toggleSelectPath(s.rel_path)}
                      onTap={() => void openNoteAtPath(s.rel_path)}
                      onQuickEdit={() => void handleQuickEditPath(s.rel_path)}
                      onQuickDelete={() => handleDeleteNote(s.rel_path)}
                    >
                      <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-[15px] font-medium leading-[1.35] line-clamp-2">
                            {s.title}
                          </div>
                          {preview && (
                            <div
                              className="text-[13px] leading-[1.4] line-clamp-2"
                              style={{ color: "var(--ink-2)" }}
                            >
                              {preview}
                            </div>
                          )}
                          <div
                            className="flex items-center justify-between gap-2 text-[11.5px] pt-0.5"
                            style={{ color: "var(--ink-3)" }}
                          >
                            <div className="flex items-center gap-1.5 min-w-0 truncate">
                              {s.tags.slice(0, 2).map((t) => (
                                <span key={t} className="font-mono truncate">
                                  #{t}
                                </span>
                              ))}
                              {s.tags.length === 0 && (
                                <span className="inline-flex items-center gap-1.5">
                                  <span
                                    className="w-1.5 h-1.5 rounded-full"
                                    style={{ backgroundColor: "var(--accent-sources)" }}
                                  />
                                  <span>Source</span>
                                </span>
                              )}
                            </div>
                            <span className="tabular shrink-0">
                              {formatRelativeHkt(s.mtime_unix, clockSec)}
                            </span>
                          </div>
                        </div>
                        {!selectMode && (
                          <ChevronRight
                            className="w-4 h-4 shrink-0 opacity-45"
                            style={{ color: "var(--ink-3)" }}
                          />
                        )}
                      </div>
                    </SwipeableNoteRow>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 4: SKILLS                                                */}
        {/* ============================================================ */}
        {tab === "skills" && (
          <div key="tab-skills" className={`space-y-3.5 pt-1 ${tabAnimClass}`}>
            <div className="px-1 flex items-center justify-between text-[13px]">
              <span className="font-medium" style={{ color: "var(--ink-3)" }}>
                Portable agent playbooks
              </span>
              <span className="text-[12px] tabular" style={{ color: "var(--ink-3)" }}>
                {skillNotes.length} {skillNotes.length === 1 ? "skill" : "skills"}
              </span>
            </div>

            <div
              className="rounded-[16px] border overflow-hidden divide-y"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline)",
              }}
            >
              {skillNotes.length === 0 ? (
                <div className="px-4 py-9 text-center space-y-1.5 text-[13.5px]" style={{ color: "var(--ink-3)" }}>
                  <div>No skills synced yet.</div>
                  <div className="text-[12px]">
                    Pull to refresh or tap Sync now to download your shared skills.
                  </div>
                </div>
              ) : (
                skillNotes.map((sk) => (
                  <button
                    key={sk.rel_path}
                    type="button"
                    onClick={() => void openNoteAtPath(sk.rel_path)}
                    className="mobile-row w-full text-left px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            backgroundColor: sk.status === "active" ? "var(--ok)" : "var(--err)",
                          }}
                        />
                        <span className="text-[14.5px] font-mono font-medium truncate">
                          {sk.title}
                        </span>
                      </div>
                      {sk.snippet && (
                        <div className="text-[13px] leading-[1.4] line-clamp-2" style={{ color: "var(--ink-2)" }}>
                          {sk.snippet}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5 text-[11.5px] tabular pt-0.5" style={{ color: "var(--ink-3)" }}>
                        <span>{sk.status === "active" ? "Valid YAML" : "Check YAML"}</span>
                        {sk.mtime_unix > 0 && (
                          <>
                            <span>·</span>
                            <span>{formatRelativeHkt(sk.mtime_unix, clockSec)}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 shrink-0 opacity-45" style={{ color: "var(--ink-3)" }} />
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* ============================================================ */}
        {/* TAB 4: SYNC                                                  */}
        {/* ============================================================ */}
        {tab === "sync" && (
          <div key="tab-sync" className={`space-y-4 pt-1 ${tabAnimClass}`}>
            {isNative ? (
              <>
                <section
                  className="rounded-[16px] border p-4 space-y-3"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: "var(--hairline)",
                  }}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[15.5px] font-semibold">
                        {syncConfig?.linked_mac_name || "Offline iPhone Memory"}
                      </div>
                      <div className="text-[12.5px] tabular" style={{ color: "var(--ink-2)" }}>
                        {notes.length} notes on device · {snapshot?.dirty_count ?? 0} pending edits
                      </div>
                    </div>
                    <span
                      className="px-2.5 py-1 rounded-full text-[11.5px] font-semibold"
                      style={{
                        backgroundColor: syncAuthExpired
                          ? "var(--err-soft)"
                          : syncConfig?.server_url
                          ? "var(--ok-soft)"
                          : "var(--surface-subtle)",
                        color: syncAuthExpired
                          ? "var(--err)"
                          : syncConfig?.server_url
                          ? "var(--ok)"
                          : "var(--ink-3)",
                      }}
                    >
                      {syncAuthExpired ? "Relink needed" : syncConfig?.server_url ? "Linked" : "Local only"}
                    </span>
                  </div>

                  {lastSyncMsg && (
                    <div
                      className="px-3 py-2 rounded-[10px] text-[12.5px]"
                      style={{ backgroundColor: "var(--canvas)", color: "var(--ink-2)" }}
                    >
                      {lastSyncMsg}
                    </div>
                  )}

                  {syncConfig?.server_url && (
                    <button
                      type="button"
                      onClick={() => void handleSyncNow()}
                      disabled={syncing}
                      className="mobile-press w-full h-11 rounded-[11px] text-[14.5px] font-semibold btn-primary inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-4 h-4 ${syncing ? "animate-spin" : ""}`} />
                      <span>{syncing ? "Syncing with Mac…" : "Sync now"}</span>
                    </button>
                  )}
                </section>

                <form
                  onSubmit={handleLinkMac}
                  className="rounded-[16px] border p-4 space-y-3"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: "var(--hairline)",
                  }}
                >
                  <div className="text-[14.5px] font-semibold">
                    {syncConfig?.server_url ? "Reconnect Mac" : "Link your Mac"}
                  </div>
                  <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--ink-2)" }}>
                    Enter your MemoryDeck HTTPS address and passcode to keep notes synced offline.
                  </p>
                  <input
                    type="url"
                    value={serverUrlInput}
                    onChange={(e) => setServerUrlInput(e.target.value)}
                    placeholder="https://mcp.yourdomain.com"
                    autoCapitalize="none"
                    autoCorrect="off"
                    className="w-full h-11 px-3 rounded-[11px] border font-mono"
                    style={{
                      backgroundColor: "var(--canvas)",
                      borderColor: "var(--hairline-strong)",
                      color: "var(--ink)",
                    }}
                  />
                  <input
                    type="password"
                    value={pairPasscodeInput}
                    onChange={(e) => setPairPasscodeInput(e.target.value)}
                    placeholder="MemoryDeck passcode"
                    className="w-full h-11 px-3 rounded-[11px] border font-mono"
                    style={{
                      backgroundColor: "var(--canvas)",
                      borderColor: "var(--hairline-strong)",
                      color: "var(--ink)",
                    }}
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={syncing || !serverUrlInput.trim() || !pairPasscodeInput.trim()}
                      className="mobile-press flex-1 h-11 rounded-[11px] text-[14.5px] font-semibold btn-primary cursor-pointer disabled:opacity-45"
                    >
                      {syncing ? "Linking…" : "Link & Sync"}
                    </button>
                    {syncConfig?.server_url && (
                      <button
                        type="button"
                        onClick={() => void handleLogout()}
                        className="mobile-press h-11 px-3.5 rounded-[11px] text-[13.5px] font-medium cursor-pointer"
                        style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
                      >
                        Unlink
                      </button>
                    )}
                  </div>
                </form>

                {conflictNotes.length > 0 && (
                  <section
                    className="rounded-[16px] border overflow-hidden divide-y"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline)",
                    }}
                  >
                    <div className="px-4 py-2.5 text-[12.5px] font-medium" style={{ color: "var(--warn)" }}>
                      Sync conflicts ({conflictNotes.length})
                    </div>
                    {conflictNotes.map((cn) => (
                      <button
                        key={cn.rel_path}
                        type="button"
                        onClick={() => void openNoteAtPath(cn.rel_path)}
                        className="mobile-row w-full text-left px-4 py-3 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="font-mono text-[12.5px] truncate">{cn.rel_path}</span>
                        <ChevronRight className="w-4 h-4 shrink-0 opacity-45" style={{ color: "var(--ink-3)" }} />
                      </button>
                    ))}
                  </section>
                )}
              </>
            ) : (
              <>
                {/* Live Mac Connection Card */}
                <section
                  className="rounded-[16px] border p-4 space-y-3.5"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: "var(--hairline)",
                  }}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[15.5px] font-semibold">
                        {snapshot?.hostname || "Primary Mac"}
                      </div>
                      <div className="text-[12.5px] tabular" style={{ color: "var(--ink-2)" }}>
                        {snapshot?.engine.model_ready
                          ? `Smart Search (${snapshot.engine.active_model ?? "vectors"})`
                          : "Keyword Search"}
                      </div>
                    </div>
                    <span
                      className="px-2.5 py-1 rounded-full text-[11.5px] font-semibold"
                      style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
                    >
                      Connected
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 tabular">
                    <div
                      className="rounded-[12px] p-3"
                      style={{ backgroundColor: "var(--canvas)" }}
                    >
                      <div className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                        Notes
                      </div>
                      <div className="text-[19px] font-semibold leading-tight mt-0.5">
                        {snapshot?.engine.indexed_notes ?? notes.length}
                      </div>
                    </div>
                    <div
                      className="rounded-[12px] p-3"
                      style={{ backgroundColor: "var(--canvas)" }}
                    >
                      <div className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                        Semantic vectors
                      </div>
                      <div className="text-[19px] font-semibold leading-tight mt-0.5">
                        {snapshot?.engine.indexed_vectors ?? 0}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleRefresh(true)}
                    disabled={isBusyRefreshing}
                    className="mobile-press w-full h-11 rounded-[11px] text-[14.5px] font-semibold btn-primary inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
                  >
                    <RefreshCw className={`w-4 h-4 ${isBusyRefreshing ? "animate-spin" : ""}`} />
                    <span>{isBusyRefreshing ? "Refreshing from Mac…" : "Refresh notes from Mac"}</span>
                  </button>
                </section>

                {/* Linked Macs & Cloud Apps */}
                {((snapshot?.devices.length ?? 0) > 0 || (snapshot?.oauth_clients.length ?? 0) > 0) && (
                  <section
                    className="rounded-[16px] border overflow-hidden divide-y"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline)",
                    }}
                  >
                    <div className="px-4 py-2.5 text-[12.5px] font-medium" style={{ color: "var(--ink-3)" }}>
                      Connected devices &amp; apps
                    </div>
                    {(snapshot?.devices ?? []).map((d) => (
                      <div key={d.device_name} className="px-4 py-3 flex items-center justify-between">
                        <div>
                          <div className="text-[14.5px] font-medium">{d.device_name}</div>
                          <div className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                            {d.role === "primary_historian" ? "Primary Mac" : "Companion Mac"} · {d.notes_count} notes
                          </div>
                        </div>
                        <span className="text-[12px] font-medium" style={{ color: "var(--ok)" }}>
                          Synced
                        </span>
                      </div>
                    ))}
                    {(snapshot?.oauth_clients ?? []).map((c) => (
                      <div key={c.client_name} className="px-4 py-3 flex items-center justify-between">
                        <div>
                          <div className="text-[14.5px] font-medium">{c.client_name}</div>
                          <div className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                            Connected app · {c.active_tokens} active session{c.active_tokens === 1 ? "" : "s"}
                          </div>
                        </div>
                        <span className="text-[12px] font-medium" style={{ color: "var(--accent)" }}>
                          Active
                        </span>
                      </div>
                    ))}
                  </section>
                )}

                {!isStandalonePwa && (
                  <div
                    className="rounded-[16px] border p-4 text-[13px] leading-relaxed"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline)",
                      color: "var(--ink-2)",
                    }}
                  >
                    <strong style={{ color: "var(--ink)" }}>Add to Home Screen:</strong> In Safari tap{" "}
                    <strong style={{ color: "var(--ink)" }}>Share</strong>, then{" "}
                    <strong style={{ color: "var(--ink)" }}>Add to Home Screen</strong>.
                  </div>
                )}
              </>
            )}

            {/* Appearance Selector */}
            <section
              className="rounded-[16px] border p-4 space-y-2.5"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline)",
              }}
            >
              <div className="text-[13.5px] font-medium">Appearance</div>
              <LiquidGlassTrack
                orientation="horizontal"
                variant="pill"
                ariaLabel="Appearance mode"
                value={themePref}
                liveSelect
                onChange={setThemePref}
                className="h-10 p-1 rounded-full grid grid-cols-3 gap-0.5"
                style={{ backgroundColor: "var(--sidebar)" }}
                itemClassName="rounded-full text-[13px] font-medium capitalize transition-colors"
                itemStyle={({ highlighted }) => ({
                  color: highlighted ? "var(--accent)" : "var(--ink-2)",
                })}
                options={[
                  { id: "system", content: () => "System" },
                  { id: "light", content: () => "Light" },
                  { id: "dark", content: () => "Dark" },
                ]}
              />
            </section>

            {/* Lock Session (/app mode) */}
            {!isNative && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="mobile-press w-full h-11 rounded-[14px] border text-[14.5px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
                style={{
                  backgroundColor: "var(--surface)",
                  borderColor: "var(--hairline)",
                  color: "var(--err)",
                }}
              >
                <Lock className="w-4 h-4" />
                <span>Lock session</span>
              </button>
            )}
          </div>
        )}
      </main>

      {/* Dimming scrim over root layer when NoteReaderSheet slides over it */}
      {isReaderOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-20 pointer-events-none"
          style={{
            backgroundColor: `rgba(0, 0, 0, ${(0.18 * (1 - readerSwipeProgress)).toFixed(3)})`,
            transition: readerSwipeProgress > 0 && readerSwipeProgress < 1 ? "none" : "background-color 220ms ease",
          }}
        />
      )}

      {/* Floating Liquid Glass Batch Action Bar (Select Mode) OR iOS 26 Capsule Tab Dock */}
      {!captureOpen && selectMode && (
        <div
          className="ios-dock-scrim fixed inset-x-0 bottom-0 z-30 pointer-events-none px-4 pt-5"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 10px)" }}
        >
          <div className="ios-liquid-dock pointer-events-auto mx-auto max-w-[404px] rounded-[28px] px-3 py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                disabled={batchDeleting || visibleDeletablePaths.length === 0}
                onClick={() => {
                  setBatchConfirmDelete(false);
                  if (allVisibleSelected) {
                    setSelectedPaths(new Set());
                  } else {
                    setSelectedPaths(new Set(visibleDeletablePaths));
                  }
                }}
                className="mobile-press h-9 px-3 rounded-full text-[12.5px] font-medium cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: "var(--surface-subtle)", color: "var(--accent)" }}
              >
                {allVisibleSelected ? "Clear" : "All"}
              </button>
              <span className="text-[13px] font-medium tabular truncate" style={{ color: "var(--ink-2)" }}>
                {selectedPaths.size > 0 ? `${selectedPaths.size} selected` : "Select notes"}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={batchDeleting}
                onClick={exitSelectMode}
                className="mobile-press h-9 px-3 rounded-full text-[12.5px] font-medium cursor-pointer"
                style={{ color: "var(--ink-2)" }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={batchDeleting || selectedPaths.size === 0}
                onClick={() => void handleBatchDelete()}
                className="mobile-press h-9 px-3.5 rounded-full text-[12.5px] font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-35"
                style={{ backgroundColor: "var(--err-solid)" }}
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={2.2} />
                <span>
                  {batchDeleting
                    ? "Deleting…"
                    : batchConfirmDelete
                    ? `Confirm (${selectedPaths.size})`
                    : `Delete${selectedPaths.size > 0 ? ` (${selectedPaths.size})` : ""}`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {!captureOpen && !selectMode && (
        <div
          className="ios-dock-scrim fixed inset-x-0 bottom-0 z-30 pointer-events-none px-4 pt-5"
          style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 10px)" }}
        >
          <LiquidGlassTrack
            orientation="horizontal"
            variant="ios-dock"
            ariaLabel="Primary navigation"
            value={tab}
            liveSelect
            onDragStart={(startTab) => {
              dockDragStartTabRef.current = startTab;
            }}
            onChange={(nextTab) => {
              const isDraggingDock = dockDragStartTabRef.current !== null;
              navigateToTab(nextTab, { pushHistory: !isDraggingDock });
            }}
            onDragEnd={(endTab, didDrag) => {
              const startTab = dockDragStartTabRef.current;
              dockDragStartTabRef.current = null;
              if (didDrag && startTab && startTab !== endTab) {
                setTabHistory((prev) => {
                  const next = prev[prev.length - 1] === startTab ? prev : [...prev, startTab];
                  return next.slice(-20);
                });
              }
            }}
            className="ios-liquid-dock pointer-events-auto mx-auto max-w-[404px] rounded-[28px] p-1.5 grid grid-cols-5 gap-0.5"
            itemClassName="min-h-[48px] rounded-[22px] flex flex-col items-center justify-center gap-0.5 transition-colors"
            itemStyle={({ highlighted }) => ({
              color: highlighted ? "var(--accent)" : "var(--ink-3)",
            })}
            options={(
              [
                { id: "recall", label: "Recall", icon: Search },
                { id: "memory", label: "Memory", icon: Layers },
                { id: "sources", label: "Sources", icon: BookOpen },
                { id: "skills", label: "Skills", icon: Sparkles },
                { id: "sync", label: "Sync", icon: ArrowLeftRight },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return {
                id: item.id,
                content: ({ highlighted }) => (
                  <>
                    <span className="relative inline-flex items-center justify-center">
                      <Icon className="w-[19px] h-[19px]" strokeWidth={highlighted ? 2.15 : 1.75} />
                      {item.id === "sync" && syncBadgeDot && (
                        <span
                          className="w-2 h-2 rounded-full absolute -top-0.5 -right-2"
                          style={{ backgroundColor: "var(--warn)" }}
                        />
                      )}
                    </span>
                    <span className="text-[10.5px] font-medium tracking-[-0.01em]">{item.label}</span>
                  </>
                ),
              };
            })}
          />
        </div>
      )}
      </div>

      {/* Floating Liquid Glass Edge-Back Indicator while swiping left-to-right on root */}
      {isRootSwiping && rootBackLabel && (
        <div
          aria-hidden="true"
          className="fixed left-0 top-1/2 z-40 pointer-events-none"
          style={{
            transform: `translate3d(${Math.min(18, rootSwipe.dragX * 0.25 - 32).toFixed(1)}px, -50%, 0) scale(${(
              0.86 +
              Math.min(1, rootSwipe.progress * 1.4) * 0.18
            ).toFixed(3)})`,
            opacity: Math.min(1, rootSwipe.progress * 2.4),
            transition: rootSwipe.dragging ? "none" : "transform 220ms ease, opacity 180ms ease",
          }}
        >
          <div
            className="glass-pill glass-bevel px-3.5 py-2 rounded-full inline-flex items-center gap-1 text-[13px] font-semibold"
            style={{
              color: rootSwipe.progress >= 0.28 ? "var(--accent)" : "var(--ink-2)",
            }}
          >
            <ChevronLeft className="w-4 h-4 -ml-0.5" strokeWidth={2.4} />
            <span>{rootBackLabel}</span>
          </div>
        </div>
      )}

      {/* Slide-Over Note Reader Sheet */}
      {readerStack.length > 0 && (
        <NoteReaderSheet
          note={readerNote}
          loading={loadingReader}
          backLabel={backLabel}
          hasPreviousNote={readerStack.length > 1}
          onBack={handleBackFromReader}
          onSwipeProgress={setReaderSwipeProgress}
          onRefresh={() => {
            if (readerStack.length > 0) {
              void openNoteAtPath(readerStack[readerStack.length - 1], false);
            }
          }}
          onOpenWikilink={handleWikilink}
          onEdit={(n) => {
            setEditingNote(n);
            setCaptureOpen(true);
          }}
          onQuickSave={handleSaveNote}
          onDelete={handleDeleteNote}
          onCopyCitation={handleCopyCitation}
        />
      )}

      {/* Capture / Edit Bottom Sheet */}
      {captureOpen && (
        <CaptureSheet
          defaultKind={tab === "sources" ? "source" : "fact"}
          editingNote={editingNote}
          availableNotes={notes}
          onClose={() => {
            setCaptureOpen(false);
            setEditingNote(null);
          }}
          onSave={handleSaveNote}
        />
      )}

      {/* Quiet Liquid Glass Toast Capsule */}
      {toast && (
        <div
          className="animate-toast-in fixed inset-x-0 z-50 flex justify-center pointer-events-none px-4"
          style={{ bottom: "calc(88px + env(safe-area-inset-bottom, 0px))" }}
        >
          <div
            className="glass-pill px-4 py-2 rounded-full text-[12.5px] font-medium text-center max-w-[300px] truncate"
            style={{ color: "var(--ink)" }}
          >
            {toast}
          </div>
        </div>
      )}
    </div>
  );
}
