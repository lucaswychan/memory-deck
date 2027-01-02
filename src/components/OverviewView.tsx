import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, McpSearchResponse, ToastAction } from "../types";
import { AgentIcon, StatusDot } from "./AgentIcon";
import { MarkdownView, resolveWikilinkPath, splitFrontmatter } from "./MarkdownView";
import { NoteFindBar, SnippetText } from "./NoteFindBar";
import { extractNoteTitle } from "../utils/slugify";
import { matchesBinding, useKeybindings } from "../utils/keybindings";
import { getActiveSelectionForFind } from "../utils/noteFind";

interface OverviewViewProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onOpenVaultPath: (relPath: string, findQuery?: string) => void;
  onNewMemoryNote: () => void;
  onTogglePin: (relPath: string) => void;
  onFilterMemoryTag: (tag: string) => void;
  onAutoDiscoverSyncAll: () => void;
  onConnectAgent: (agentId: string) => void;
  onReindex: () => void;
  onOpenConsolidate: () => void;
  onNotify: (msg: string, action?: ToastAction) => void;
  syncing: boolean;
}

export function OverviewView({
  snapshot,
  onRefresh,
  onOpenVaultPath,
  onNewMemoryNote,
  onTogglePin,
  onFilterMemoryTag,
  onAutoDiscoverSyncAll,
  onConnectAgent,
  onReindex,
  onOpenConsolidate,
  onNotify,
  syncing,
}: OverviewViewProps) {
  const kb = useKeybindings();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<McpSearchResponse | null>(null);
  const [readingPath, setReadingPath] = useState<string | null>(null);
  const [readingContent, setReadingContent] = useState<string>("");
  const [loadingNote, setLoadingNote] = useState(false);
  const [confirmDeleteDrawer, setConfirmDeleteDrawer] = useState(false);
  const [deletingDrawer, setDeletingDrawer] = useState(false);
  const [showFootprint, setShowFootprint] = useState(false);
  const [showHygiene, setShowHygiene] = useState(false);
  const [pullingModel, setPullingModel] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [showAllHits, setShowAllHits] = useState(false);
  const [drawerFindOpen, setDrawerFindOpen] = useState(false);
  const [drawerFindQuery, setDrawerFindQuery] = useState("");
  const [drawerFindCase, setDrawerFindCase] = useState(false);
  const [drawerFindIdx, setDrawerFindIdx] = useState(0);
  const [drawerMatchCount, setDrawerMatchCount] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const drawerFindRef = useRef<HTMLInputElement>(null);
  const noteReqRef = useRef(0);

  const knownPaths = useMemo(
    () => snapshot.knowledge_graph.nodes.map((n) => n.rel_path),
    [snapshot.knowledge_graph.nodes]
  );

  // Instant inline debounced search with cancellation guard
  useEffect(() => {
    setShowAllHits(false);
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
        const res = await api.searchMcp(q);
        if (!cancelled) setSearchRes(res);
      } catch {
        if (!cancelled) setSearchRes(null);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  // Cmd+F searches inside Quick-Read Drawer (or focuses Spotlight search on Home); Escape closes Find then Drawer
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const modals = document.querySelectorAll('[data-modal="true"]');
      if (readingPath && matchesBinding(e, "find_in_note")) {
        if (modals.length > 1) return;
        e.preventDefault();
        const sel = getActiveSelectionForFind();
        if (sel) {
          setDrawerFindQuery(sel);
          setDrawerFindIdx(0);
        }
        setDrawerFindOpen(true);
        window.requestAnimationFrame(() => {
          drawerFindRef.current?.focus();
          drawerFindRef.current?.select();
        });
        return;
      }
      if (
        readingPath &&
        drawerFindOpen &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "g" &&
        drawerMatchCount > 0
      ) {
        if (modals.length > 1) return;
        e.preventDefault();
        setDrawerFindIdx((i) =>
          e.shiftKey ? (i - 1 + drawerMatchCount) % drawerMatchCount : (i + 1) % drawerMatchCount
        );
        return;
      }
      if (matchesBinding(e, "filter") || (!readingPath && matchesBinding(e, "find_in_note"))) {
        if (modals.length > 0) return;
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === "Escape" && !e.defaultPrevented) {
        if (modals.length > 1) return;
        if (drawerFindOpen) {
          e.preventDefault();
          setDrawerFindOpen(false);
        } else if (confirmDeleteDrawer && !deletingDrawer) {
          e.preventDefault();
          setConfirmDeleteDrawer(false);
        } else if (readingPath) {
          e.preventDefault();
          setReadingPath(null);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readingPath, drawerFindOpen, drawerMatchCount, confirmDeleteDrawer, deletingDrawer]);

  const openNote = async (relPath: string, initialFind?: string) => {
    const reqId = ++noteReqRef.current;
    setReadingPath(relPath);
    setConfirmDeleteDrawer(false);
    const trimmedFind = initialFind?.trim() ?? "";
    setDrawerFindOpen(Boolean(trimmedFind));
    setDrawerFindQuery(trimmedFind);
    setDrawerFindIdx(0);
    setReadingContent("");
    setLoadingNote(true);
    try {
      const txt = await api.readVaultFile(relPath);
      if (noteReqRef.current === reqId) {
        setReadingContent(txt);
      }
    } catch (e) {
      if (noteReqRef.current === reqId) {
        setReadingContent(`Could not read ${relPath}: ${String(e)}`);
      }
    } finally {
      if (noteReqRef.current === reqId) {
        setLoadingNote(false);
      }
    }
  };

  const handleWikilink = (target: string) => {
    const resolved = resolveWikilinkPath(target, knownPaths);
    if (resolved) {
      openNote(resolved);
    } else {
      onNotify(`Linked note not found: ${target}`);
    }
  };

  const canDeleteReadingPath = Boolean(
    readingPath &&
      readingPath.endsWith(".md") &&
      ((readingPath.startsWith("02_memory/") && !readingPath.startsWith("02_memory/templates/")) ||
        readingPath.startsWith("06_sources/") ||
        readingPath.startsWith("05_journals/"))
  );

  const handleDeleteFromDrawer = async () => {
    if (!readingPath || !canDeleteReadingPath || deletingDrawer) return;
    const target = readingPath;
    setDeletingDrawer(true);
    try {
      const backupId = await api.deleteVaultFile(target);
      setConfirmDeleteDrawer(false);
      setReadingPath(null);
      await onRefresh();
      if (query.trim().length >= 2) {
        try {
          const fresh = await api.searchMcp(query.trim());
          setSearchRes(fresh);
        } catch {
          // ignore
        }
      }
      onNotify(`Deleted ${target.split("/").pop()}`, {
        label: "Undo",
        onClick: async () => {
          try {
            await api.restoreBackup(backupId);
            await onRefresh();
            onNotify(`Restored ${target.split("/").pop()}`);
            onOpenVaultPath(target);
          } catch (err) {
            onNotify(`Restore failed: ${String(err)}`);
          }
        },
      });
    } catch (e) {
      onNotify(`Could not delete note: ${String(e)}`);
    } finally {
      setDeletingDrawer(false);
    }
  };

  const handlePullEmbed = async () => {
    setPullingModel(true);
    try {
      const msg = await api.pullOllamaModel(
        snapshot.manifest.mcp_server.embedding_model || "nomic-embed-text"
      );
      await onRefresh();
      onNotify(msg);
    } catch (e) {
      onNotify(`Could not pull model: ${String(e)}`);
    } finally {
      setPullingModel(false);
    }
  };

  const enabledAgents = snapshot.agents.filter((a) => a.enabled);
  const healthyCount = enabledAgents.filter((a) => a.overall_status === "green").length;
  const allHealthy = enabledAgents.length > 0 && healthyCount === enabledAgents.length;
  const hermesEnabled = snapshot.agents.some((a) => a.id === "hermes" && a.enabled);

  const b = snapshot.budgets;
  const ol = snapshot.ollama_status;
  const savingsPct = Math.round(
    ((b.baseline_verbose_per_turn_tokens - b.total_per_turn_tokens_est) /
      Math.max(1, b.baseline_verbose_per_turn_tokens)) *
      100
  );
  const estLowUsd = ((b.tokens_saved_per_100_turns / 1_000_000) * 3).toFixed(2);
  const estHighUsd = ((b.tokens_saved_per_100_turns / 1_000_000) * 15).toFixed(2);

  // Recent memory notes, organized sources, and journals sorted chronologically descending
  const recentItems = useMemo(() => {
    const combined = [
      ...snapshot.memory_notes.map((n) => ({
        rel_path: n.rel_path,
        title: n.title,
        meta: `${n.note_type}${n.status === "superseded" ? " (superseded)" : ""}`,
        sortKey: n.updated_at || "",
        date: n.updated_at ? n.updated_at.slice(0, 10) : "",
      })),
      ...snapshot.sources.map((s) => ({
        rel_path: s.rel_path,
        title: s.title,
        meta: "Source",
        sortKey: s.updated_at || "",
        date: s.updated_at ? s.updated_at.slice(0, 10) : "",
      })),
      ...snapshot.journals.map((j) => ({
        rel_path: j.rel_path,
        title: j.title,
        meta: `Journal, ${j.agent_id}`,
        sortKey: j.modified_at || "",
        date: j.modified_at ? j.modified_at.slice(0, 10) : "",
      })),
    ];
    combined.sort((x, y) => y.sortKey.localeCompare(x.sortKey));
    return combined.slice(0, 6);
  }, [snapshot.memory_notes, snapshot.sources, snapshot.journals]);

  const parsedNote = useMemo(() => splitFrontmatter(readingContent), [readingContent]);
  const drawerTitleInfo = useMemo(
    () => extractNoteTitle(readingContent, readingPath ?? ""),
    [readingContent, readingPath]
  );

  const pinnedPaths = snapshot.config.pinned_paths ?? [];
  const quickContextItems = useMemo(() => {
    const nodeByPath = new Map(snapshot.knowledge_graph.nodes.map((n) => [n.rel_path, n]));
    const items: { rel_path: string; label: string; pinned: boolean }[] = [];
    const seen = new Set<string>();
    for (const p of pinnedPaths) {
      const n = nodeByPath.get(p);
      if (n && !seen.has(p)) {
        seen.add(p);
        items.push({ rel_path: p, label: n.label, pinned: true });
      }
    }
    for (const [p, label] of [
      ["MEMORY.md", "MEMORY.md"],
      ["USER.md", "USER.md"],
      ["04_progress/active_context.md", "active_context.md"],
    ] as const) {
      if (!seen.has(p) && nodeByPath.has(p)) {
        seen.add(p);
        items.push({ rel_path: p, label, pinned: false });
      }
    }
    return items.slice(0, 8);
  }, [pinnedPaths, snapshot.knowledge_graph.nodes]);

  const vh = snapshot.vault_health;

  const activeListPaths = useMemo(() => {
    if (query.trim().length >= 2) {
      const hits = searchRes?.hits ?? [];
      return (showAllHits ? hits : hits.slice(0, 6)).map((h) => h.rel_path);
    }
    return recentItems.map((r) => r.rel_path);
  }, [query, searchRes, showAllHits, recentItems]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, activeListPaths.length]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
      return;
    }
    if (activeListPaths.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(activeListPaths.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = activeListPaths[selectedIdx];
      if (!target) return;
      const q = query.trim().length >= 2 ? query.trim() : undefined;
      if (e.metaKey || e.ctrlKey) {
        onOpenVaultPath(target, q);
      } else {
        void openNote(target, q);
      }
    }
  };

  return (
    <div className="max-w-[780px] mx-auto px-12 pt-8 pb-16 space-y-10">
      {/* Calm Header & Reassurance Line */}
      <header className="flex items-start justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
            Home
          </h1>
          <div className="flex items-center gap-2 text-[13px]" style={{ color: "var(--ink-2)" }}>
            <StatusDot
              status={
                enabledAgents.length === 0 ? "disabled" : allHealthy ? "green" : "amber"
              }
            />
            <span>
              {enabledAgents.length === 0
                ? "No agents connected yet"
                : allHealthy
                ? `All ${enabledAgents.length} connected agents in sync`
                : `${healthyCount} of ${enabledAgents.length} agents healthy`}
            </span>
            <span style={{ color: "var(--ink-3)" }}>·</span>
            <span className="tabular" style={{ color: "var(--ink-3)" }}>
              {snapshot.knowledge_graph.nodes.length} notes indexed
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenConsolidate}
            title="Consolidate memory (Dream)"
            className="h-8 px-2.5 rounded-lg text-xs font-medium btn-ghost inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Dream</span>
          </button>
          <button
            onClick={onNewMemoryNote}
            title={`New memory note${kb.compact("new_item") ? ` (${kb.compact("new_item")})` : ""}`}
            className="h-8 px-2.5 rounded-lg text-xs font-medium btn-subtle inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
          <button
            onClick={onAutoDiscoverSyncAll}
            disabled={syncing}
            className="h-8 px-3.5 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span>{syncing ? "Syncing…" : "Sync"}</span>
          </button>
        </div>
      </header>

      {/* Quiet Knowledge Hygiene Bar — ONLY renders when issues or staged proposals exist */}
      {((vh && vh.total_issues > 0) || (snapshot.pending_dream_count ?? 0) > 0) && (
        <section
          className="rounded-xl border overflow-hidden"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <div className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
            <button
              type="button"
              onClick={() => setShowHygiene((v) => !v)}
              className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--warn)" }} />
              <span className="font-medium truncate" style={{ color: "var(--ink)" }}>
                Knowledge hygiene:{" "}
                <span style={{ color: "var(--ink-2)", fontWeight: 400 }}>
                  {[
                    (snapshot.pending_dream_count ?? 0) > 0
                      ? `${snapshot.pending_dream_count} staged proposal${snapshot.pending_dream_count === 1 ? "" : "s"}`
                      : null,
                    (vh?.high_drift_notes?.length ?? 0) > 0
                      ? `${vh!.high_drift_notes!.length} high drift`
                      : null,
                    (vh?.bloated_notes?.length ?? 0) > 0
                      ? `${vh!.bloated_notes!.length} oversized`
                      : null,
                    vh && vh.broken_links.length > 0
                      ? `${vh.broken_links.length} broken link${vh.broken_links.length === 1 ? "" : "s"}`
                      : null,
                    vh && vh.orphan_notes.length > 0
                      ? `${vh.orphan_notes.length} unlinked note${vh.orphan_notes.length === 1 ? "" : "s"}`
                      : null,
                    vh && vh.invalid_skills.length > 0
                      ? `${vh.invalid_skills.length} skill error${vh.invalid_skills.length === 1 ? "" : "s"}`
                      : null,
                    vh && vh.stale_claims.length > 0
                      ? `${vh.stale_claims.length} stale lock${vh.stale_claims.length === 1 ? "" : "s"}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </span>
            </button>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenConsolidate}
                className="h-6 px-2 rounded-md btn-subtle text-[11px] font-medium cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                Consolidate…
              </button>
              <button
                type="button"
                onClick={() => setShowHygiene((v) => !v)}
                className="text-[11px] cursor-pointer"
                style={{ color: "var(--ink-3)" }}
              >
                {showHygiene ? "Hide" : "Inspect"}
              </button>
            </div>
          </div>

          {showHygiene && vh && (
            <div
              className="px-4 py-3 border-t space-y-2.5 text-xs"
              style={{ borderColor: "var(--hairline)", backgroundColor: "var(--canvas)" }}
            >
              {(vh.high_drift_notes?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    High drift notes (read frequently by agents)
                  </div>
                  {vh.high_drift_notes!.slice(0, 5).map((hd) => (
                    <button
                      key={hd.rel_path}
                      type="button"
                      onClick={() => onOpenVaultPath(hd.rel_path)}
                      className="row-interactive w-full text-left px-2 py-1 rounded-md flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="text-[11.5px] truncate" style={{ color: "var(--ink)" }}>
                        {hd.title}
                      </span>
                      <span className="font-mono text-[11px] shrink-0" style={{ color: "var(--warn)" }}>
                        Read {hd.read_count}× · {hd.reason === "frequently_read_hypothesis" ? "Hypothesis" : `${hd.age_days}d`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {(vh.bloated_notes?.length ?? 0) > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Oversized notes (consider trimming under 6,000 chars)
                  </div>
                  {vh.bloated_notes!.slice(0, 5).map((bn) => (
                    <button
                      key={bn.rel_path}
                      type="button"
                      onClick={() => onOpenVaultPath(bn.rel_path)}
                      className="row-interactive w-full text-left px-2 py-1 rounded-md flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="font-mono text-[11px] truncate" style={{ color: "var(--ink)" }}>
                        {bn.rel_path}
                      </span>
                      <span className="font-mono text-[11px] shrink-0" style={{ color: "var(--warn)" }}>
                        {bn.char_count.toLocaleString()} chars
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {vh.broken_links.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Broken note links
                  </div>
                  {vh.broken_links.slice(0, 6).map((bl, idx) => (
                    <button
                      key={`${bl.source_rel}-${bl.target_raw}-${idx}`}
                      type="button"
                      onClick={() => onOpenVaultPath(bl.source_rel)}
                      className="row-interactive w-full text-left px-2 py-1 rounded-md flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="font-mono text-[11px] truncate" style={{ color: "var(--ink)" }}>
                        {bl.source_rel}
                      </span>
                      <span className="font-mono text-[11px] shrink-0" style={{ color: "var(--warn)" }}>
                        [[{bl.target_raw}]]
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {vh.invalid_skills.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Skills needing frontmatter fix
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {vh.invalid_skills.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => onOpenVaultPath(p)}
                        className="h-6 px-2 rounded-md text-[11px] font-mono cursor-pointer"
                        style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {vh.orphan_notes.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                    Unlinked active notes (no incoming or outgoing links)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {vh.orphan_notes.slice(0, 8).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => onOpenVaultPath(p)}
                        className="h-6 px-2 rounded-md btn-subtle text-[11px] font-mono cursor-pointer"
                      >
                        {p.split("/").pop()?.replace(/\.md$/i, "")}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Conditional quiet invitation ONLY when newly installed agents are detected */}
      {snapshot.unconnected_detected.length > 0 && (
        <section
          className="py-3 px-4 rounded-xl flex flex-wrap items-center justify-between gap-3"
          style={{ backgroundColor: "var(--surface-subtle)" }}
        >
          <span className="text-[12.5px]" style={{ color: "var(--ink-2)" }}>
            Installed on this Mac and ready to share memory:
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {snapshot.unconnected_detected.map((agent) => (
              <button
                key={agent.id}
                onClick={() => onConnectAgent(agent.id)}
                disabled={syncing}
                className="h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                style={{
                  backgroundColor: "var(--surface)",
                  color: "var(--ink)",
                  boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
                }}
              >
                <AgentIcon icon={agent.icon} className="w-3.5 h-3.5" />
                <span>Connect {agent.display_name}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Centerpiece: Effortless Spotlight Search & Recall */}
      <section className="space-y-4">
        <div className="relative">
          <Search
            className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2"
            style={{ color: "var(--ink-3)" }}
          />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder={`Search your shared memory by concept or keyword…${kb.compact("filter") ? ` (${kb.compact("filter")})` : ""}`}
            className="w-full h-11 pl-10 pr-10 rounded-xl border text-[13.5px] transition-colors"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              color: "var(--ink)",
            }}
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              className="p-1 absolute right-3 top-1/2 -translate-y-1/2 rounded btn-ghost cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Quiet Root Context & Pinned Strip */}
        {!query && quickContextItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {quickContextItems.map((it) => (
              <button
                key={it.rel_path}
                type="button"
                onClick={() => onOpenVaultPath(it.rel_path)}
                title={it.rel_path}
                className="h-7 px-2.5 rounded-lg text-[11.5px] btn-subtle inline-flex items-center gap-1.5 cursor-pointer max-w-[200px]"
                style={{ color: it.pinned ? "var(--accent)" : "var(--ink-2)" }}
              >
                {it.pinned && <Pin className="w-3 h-3 shrink-0" />}
                <span className="truncate">{it.label}</span>
              </button>
            ))}
          </div>
        )}

        {/* Live Search Hits OR Recent Memory */}
        {query.trim().length >= 2 ? (
          <div className="space-y-1">
            <div className="px-2 pb-1 flex items-center justify-between text-[11.5px]" style={{ color: "var(--ink-3)" }}>
              <span>
                {searching
                  ? "Searching…"
                  : searchRes
                  ? !showAllHits && searchRes.hits.length > 6
                    ? `Showing 6 of ${searchRes.hits.length} matches via ${searchRes.search_mode}`
                    : `${searchRes.hits.length} matches via ${searchRes.search_mode}`
                  : "No results"}
              </span>
              <span className="flex items-center gap-2.5">
                {searchRes && searchRes.hits.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setShowAllHits((v) => !v)}
                    className="font-medium hover:underline cursor-pointer"
                    style={{ color: "var(--accent)" }}
                  >
                    {showAllHits ? "Show fewer" : `Show all ${searchRes.hits.length}`}
                  </button>
                )}
                {searchRes && <span className="tabular">{searchRes.latency_ms} ms</span>}
              </span>
            </div>

            {!searching && searchRes && searchRes.hits.length === 0 ? (
              <div className="py-8 text-center text-xs" style={{ color: "var(--ink-3)" }}>
                No matching memory notes for &ldquo;{query.trim()}&rdquo;
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                {(showAllHits ? searchRes?.hits : searchRes?.hits.slice(0, 6))?.map((hit, idx) => (
                  <button
                    key={hit.rel_path}
                    data-selected={selectedIdx === idx}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => openNote(hit.rel_path, query.trim())}
                    className="row-interactive w-full text-left px-2.5 py-3 -mx-2.5 rounded-lg cursor-pointer block"
                  >
                    <div className="flex items-baseline justify-between gap-4">
                      <span
                        className="text-[13px] font-medium truncate"
                        style={{ color: selectedIdx === idx ? "var(--accent)" : "var(--ink)" }}
                      >
                        {hit.title}
                      </span>
                      <span className="text-[11px] tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                        {hit.semantic_sim ? `${Math.round(hit.semantic_sim * 100)}% match` : hit.match_mode}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs line-clamp-2 max-w-[70ch]" style={{ color: "var(--ink-2)" }}>
                      <SnippetText snippet={hit.snippet} />
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-1">
            <div className="px-2 pb-1 text-xs font-medium" style={{ color: "var(--ink-3)" }}>
              Recent memory
            </div>
            {recentItems.length === 0 ? (
              <div className="py-6 px-2 text-xs" style={{ color: "var(--ink-3)" }}>
                Memory notes and session journals from your agents will appear here automatically.
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                {recentItems.map((item, idx) => (
                  <button
                    key={item.rel_path}
                    data-selected={selectedIdx === idx}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => openNote(item.rel_path)}
                    className="row-interactive w-full px-2.5 h-10 -mx-2.5 rounded-lg flex items-center justify-between gap-4 text-left cursor-pointer"
                  >
                    <span
                      className="text-[13px] truncate"
                      style={{ color: selectedIdx === idx ? "var(--accent)" : "var(--ink)" }}
                    >
                      {item.title}
                    </span>
                    <span className="text-[11.5px] tabular shrink-0 capitalize" style={{ color: "var(--ink-3)" }}>
                      {item.meta} {item.date}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Quiet Expandable Context Footprint Footer */}
      <section className="pt-4 border-t" style={{ borderColor: "var(--hairline)" }}>
        <button
          onClick={() => setShowFootprint((v) => !v)}
          className="w-full py-1.5 flex items-center justify-between text-xs cursor-pointer"
          style={{ color: "var(--ink-2)" }}
        >
          <span className="flex items-center gap-1.5">
            {showFootprint ? (
              <ChevronDown className="w-3.5 h-3.5" style={{ color: "var(--ink-3)" }} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" style={{ color: "var(--ink-3)" }} />
            )}
            <span>
              Context footprint:{" "}
              <strong className="font-semibold tabular" style={{ color: "var(--ink)" }}>
                {b.total_per_turn_tokens_est.toLocaleString()} tokens/turn
              </strong>
            </span>
          </span>
          <span className="tabular" style={{ color: "var(--ok)" }}>
            {savingsPct > 0 ? `${savingsPct}% leaner (saves ~$${estLowUsd}–$${estHighUsd} / 100 turns)` : ""}
          </span>
        </button>

        {showFootprint && (
          <div className="mt-4 pl-5 space-y-4 text-xs">
            <div className="space-y-2">
              <div
                className="h-2 w-full rounded-full overflow-hidden flex"
                style={{ backgroundColor: "var(--surface-subtle)" }}
              >
                <div
                  style={{
                    width: `${Math.min(100, (b.agents_md_tokens_est / b.baseline_verbose_per_turn_tokens) * 100)}%`,
                    backgroundColor: "var(--accent)",
                  }}
                />
                <div
                  style={{
                    width: `${Math.min(100, (b.mcp_schema_tokens_est / b.baseline_verbose_per_turn_tokens) * 100)}%`,
                    backgroundColor: "var(--ok)",
                  }}
                />
              </div>
              <div className="flex flex-wrap justify-between gap-2 tabular" style={{ color: "var(--ink-2)" }}>
                <span>
                  Global rules: <strong style={{ color: "var(--ink)" }}>{b.agents_md_tokens_est} tok</strong> ({b.agents_md_lines} lines)
                </span>
                <span>
                  MCP tools: <strong style={{ color: "var(--ink)" }}>{b.mcp_schema_tokens_est} tok</strong>
                </span>
                <span>
                  Search:{" "}
                  <strong style={{ color: "var(--ink)" }}>
                    {ol.model_ready ? `Smart Search (${ol.indexed_vectors} vectors)` : "Keyword Search"}
                  </strong>{" "}
                  {ol.ollama_running && !ol.model_ready ? (
                    <button
                      onClick={handlePullEmbed}
                      disabled={pullingModel}
                      className="ml-1.5 inline-flex items-center gap-1 underline cursor-pointer"
                      style={{ color: "var(--accent)" }}
                    >
                      <Download className="w-3 h-3" />
                      {pullingModel ? "Pulling…" : "Enable vectors"}
                    </button>
                  ) : (
                    <button
                      onClick={onReindex}
                      className="ml-1.5 underline cursor-pointer"
                      style={{ color: "var(--accent)" }}
                    >
                      Refresh
                    </button>
                  )}
                </span>
              </div>
            </div>

            {hermesEnabled && (
              <div className="grid grid-cols-2 gap-6 pt-3 border-t tabular" style={{ borderColor: "var(--hairline)" }}>
                <div>
                  <div className="flex justify-between mb-1">
                    <span style={{ color: "var(--ink-2)" }}>Hermes MEMORY.md</span>
                    <span style={{ color: b.hermes_memory_over_budget ? "var(--err)" : "var(--ink)" }}>
                      {b.hermes_memory_chars} / {b.hermes_memory_limit}
                    </span>
                  </div>
                  <div className="h-1 rounded-full overflow-hidden" style={{ backgroundColor: "var(--surface-subtle)" }}>
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, (b.hermes_memory_chars / b.hermes_memory_limit) * 100)}%`,
                        backgroundColor: b.hermes_memory_over_budget ? "var(--err)" : "var(--ink)",
                      }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between mb-1">
                    <span style={{ color: "var(--ink-2)" }}>Hermes USER.md</span>
                    <span style={{ color: b.hermes_user_over_budget ? "var(--err)" : "var(--ink)" }}>
                      {b.hermes_user_chars} / {b.hermes_user_limit}
                    </span>
                  </div>
                  <div className="h-1 rounded-full overflow-hidden" style={{ backgroundColor: "var(--surface-subtle)" }}>
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, (b.hermes_user_chars / b.hermes_user_limit) * 100)}%`,
                        backgroundColor: b.hermes_user_over_budget ? "var(--err)" : "var(--ink)",
                      }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Editorial Quick-Read Liquid Glass Sheet */}
      {readingPath && (
        <div
          data-modal="true"
          onClick={() => setReadingPath(null)}
          className="glass-modal-veil fixed inset-0 z-40 p-2.5 flex justify-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-drawer-in glass-drawer glass-bevel w-full max-w-xl h-full rounded-2xl overflow-hidden flex flex-col"
          >
            <div
              className="px-6 pt-8 pb-3.5 border-b flex items-start justify-between gap-3"
              style={{ borderColor: "var(--hairline)" }}
            >
              <div className="min-w-0">
                <div className="text-[15px] font-semibold truncate" style={{ color: "var(--ink)" }}>
                  {loadingNote ? readingPath.split("/").pop() : drawerTitleInfo.title}
                </div>
                <div className="text-[11px] font-mono truncate select-text mt-0.5" style={{ color: "var(--ink-3)" }}>
                  {readingPath}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onTogglePin(readingPath)}
                  title={pinnedPaths.includes(readingPath) ? "Unpin note" : "Pin note"}
                  className="h-7 px-2 rounded-md btn-ghost text-xs inline-flex items-center cursor-pointer"
                  style={{ color: pinnedPaths.includes(readingPath) ? "var(--accent)" : "var(--ink-2)" }}
                >
                  <Pin className="w-3.5 h-3.5" />
                </button>
                {canDeleteReadingPath && (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteDrawer((v) => !v)}
                    title="Delete note"
                    className="h-7 px-2 rounded-md btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer"
                    style={{ color: "var(--err)" }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  onClick={() => {
                    const p = readingPath;
                    const q = drawerFindOpen && drawerFindQuery.trim() ? drawerFindQuery.trim() : undefined;
                    setReadingPath(null);
                    onOpenVaultPath(p, q);
                  }}
                  className="h-7 px-2.5 rounded-md btn-subtle text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Open</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setReadingPath(null)}
                  className="p-1.5 rounded-md btn-ghost cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {confirmDeleteDrawer && canDeleteReadingPath && (
              <div
                className="px-6 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
                style={{ backgroundColor: "var(--err-soft)", borderColor: "var(--hairline)" }}
              >
                <span style={{ color: "var(--err)" }}>
                  Delete this note? Backup saved under Agents → Backups.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={deletingDrawer}
                    onClick={() => setConfirmDeleteDrawer(false)}
                    className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deletingDrawer}
                    onClick={handleDeleteFromDrawer}
                    className="h-7 px-3 rounded-md font-medium text-white cursor-pointer disabled:opacity-50"
                    style={{ backgroundColor: "var(--err-solid)" }}
                  >
                    {deletingDrawer ? "Deleting…" : "Delete"}
                  </button>
                </div>
              </div>
            )}

            <div className="relative flex-1 px-8 py-6 overflow-y-auto space-y-4">
              {drawerFindOpen && (
                <div className="sticky top-0 z-30 flex justify-end pointer-events-none">
                  <div className="pointer-events-auto">
                    <NoteFindBar
                      query={drawerFindQuery}
                      onQueryChange={(next) => {
                        setDrawerFindQuery(next);
                        setDrawerFindIdx(0);
                      }}
                      caseSensitive={drawerFindCase}
                      onToggleCaseSensitive={() => {
                        setDrawerFindCase((v) => !v);
                        setDrawerFindIdx(0);
                      }}
                      matchCount={drawerMatchCount}
                      activeIndex={drawerFindIdx}
                      onNext={() =>
                        drawerMatchCount > 0 && setDrawerFindIdx((i) => (i + 1) % drawerMatchCount)
                      }
                      onPrev={() =>
                        drawerMatchCount > 0 &&
                        setDrawerFindIdx((i) => (i - 1 + drawerMatchCount) % drawerMatchCount)
                      }
                      onClose={() => setDrawerFindOpen(false)}
                      inputRef={drawerFindRef}
                    />
                  </div>
                </div>
              )}
              {loadingNote ? (
                <div className="text-xs" style={{ color: "var(--ink-3)" }}>
                  Loading note…
                </div>
              ) : (
                <>
                  {parsedNote.meta.status === "superseded" && parsedNote.meta.superseded_by && (
                    <div
                      className="px-3.5 py-2 rounded-lg text-xs"
                      style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                    >
                      Superseded by{" "}
                      <button
                        type="button"
                        onClick={() => handleWikilink(parsedNote.meta.superseded_by)}
                        className="font-mono font-medium underline cursor-pointer"
                      >
                        {parsedNote.meta.superseded_by}
                      </button>
                    </div>
                  )}

                  {parsedNote.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {parsedNote.tags.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => {
                            setReadingPath(null);
                            onFilterMemoryTag(t);
                          }}
                          className="px-2 py-0.5 rounded-full text-[11px] font-mono btn-subtle cursor-pointer"
                          style={{ color: "var(--ink-2)" }}
                        >
                          #{t}
                        </button>
                      ))}
                    </div>
                  )}

                  <MarkdownView
                    content={drawerTitleInfo.bodyWithoutDupH1}
                    knownPaths={knownPaths}
                    findQuery={drawerFindOpen ? drawerFindQuery : ""}
                    findCaseSensitive={drawerFindCase}
                    activeMatchIndex={drawerFindIdx}
                    onMatchCountChange={setDrawerMatchCount}
                    onOpenWikilink={handleWikilink}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
