import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Crosshair,
  Maximize2,
  Pin,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, GraphNode, ToastAction } from "../types";
import { resolveWikilinkPath, splitFrontmatter } from "./MarkdownView";
import { MarkdownStudio, type StudioMode } from "./MarkdownStudio";
import { LiquidGlassTrack } from "./LiquidGlassTrack";
import { extractNoteTitle, slugifyTitle, toggleMarkdownCheckboxAtLine } from "../utils/slugify";
import { matchesBinding, useKeybindings } from "../utils/keybindings";

function isDeletableNotePath(relPath: string): boolean {
  if (!relPath || !relPath.endsWith(".md")) return false;
  return (
    (relPath.startsWith("02_memory/") && !relPath.startsWith("02_memory/templates/")) ||
    relPath.startsWith("06_sources/") ||
    relPath.startsWith("05_journals/")
  );
}

interface KnowledgeGraphViewProps {
  snapshot: DashboardSnapshot;
  requestedPath?: string | null;
  onConsumeRequestedPath?: () => void;
  requestedTag?: string | null;
  onConsumeRequestedTag?: () => void;
  initialFindQuery?: string | null;
  onConsumeInitialFindQuery?: () => void;
  requestedCreateNote?: boolean;
  onConsumeCreateNote?: () => void;
  paletteOpen?: boolean;
  vaultRevision?: number;
  lastChangedPaths?: string[];
  onTogglePin?: (relPath: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenVaultPath?: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, action?: ToastAction) => void;
}

const DEFAULT_VIEWBOX = { x: 0, y: 0, w: 740, h: 460 };

const CATEGORY_COLORS: Record<string, string> = {
  root: "var(--accent)",
  context: "#6366f1",
  decision: "var(--ink)",
  fact: "var(--ok)",
  lesson: "var(--warn)",
  source: "var(--accent-sources)",
  skill: "#9333ea",
  journal: "#78716c",
  claim: "#e11d48",
};

const ALL_GRAPH_CATEGORIES = [
  "root",
  "context",
  "decision",
  "fact",
  "lesson",
  "source",
  "skill",
  "journal",
] as const;

export function KnowledgeGraphView({
  snapshot,
  requestedPath,
  onConsumeRequestedPath,
  requestedTag,
  onConsumeRequestedTag,
  initialFindQuery,
  onConsumeInitialFindQuery,
  requestedCreateNote,
  onConsumeCreateNote,
  paletteOpen = false,
  vaultRevision = 0,
  lastChangedPaths = [],
  onTogglePin,
  onDirtyChange,
  onOpenVaultPath,
  onRefresh,
  onNotify,
}: KnowledgeGraphViewProps) {
  const kb = useKeybindings();
  const [viewMode, setViewMode] = useState<"notes" | "graph">("notes");
  const [filterType, setFilterType] = useState<
    "all" | "decision" | "fact" | "lesson" | "journal" | "hypothesis"
  >("all");
  const [filterQuery, setFilterQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string>(
    requestedPath ?? snapshot.memory_notes[0]?.rel_path ?? snapshot.knowledge_graph.nodes[0]?.rel_path ?? ""
  );
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [rawContent, setRawContent] = useState<string>("");
  const [loadingNote, setLoadingNote] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Studio editing, live reload & deletion state
  const [studioMode, setStudioMode] = useState<StudioMode>("read");
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pendingNoteSwitch, setPendingNoteSwitch] = useState<string | null>(null);
  const [diskChangedNotice, setDiskChangedNotice] = useState<string | null>(null);
  const lastSelfSaveRef = useRef<number>(0);

  // Graph controls: category filters, search highlight, draggable node overrides
  const [visibleCategories, setVisibleCategories] = useState<Set<string>>(
    () => new Set(["root", "context", "decision", "fact", "lesson", "source"])
  );
  const [graphQuery, setGraphQuery] = useState("");
  const [dragOverrides, setDragOverrides] = useState<Record<string, { x: number; y: number }>>({});

  // New note modal state (auto-derived slug from title!)
  const [showCreate, setShowCreate] = useState(false);
  const [noteType, setNoteType] = useState<"decision" | "fact" | "lesson">("decision");
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("decision");
  const [tagsTouched, setTagsTouched] = useState(false);
  const [supersedesId, setSupersedesId] = useState("");
  const [confidence, setConfidence] = useState<"" | "confirmed" | "hypothesis">("");
  const [evidence, setEvidence] = useState("");
  const [creating, setCreating] = useState(false);

  const isEditing = studioMode !== "read";
  const isEditDirty = Boolean(selectedPath) && editDraft !== rawContent;
  const canDeleteSelected = isDeletableNotePath(selectedPath);
  const pinnedPaths = snapshot.config.pinned_paths ?? [];
  const pinnedSet = useMemo(() => new Set(pinnedPaths), [pinnedPaths]);

  useEffect(() => {
    onDirtyChange?.(isEditDirty);
    return () => onDirtyChange?.(false);
  }, [isEditDirty, onDirtyChange]);

  // Graph zoom, pan, and node drag state
  const [vb, setVb] = useState(DEFAULT_VIEWBOX);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const nodeDragRef = useRef<{ id: string; moved: boolean } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const reqIdRef = useRef(0);

  const knownPaths = useMemo(
    () => snapshot.knowledge_graph.nodes.map((n) => n.rel_path),
    [snapshot.knowledge_graph.nodes]
  );

  const loadPathDirect = useCallback(async (relPath: string) => {
    if (!relPath) return;
    const id = ++reqIdRef.current;
    setSelectedPath(relPath);
    setStudioMode("read");
    setConfirmDelete(false);
    setPendingNoteSwitch(null);
    setDiskChangedNotice(null);
    setLoadError(null);
    setLoadingNote(true);
    try {
      const txt = await api.readVaultFile(relPath);
      if (reqIdRef.current === id) {
        setRawContent(txt);
        setEditDraft(txt);
        setLoadError(null);
      }
    } catch (e) {
      if (reqIdRef.current === id) {
        setRawContent("");
        setEditDraft("");
        setLoadError(`Could not read ${relPath}: ${String(e)}`);
      }
    } finally {
      if (reqIdRef.current === id) setLoadingNote(false);
    }
  }, []);

  const loadPath = useCallback(
    async (relPath: string) => {
      if (!relPath || relPath === selectedPath) return;
      if (isEditDirty) {
        setPendingNoteSwitch(relPath);
        return;
      }
      await loadPathDirect(relPath);
    },
    [selectedPath, isEditDirty, loadPathDirect]
  );

  useEffect(() => {
    if (selectedPath) void loadPathDirect(selectedPath);
  }, []);

  useEffect(() => {
    if (requestedPath) {
      setViewMode("notes");
      void loadPath(requestedPath);
      onConsumeRequestedPath?.();
    }
  }, [requestedPath, loadPath, onConsumeRequestedPath]);

  useEffect(() => {
    if (requestedTag) {
      setViewMode("notes");
      setFilterType("all");
      setFilterQuery(requestedTag);
      onConsumeRequestedTag?.();
    }
  }, [requestedTag, onConsumeRequestedTag]);

  useEffect(() => {
    if (requestedCreateNote) {
      setShowCreate(true);
      onConsumeCreateNote?.();
    }
  }, [requestedCreateNote, onConsumeCreateNote]);

  // Real-time external reload when an AI agent edits the open note on disk
  useEffect(() => {
    if (!vaultRevision || !selectedPath) return;
    if (Date.now() - lastSelfSaveRef.current < 1600) return;
    if (!lastChangedPaths.includes(selectedPath)) return;
    let cancelled = false;
    api
      .readVaultFile(selectedPath)
      .then((diskTxt) => {
        if (cancelled || diskTxt === rawContent) return;
        if (!isEditDirty) {
          setRawContent(diskTxt);
          setEditDraft(diskTxt);
          setDiskChangedNotice(null);
        } else {
          setDiskChangedNotice(diskTxt);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [vaultRevision, lastChangedPaths, selectedPath, rawContent, isEditDirty]);

  const topTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of snapshot.memory_notes) {
      for (const t of n.tags) {
        const clean = t.trim().toLowerCase();
        if (!clean || clean === "memory" || clean === "decision" || clean === "fact" || clean === "lesson") continue;
        counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([tag]) => tag);
  }, [snapshot.memory_notes]);

  const allMemoryItems = useMemo(() => {
    const journalNotes = snapshot.journals.map((j) => ({
      id: j.filename.replace(/\.md$/i, ""),
      title: j.title,
      note_type: "journal" as const,
      status: "active" as const,
      superseded_by: "",
      updated_at: j.modified_at,
      updated_by: j.agent_id,
      machine: j.hostname,
      tags: [j.agent_id, j.hostname].filter(Boolean),
      rel_path: j.rel_path,
      snippet: j.snippet,
      confidence: "",
      evidence: "",
      read_count: 0,
      last_read_at: 0,
    }));
    return [...snapshot.memory_notes, ...journalNotes];
  }, [snapshot.memory_notes, snapshot.journals]);

  const hasHypotheses = useMemo(
    () => snapshot.memory_notes.some((n) => n.confidence === "hypothesis"),
    [snapshot.memory_notes]
  );

  const hasJournals = snapshot.journals.length > 0;

  const selectedMemoryNote = useMemo(
    () => allMemoryItems.find((n) => n.rel_path === selectedPath) ?? null,
    [allMemoryItems, selectedPath]
  );

  const filteredNotes = useMemo(() => {
    const q = filterQuery.trim().toLowerCase().replace(/^#+/, "");
    const list = allMemoryItems.filter((n) => {
      if (filterType === "hypothesis") {
        if (n.confidence !== "hypothesis") return false;
      } else if (filterType !== "all" && n.note_type !== filterType) {
        return false;
      }
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.rel_path.toLowerCase().includes(q) ||
        n.updated_by.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
    // Float pinned notes cleanly to top
    return [...list].sort((a, b) => {
      const pa = pinnedSet.has(a.rel_path) ? 0 : 1;
      const pb = pinnedSet.has(b.rel_path) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return (b.updated_at || "").localeCompare(a.updated_at || "");
    });
  }, [allMemoryItems, filterType, filterQuery, pinnedSet]);

  const handleSaveInlineEdit = useCallback(async (): Promise<boolean> => {
    if (!selectedPath || savingEdit || loadError) return false;
    setSavingEdit(true);
    try {
      lastSelfSaveRef.current = Date.now();
      await api.writeVaultFile(selectedPath, editDraft);
      setRawContent(editDraft);
      setDiskChangedNotice(null);
      if (studioMode === "edit") setStudioMode("read");
      await onRefresh();
      onNotify(`Saved ${selectedPath}`);
      return true;
    } catch (e) {
      onNotify(`Could not save note: ${String(e)}`);
      return false;
    } finally {
      setSavingEdit(false);
    }
  }, [selectedPath, editDraft, savingEdit, loadError, studioMode, onRefresh, onNotify]);

  const handleToggleCheckbox = useCallback(
    async (bodyLineIdx: number, nextChecked: boolean) => {
      if (!selectedPath) return;
      const base = isEditDirty ? editDraft : rawContent;
      const updated = toggleMarkdownCheckboxAtLine(base, bodyLineIdx, nextChecked);
      if (updated === base) return;
      setEditDraft(updated);
      try {
        lastSelfSaveRef.current = Date.now();
        await api.writeVaultFile(selectedPath, updated);
        setRawContent(updated);
        await onRefresh();
      } catch (e) {
        onNotify(`Could not save checkbox: ${String(e)}`);
      }
    },
    [selectedPath, isEditDirty, editDraft, rawContent, onRefresh, onNotify]
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!selectedPath || !canDeleteSelected || deleting) return;
    const deletedPath = selectedPath;
    const curIdx = filteredNotes.findIndex((n) => n.rel_path === deletedPath);
    const nextPath =
      curIdx >= 0
        ? filteredNotes[curIdx + 1]?.rel_path ?? filteredNotes[curIdx - 1]?.rel_path ?? ""
        : filteredNotes.find((n) => n.rel_path !== deletedPath)?.rel_path ?? "";
    setDeleting(true);
    try {
      const backupId = await api.deleteVaultFile(deletedPath);
      setConfirmDelete(false);
      setStudioMode("read");
      setPendingNoteSwitch(null);
      setRawContent("");
      setEditDraft("");
      await onRefresh();
      if (nextPath) {
        await loadPathDirect(nextPath);
      } else {
        setSelectedPath("");
      }
      onNotify(`Deleted ${deletedPath.split("/").pop()}`, {
        label: "Undo",
        onClick: async () => {
          try {
            await api.restoreBackup(backupId);
            await onRefresh();
            await loadPathDirect(deletedPath);
            onNotify(`Restored ${deletedPath.split("/").pop()}`);
          } catch (err) {
            onNotify(`Restore failed: ${String(err)}`);
          }
        },
      });
    } catch (e) {
      onNotify(`Could not delete note: ${String(e)}`);
    } finally {
      setDeleting(false);
    }
  }, [selectedPath, canDeleteSelected, deleting, filteredNotes, onRefresh, loadPathDirect, onNotify]);

  // Non-passive wheel zoom listener on Knowledge Graph SVG
  useEffect(() => {
    const svg = svgRef.current;
    if (viewMode !== "graph" || !svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.12 : 0.89;
      setVb((prev) => {
        const nw = Math.max(220, Math.min(2200, prev.w * factor));
        const nh = (nw * DEFAULT_VIEWBOX.h) / DEFAULT_VIEWBOX.w;
        const dx = (prev.w - nw) / 2;
        const dy = (prev.h - nh) / 2;
        return { x: prev.x + dx, y: prev.y + dy, w: nw, h: nh };
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [viewMode]);

  // Customizable keyboard ergonomics: Filter, Read/Edit, Split, Save, Notes/Graph, Delete, ↑/↓ navigate
  useEffect(() => {
    if (paletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (matchesBinding(e, "filter") && viewMode === "notes" && !showCreate) {
        e.preventDefault();
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
        return;
      }
      if (matchesBinding(e, "save") && (isEditing || isEditDirty) && !showCreate) {
        e.preventDefault();
        void handleSaveInlineEdit();
        return;
      }
      if (matchesBinding(e, "toggle_split") && viewMode === "notes" && selectedPath && !showCreate && !loadError) {
        e.preventDefault();
        setConfirmDelete(false);
        setStudioMode((m) => (m === "split" ? "read" : "split"));
        return;
      }
      if (matchesBinding(e, "toggle_preview") && selectedPath && !showCreate && !loadError) {
        e.preventDefault();
        setConfirmDelete(false);
        setStudioMode((m) => (m === "read" ? "edit" : "read"));
        return;
      }
      if (matchesBinding(e, "toggle_graph") && !showCreate) {
        e.preventDefault();
        setViewMode((m) => {
          const next = m === "notes" ? "graph" : "notes";
          if (next === "graph") {
            setStudioMode((sm) => (sm === "split" ? "edit" : sm));
          }
          return next;
        });
        return;
      }
      if (
        matchesBinding(e, "delete_note") &&
        !showCreate &&
        !isEditing &&
        !isEditDirty &&
        canDeleteSelected
      ) {
        const el = document.activeElement as HTMLElement | null;
        const activeTag = (el?.tagName ?? "").toLowerCase();
        if (activeTag === "input" || activeTag === "textarea" || activeTag === "select" || el?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setConfirmDelete(true);
        return;
      }
      if (e.key === "Escape") {
        if (showCreate && !creating) {
          e.preventDefault();
          setShowCreate(false);
        } else if (confirmDelete && !deleting) {
          e.preventDefault();
          setConfirmDelete(false);
        } else if (pendingNoteSwitch) {
          e.preventDefault();
          setPendingNoteSwitch(null);
        } else if (isEditing) {
          e.preventDefault();
          setStudioMode("read");
        }
        return;
      }
      if (
        viewMode === "notes" &&
        !showCreate &&
        !isEditing &&
        !confirmDelete &&
        (e.key === "ArrowDown" || e.key === "ArrowUp") &&
        filteredNotes.length > 0
      ) {
        const activeTag = (document.activeElement?.tagName ?? "").toLowerCase();
        if (activeTag === "input" || activeTag === "textarea" || activeTag === "select") return;
        e.preventDefault();
        const curIdx = filteredNotes.findIndex((n) => n.rel_path === selectedPath);
        const nextIdx =
          e.key === "ArrowDown"
            ? curIdx < 0
              ? 0
              : Math.min(filteredNotes.length - 1, curIdx + 1)
            : curIdx <= 0
            ? 0
            : curIdx - 1;
        const target = filteredNotes[nextIdx];
        if (target && target.rel_path !== selectedPath) {
          void loadPath(target.rel_path);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    paletteOpen,
    viewMode,
    showCreate,
    creating,
    confirmDelete,
    deleting,
    pendingNoteSwitch,
    isEditing,
    isEditDirty,
    canDeleteSelected,
    filteredNotes,
    selectedPath,
    loadPath,
    handleSaveInlineEdit,
  ]);

  const activeNotesForSupersede = useMemo(
    () => snapshot.memory_notes.filter((n) => n.status === "active"),
    [snapshot.memory_notes]
  );

  const allNodes = snapshot.knowledge_graph.nodes;
  const allEdges = snapshot.knowledge_graph.edges;

  const visibleNodes = useMemo(
    () => allNodes.filter((n) => visibleCategories.has(n.category) || n.rel_path === selectedPath),
    [allNodes, visibleCategories, selectedPath]
  );
  const visibleNodeSet = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => allEdges.filter((e) => visibleNodeSet.has(e.source) && visibleNodeSet.has(e.target)),
    [allEdges, visibleNodeSet]
  );

  // Unbounded force-relaxed constellation layout so large vaults breathe without wall pileups
  const basePositions = useMemo(() => {
    const pos = new Map<string, { x: number; y: number }>();
    const cx = DEFAULT_VIEWBOX.w / 2;
    const cy = DEFAULT_VIEWBOX.h / 2;
    const spread = Math.max(1, Math.sqrt(visibleNodes.length / 22));

    visibleNodes.forEach((n, idx) => {
      const goldenAngle = idx * 2.3999632;
      const radius = n.category === "root" ? 42 + idx * 14 : (90 + Math.sqrt(idx + 1) * 46) * spread;
      pos.set(n.id, {
        x: cx + Math.cos(goldenAngle) * radius * 1.25,
        y: cy + Math.sin(goldenAngle) * radius * 0.85,
      });
    });

    for (let iter = 0; iter < 32; iter++) {
      for (let i = 0; i < visibleNodes.length; i++) {
        for (let j = i + 1; j < visibleNodes.length; j++) {
          const a = pos.get(visibleNodes[i].id)!;
          const b = pos.get(visibleNodes[j].id)!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 1;
          if (dist < 86) {
            const push = (86 - dist) * 0.16;
            const ux = dx / dist;
            const uy = dy / dist;
            a.x -= ux * push;
            a.y -= uy * push;
            b.x += ux * push;
            b.y += uy * push;
          }
        }
      }
      for (const e of visibleEdges) {
        const a = pos.get(e.source);
        const b = pos.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist > 130) {
          const pull = (dist - 130) * 0.045;
          a.x += (dx / dist) * pull;
          a.y += (dy / dist) * pull;
          b.x -= (dx / dist) * pull;
          b.y -= (dy / dist) * pull;
        }
      }
    }
    return pos;
  }, [visibleNodes, visibleEdges]);

  const positions = useMemo(() => {
    const merged = new Map(basePositions);
    for (const [id, pt] of Object.entries(dragOverrides)) {
      if (merged.has(id)) merged.set(id, pt);
    }
    return merged;
  }, [basePositions, dragOverrides]);

  const fitGraphToView = useCallback(() => {
    if (positions.size === 0) {
      setVb(DEFAULT_VIEWBOX);
      return;
    }
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const p of positions.values()) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = 75;
    const rawW = Math.max(280, maxX - minX + pad * 2);
    const rawH = Math.max(200, maxY - minY + pad * 2);
    const aspect = DEFAULT_VIEWBOX.w / DEFAULT_VIEWBOX.h;
    const w = rawW / rawH > aspect ? rawW : rawH * aspect;
    const h = w / aspect;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setVb({ x: cx - w / 2, y: cy - h / 2, w, h });
  }, [positions]);

  const centerOnSelected = useCallback(() => {
    const p = positions.get(selectedPath);
    if (!p) return;
    setVb((prev) => ({
      ...prev,
      x: p.x - prev.w / 2,
      y: p.y - prev.h / 2,
    }));
  }, [positions, selectedPath]);

  const activeFocusId = hoveredNodeId ?? selectedPath;
  const neighborIds = useMemo(() => {
    const s = new Set<string>();
    if (!activeFocusId) return s;
    s.add(activeFocusId);
    for (const e of visibleEdges) {
      if (e.source === activeFocusId) s.add(e.target);
      if (e.target === activeFocusId) s.add(e.source);
    }
    return s;
  }, [visibleEdges, activeFocusId]);

  const graphMatchSet = useMemo(() => {
    const q = graphQuery.trim().toLowerCase();
    if (!q) return null;
    const s = new Set<string>();
    for (const n of visibleNodes) {
      if (n.label.toLowerCase().includes(q) || n.rel_path.toLowerCase().includes(q)) {
        s.add(n.id);
      }
    }
    return s;
  }, [graphQuery, visibleNodes]);

  // Separated backlinks (Incoming / Outgoing / Supersedes) matching Mobile parity
  const backlinks = useMemo(() => {
    const incoming: string[] = [];
    const outgoing: string[] = [];
    const supersedes: string[] = [];
    let supersededBy: string | null = null;
    for (const e of allEdges) {
      if (e.source === selectedPath) {
        if (e.kind === "supersedes") supersededBy = e.target;
        else outgoing.push(e.target);
      } else if (e.target === selectedPath) {
        if (e.kind === "supersedes") supersedes.push(e.source);
        else incoming.push(e.source);
      }
    }
    return { incoming, outgoing, supersedes, supersededBy };
  }, [allEdges, selectedPath]);

  const activeContent = isEditDirty ? editDraft : rawContent;
  const { meta, tags: noteTags } = useMemo(() => splitFrontmatter(activeContent), [activeContent]);
  const { title: displayTitle, bodyWithoutDupH1 } = useMemo(
    () => extractNoteTitle(activeContent, selectedPath),
    [activeContent, selectedPath]
  );

  const openCreateFromMissingLink = useCallback((target: string) => {
    const base = target.split("/").pop()?.replace(/\.md$/i, "") ?? target;
    const cleanTitle = base.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    setNoteType("fact");
    setTitle(cleanTitle);
    setSlug(slugifyTitle(base));
    setSlugTouched(false);
    setTags("fact");
    setTagsTouched(false);
    setBody("");
    setSupersedesId("");
    setShowCreate(true);
  }, []);

  const handleOpenWikilink = useCallback(
    (target: string) => {
      const resolved = resolveWikilinkPath(target, knownPaths);
      if (resolved) {
        if (
          onOpenVaultPath &&
          (resolved === "AGENTS.md" ||
            resolved === "04_progress/active_context.md" ||
            resolved.startsWith("01_context/") ||
            resolved.startsWith("03_skills/") ||
            resolved.startsWith("06_sources/"))
        ) {
          onOpenVaultPath(resolved);
        } else {
          void loadPath(resolved);
        }
      } else {
        onNotify(`Missing note: ${target}`, {
          label: "Create note",
          onClick: () => openCreateFromMissingLink(target),
        });
      }
    },
    [knownPaths, loadPath, onNotify, onOpenVaultPath, openCreateFromMissingLink]
  );

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalSlug = (slugTouched ? slug : slugifyTitle(title)).trim();
    if (!finalSlug || !title.trim() || !body.trim()) return;
    setCreating(true);
    try {
      const rel = await api.writeMemoryNote({
        noteType,
        slug: finalSlug,
        title: title.trim(),
        body: body.trim(),
        agentId: "memorydeck",
        tags: tags
          .split(",")
          .map((t) => t.trim().replace(/^#+/, ""))
          .filter(Boolean),
        supersedesId: supersedesId.trim() || null,
        confidence: confidence || null,
        evidence: evidence.trim() || null,
      });
      setSlug("");
      setSlugTouched(false);
      setTitle("");
      setBody("");
      setSupersedesId("");
      setConfidence("");
      setEvidence("");
      setTags(noteType);
      setTagsTouched(false);
      setShowCreate(false);
      await onRefresh();
      await loadPathDirect(rel);
      onNotify(`Saved ${rel}`);
    } catch (err) {
      onNotify(`Could not save note: ${String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const clientToSvgPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    return {
      x: vb.x + ((clientX - rect.left) / Math.max(1, rect.width)) * vb.w,
      y: vb.y + ((clientY - rect.top) / Math.max(1, rect.height)) * vb.h,
    };
  };

  const handleGraphMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest("g[data-node]")) return;
    panDragRef.current = { startX: e.clientX, startY: e.clientY, origX: vb.x, origY: vb.y };
  };

  const handleGraphMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (nodeDragRef.current) {
      const pt = clientToSvgPoint(e.clientX, e.clientY);
      nodeDragRef.current.moved = true;
      const id = nodeDragRef.current.id;
      setDragOverrides((prev) => ({ ...prev, [id]: pt }));
      return;
    }
    if (!panDragRef.current || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scaleX = vb.w / rect.width;
    const scaleY = vb.h / rect.height;
    const dx = (e.clientX - panDragRef.current.startX) * scaleX;
    const dy = (e.clientY - panDragRef.current.startY) * scaleY;
    setVb((prev) => ({
      ...prev,
      x: panDragRef.current!.origX - dx,
      y: panDragRef.current!.origY - dy,
    }));
  };

  const handleGraphMouseUp = () => {
    panDragRef.current = null;
    if (nodeDragRef.current) {
      const dragged = nodeDragRef.current;
      nodeDragRef.current = null;
      if (!dragged.moved) {
        void loadPath(dragged.id);
      }
    }
  };

  const isGraphTransformed =
    Math.abs(vb.x - DEFAULT_VIEWBOX.x) > 1 ||
    Math.abs(vb.y - DEFAULT_VIEWBOX.y) > 1 ||
    Math.abs(vb.w - DEFAULT_VIEWBOX.w) > 1 ||
    Object.keys(dragOverrides).length > 0;

  const inputStyle = {
    backgroundColor: "var(--surface-subtle)",
    borderColor: "var(--hairline)",
    color: "var(--ink)",
  };

  const isNonMemorySelected =
    Boolean(selectedPath) && !allMemoryItems.some((n) => n.rel_path === selectedPath);
  const isPinned = pinnedSet.has(selectedPath);

  const noteTypeBadge =
    meta.type ||
    (selectedPath.startsWith("02_memory/decisions/")
      ? "decision"
      : selectedPath.startsWith("02_memory/facts/")
      ? "fact"
      : selectedPath.startsWith("02_memory/lessons/")
      ? "lesson"
      : selectedPath.startsWith("05_journals/")
      ? "journal"
      : "note");

  const renderBacklinkGroup = (label: string, paths: string[], accent = false) => {
    if (paths.length === 0) return null;
    return (
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
          {label} ({paths.length})
        </div>
        <div className="flex flex-wrap gap-1.5">
          {paths.map((p) => {
            const node = allNodes.find((n) => n.id === p);
            return (
              <button
                key={`${label}-${p}`}
                type="button"
                onClick={() => handleOpenWikilink(p)}
                className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer"
                style={{ color: accent ? "var(--accent)" : "var(--ink-2)" }}
              >
                {node?.label ?? p.split("/").pop()?.replace(/\.md$/i, "")}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderNoteMetaAndLinks = (compact = false) => (
    <>
      {meta.status === "superseded" && (meta.superseded_by || backlinks.supersededBy) && (
        <div
          className="px-3.5 py-2 rounded-lg text-xs"
          style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
        >
          Superseded by{" "}
          <button
            type="button"
            onClick={() => handleOpenWikilink(meta.superseded_by || backlinks.supersededBy || "")}
            className="font-mono font-medium underline cursor-pointer"
          >
            {meta.superseded_by || backlinks.supersededBy}
          </button>
        </div>
      )}

      {diskChangedNotice !== null && (
        <div
          className="px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ backgroundColor: "var(--accent-soft)", borderColor: "var(--hairline)" }}
        >
          <span style={{ color: "var(--accent)" }}>
            Updated on disk while editing.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDiskChangedNotice(null)}
              className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
            >
              Keep mine
            </button>
            <button
              type="button"
              onClick={() => {
                setRawContent(diskChangedNotice);
                setEditDraft(diskChangedNotice);
                setDiskChangedNotice(null);
                onNotify("Reloaded note from disk");
              }}
              className="h-7 px-2.5 rounded-md btn-primary cursor-pointer"
            >
              Reload
            </button>
          </div>
        </div>
      )}

      {/* Clean Unified Editorial Header */}
      <div className="space-y-2.5 pb-4 border-b" style={{ borderColor: "var(--hairline)" }}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="px-2 py-0.5 rounded-full text-[10.5px] font-medium capitalize"
                style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
              >
                {noteTypeBadge}
              </span>
              {meta.confidence === "confirmed" && (
                <span
                  className="px-2 py-0.5 rounded-full text-[10.5px] font-medium"
                  style={{ backgroundColor: "var(--ok-soft)", color: "var(--ok)" }}
                >
                  Confirmed
                </span>
              )}
              {meta.confidence === "hypothesis" && (
                <span
                  className="px-2 py-0.5 rounded-full text-[10.5px] font-medium"
                  style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                >
                  Hypothesis
                </span>
              )}
              {meta.updated_at && (
                <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
                  {meta.updated_at.slice(0, 10)}
                </span>
              )}
              {meta.updated_by && (
                <span className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                  by {meta.updated_by}
                </span>
              )}
              {(selectedMemoryNote?.read_count ?? 0) > 0 && (
                <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
                  · Read {selectedMemoryNote!.read_count}× by agents
                </span>
              )}
            </div>
            <h2 className="text-[20px] font-semibold tracking-tight leading-snug select-text" style={{ color: "var(--ink)" }}>
              {displayTitle}
            </h2>
            <div className="text-[11px] font-mono select-text break-all" style={{ color: "var(--ink-3)" }}>
              {selectedPath}
            </div>
            {meta.evidence && (
              <div className="text-[11.5px] select-text pt-0.5" style={{ color: "var(--ink-2)" }}>
                <span className="font-medium" style={{ color: "var(--ink)" }}>Evidence: </span>
                {meta.evidence}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onTogglePin && (
              <button
                type="button"
                onClick={() => onTogglePin(selectedPath)}
                title={isPinned ? "Unpin note" : "Pin note"}
                className="h-7 px-2 rounded-md btn-ghost text-xs inline-flex items-center cursor-pointer"
                style={{ color: isPinned ? "var(--accent)" : "var(--ink-3)" }}
              >
                <Pin className="w-3.5 h-3.5" />
              </button>
            )}

            <LiquidGlassTrack
              orientation="horizontal"
              variant="pill"
              ariaLabel="Note display mode"
              value={compact && studioMode === "split" ? "edit" : studioMode}
              liveSelect
              onChange={(m) => {
                setConfirmDelete(false);
                setStudioMode(m);
              }}
              className="liquid-glass-track inline-flex p-0.5 rounded-full text-[11.5px]"
              itemClassName="h-6 px-2.5 rounded-full font-medium transition-colors"
              itemStyle={({ highlighted }) => ({
                color: highlighted ? "var(--accent)" : "var(--ink-2)",
              })}
              options={
                compact
                  ? [
                      { id: "read" as const, title: `Preview${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Read" },
                      { id: "edit" as const, title: `Edit${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Edit" },
                    ]
                  : [
                      { id: "read" as const, title: `Preview${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Read" },
                      { id: "edit" as const, title: `Edit${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Edit" },
                      { id: "split" as const, title: `Side by side${kb.compact("toggle_split") ? ` (${kb.compact("toggle_split")})` : ""}`, content: () => "Split" },
                    ]
              }
            />

            {isEditDirty ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setStudioMode("read");
                    setEditDraft(rawContent);
                  }}
                  className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer"
                >
                  Discard
                </button>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={handleSaveInlineEdit}
                  title={`Save note${kb.compact("save") ? ` (${kb.compact("save")})` : ""}`}
                  className="h-7 px-2.5 rounded-md btn-primary text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                >
                  <Save className="w-3 h-3" />
                  <span>{savingEdit ? "Saving…" : "Save"}</span>
                </button>
              </>
            ) : (
              canDeleteSelected && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete((v) => !v)}
                  title={`Delete note${kb.compact("delete_note") ? ` (${kb.compact("delete_note")})` : ""}`}
                  className="h-7 px-2 rounded-md btn-ghost text-xs inline-flex items-center cursor-pointer"
                  style={{ color: "var(--err)" }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )
            )}
          </div>
        </div>

        {noteTags.length > 0 && studioMode === "read" && (
          <div className="flex flex-wrap gap-1.5">
            {noteTags.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setViewMode("notes");
                  setFilterQuery(t);
                }}
                title={`Filter by #${t}`}
                className="px-2 py-0.5 rounded-full text-[11px] font-mono btn-subtle cursor-pointer"
                style={{ color: "var(--ink-2)" }}
              >
                #{t}
              </button>
            ))}
          </div>
        )}
      </div>

      {confirmDelete && canDeleteSelected && (
        <div
          className="px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{ backgroundColor: "var(--err-soft)", borderColor: "var(--hairline)" }}
        >
          <div className="min-w-0" style={{ color: "var(--err)" }}>
            Delete <span className="font-mono font-medium">{selectedPath.split("/").pop()}</span>? You can undo immediately or restore from Agents → Backups.
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
              className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              autoFocus
              disabled={deleting}
              onClick={handleConfirmDelete}
              className="h-7 px-3 rounded-md font-medium text-white cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: "var(--err-solid)" }}
            >
              {deleting ? "Deleting…" : "Delete note"}
            </button>
          </div>
        </div>
      )}

      {loadingNote ? (
        <div className="text-xs" style={{ color: "var(--ink-3)" }}>
          Loading note…
        </div>
      ) : loadError ? (
        <div
          className="rounded-xl border p-4 text-xs space-y-2"
          style={{
            backgroundColor: "var(--err-soft)",
            borderColor: "var(--hairline)",
            color: "var(--err)",
          }}
        >
          <div className="font-semibold">Unable to read note</div>
          <div className="font-mono break-words">{loadError}</div>
          <button
            type="button"
            onClick={() => void loadPathDirect(selectedPath)}
            className="h-7 px-3 rounded-md btn-subtle font-medium cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : (
        <MarkdownStudio
          value={editDraft}
          onChange={setEditDraft}
          mode={studioMode}
          nodes={allNodes}
          knownPaths={knownPaths}
          stripFrontmatter={false}
          previewContent={bodyWithoutDupH1}
          autoFocus={studioMode === "edit"}
          findDisabled={paletteOpen || showCreate || viewMode !== "notes"}
          initialFindQuery={loadingNote || Boolean(requestedPath) ? null : initialFindQuery}
          onConsumeInitialFindQuery={onConsumeInitialFindQuery}
          onOpenWikilink={handleOpenWikilink}
          onToggleCheckbox={handleToggleCheckbox}
        />
      )}

      {studioMode === "read" &&
        (backlinks.incoming.length > 0 ||
          backlinks.outgoing.length > 0 ||
          backlinks.supersedes.length > 0) && (
          <div className="pt-6 border-t space-y-4" style={{ borderColor: "var(--hairline)" }}>
            {renderBacklinkGroup("Linked from", backlinks.incoming, true)}
            {renderBacklinkGroup("Links to", backlinks.outgoing, false)}
            {renderBacklinkGroup("Supersedes", backlinks.supersedes, false)}
          </div>
        )}
    </>
  );

  const effectiveSlugPreview = slugTouched ? slug : slugifyTitle(title);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Top Bar */}
      <div
        className="px-10 pt-8 pb-3.5 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ borderColor: "var(--hairline)" }}
      >
        <h1 className="text-[20px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
          Memory
        </h1>

        <div className="flex items-center gap-2.5">
          <LiquidGlassTrack
            orientation="horizontal"
            variant="pill"
            ariaLabel="Memory view mode"
            title={`Toggle Notes / Graph${kb.compact("toggle_graph") ? ` (${kb.compact("toggle_graph")})` : ""}`}
            value={viewMode}
            liveSelect
            onChange={(nextMode) => {
              setViewMode(nextMode);
              if (nextMode === "graph") {
                setStudioMode((sm) => (sm === "split" ? "edit" : sm));
              }
            }}
            className="liquid-glass-track inline-flex p-0.5 rounded-full text-xs"
            itemClassName="h-7 px-3 rounded-full capitalize font-medium transition-colors"
            itemStyle={({ highlighted }) => ({
              color: highlighted ? "var(--accent)" : "var(--ink-2)",
            })}
            options={[
              { id: "notes", title: `Notes view${kb.compact("toggle_graph") ? ` (${kb.compact("toggle_graph")})` : ""}`, content: () => "Notes" },
              { id: "graph", title: `Graph view${kb.compact("toggle_graph") ? ` (${kb.compact("toggle_graph")})` : ""}`, content: () => "Graph" },
            ]}
          />

          <button
            onClick={() => setShowCreate(true)}
            title={`New memory note${kb.compact("new_item") ? ` (${kb.compact("new_item")})` : ""}`}
            className="h-8 px-3 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New note</span>
          </button>
        </div>
      </div>

      {/* Inline Unsaved Guard when switching notes */}
      {pendingNoteSwitch && (
        <div
          className="px-10 py-2.5 border-b flex items-center justify-between gap-3 text-xs shrink-0"
          style={{ backgroundColor: "var(--warn-soft)", borderColor: "var(--hairline)" }}
        >
          <span style={{ color: "var(--warn)" }}>
            You have unsaved edits in <span className="font-mono font-medium">{selectedPath}</span>.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPendingNoteSwitch(null)}
              className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                const target = pendingNoteSwitch;
                if (await handleSaveInlineEdit()) {
                  await loadPathDirect(target);
                }
              }}
              className="h-7 px-2.5 rounded-md btn-primary cursor-pointer"
            >
              Save &amp; switch
            </button>
            <button
              type="button"
              onClick={() => loadPathDirect(pendingNoteSwitch)}
              className="h-7 px-2.5 rounded-md cursor-pointer text-white"
              style={{ backgroundColor: "var(--err-solid)" }}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {viewMode === "notes" ? (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <aside
            className="glass-pane-list w-[280px] shrink-0 border-r flex flex-col overflow-hidden"
            style={{ borderColor: "var(--hairline)" }}
          >
            <div className="px-3 pt-2.5 pb-2 space-y-2 border-b" style={{ borderColor: "var(--hairline)" }}>
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: "var(--ink-3)" }}
                />
                <input
                  ref={filterInputRef}
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder={`Filter notes or #tags${kb.compact("filter") ? ` (${kb.compact("filter")})` : ""}`}
                  className="w-full h-7 pl-7 pr-6 rounded-md border text-[11.5px]"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
                {filterQuery && (
                  <button
                    type="button"
                    onClick={() => setFilterQuery("")}
                    className="p-0.5 absolute right-1.5 top-1/2 -translate-y-1/2 rounded btn-ghost cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-0.5 text-[11px]">
                {(
                  [
                    "all",
                    "decision",
                    "fact",
                    "lesson",
                    ...(hasJournals ? (["journal"] as const) : []),
                    ...(hasHypotheses ? (["hypothesis"] as const) : []),
                  ] as const
                ).map((t) => (
                  <button
                    key={t}
                    onClick={() => setFilterType(t)}
                    className="px-2 py-1 rounded-md capitalize cursor-pointer"
                    style={{
                      backgroundColor:
                        filterType === t
                          ? t === "hypothesis"
                            ? "var(--warn-soft)"
                            : "var(--accent-soft)"
                          : "transparent",
                      color:
                        filterType === t
                          ? t === "hypothesis"
                            ? "var(--warn)"
                            : "var(--accent)"
                          : "var(--ink-3)",
                      fontWeight: filterType === t ? 560 : 450,
                    }}
                  >
                    {t === "hypothesis" ? "Hypotheses" : t === "journal" ? "Journals" : t}
                  </button>
                ))}
              </div>

              {topTags.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {topTags.map((tag) => {
                    const active = filterQuery.toLowerCase().replace(/^#+/, "") === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setFilterQuery(active ? "" : tag)}
                        className="px-1.5 py-0.5 rounded font-mono text-[10.5px] cursor-pointer"
                        style={{
                          backgroundColor: active ? "var(--accent-soft)" : "var(--surface-subtle)",
                          color: active ? "var(--accent)" : "var(--ink-3)",
                        }}
                      >
                        #{tag}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
              {isNonMemorySelected && (
                <div className="mb-1 pb-1.5 border-b" style={{ borderColor: "var(--hairline)" }}>
                  <div className="px-3 py-1 text-[10.5px]" style={{ color: "var(--ink-3)" }}>
                    Opened note
                  </div>
                  <div
                    data-selected={true}
                    className="row-interactive w-full text-left px-3 py-2 rounded-lg"
                  >
                    <div className="text-[12.5px] font-medium truncate" style={{ color: "var(--accent)" }}>
                      {selectedPath.split("/").pop()}
                    </div>
                    <div className="text-[10.5px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                      {selectedPath}
                    </div>
                  </div>
                </div>
              )}

              {filteredNotes.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs" style={{ color: "var(--ink-3)" }}>
                  {filterQuery
                    ? `No notes match "${filterQuery}".`
                    : `No ${filterType === "all" ? "memory" : filterType} notes yet.`}
                </div>
              ) : (
                filteredNotes.map((n) => {
                  const sel = selectedPath === n.rel_path;
                  const pin = pinnedSet.has(n.rel_path);
                  return (
                    <button
                      key={n.rel_path}
                      onClick={() => loadPath(n.rel_path)}
                      data-selected={sel}
                      className="row-interactive w-full text-left px-3 py-2.5 rounded-lg cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        {pin && <Pin className="w-3 h-3 shrink-0" style={{ color: "var(--accent)" }} />}
                        <span
                          className={`text-[13px] font-medium truncate ${n.status === "superseded" ? "line-through opacity-60" : ""}`}
                          style={{ color: sel ? "var(--accent)" : "var(--ink)" }}
                        >
                          {n.title}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] flex items-center justify-between gap-2" style={{ color: "var(--ink-3)" }}>
                        <span className="inline-flex items-center gap-1.5 capitalize">
                          <span>{n.note_type}</span>
                          {n.note_type === "journal" && n.updated_by && (
                            <span className="normal-case opacity-80">· {n.updated_by}</span>
                          )}
                          {n.confidence === "hypothesis" && (
                            <span
                              className="px-1.5 py-0 rounded text-[10px] font-medium normal-case"
                              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                            >
                              Hypothesis
                            </span>
                          )}
                        </span>
                        <span className="tabular">{n.updated_at ? n.updated_at.slice(0, 10) : ""}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Editorial Reader / Markdown Studio */}
          <div className="glass-pane-detail flex-1 overflow-y-auto px-10 py-8">
            <div className={`${studioMode === "split" ? "max-w-none" : "max-w-[70ch]"} space-y-5`}>
              {selectedPath ? (
                renderNoteMetaAndLinks(false)
              ) : (
                <div className="text-xs" style={{ color: "var(--ink-3)" }}>
                  Select a memory note or click &ldquo;New note&rdquo; to create one.
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* Interactive Zoomable, Pannable, Filterable & Draggable Constellation Graph */
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <div className="glass-pane-list flex-1 relative select-none">
            {/* Top-left floating graph search & controls */}
            <div className="absolute top-3.5 left-4 z-10 flex flex-wrap items-center gap-1.5">
              <div className="relative">
                <Search
                  className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 z-10 pointer-events-none"
                  style={{ color: "var(--ink-3)" }}
                />
                <input
                  value={graphQuery}
                  onChange={(e) => setGraphQuery(e.target.value)}
                  placeholder="Highlight node…"
                  className="glass-pill h-7 w-40 pl-7 pr-6 rounded-full text-[11px]"
                  style={{ color: "var(--ink)" }}
                />
                {graphQuery && (
                  <button
                    type="button"
                    onClick={() => setGraphQuery("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 btn-ghost rounded-full cursor-pointer z-10"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={fitGraphToView}
                title="Fit graph to view"
                className="glass-pill h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                style={{ color: "var(--ink)" }}
              >
                <Maximize2 className="w-3 h-3" />
                <span>Fit</span>
              </button>
              {selectedPath && (
                <button
                  type="button"
                  onClick={centerOnSelected}
                  title="Center on selected note"
                  className="glass-pill h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  style={{ color: "var(--ink)" }}
                >
                  <Crosshair className="w-3 h-3" />
                  <span>Center</span>
                </button>
              )}
              {isGraphTransformed && (
                <button
                  type="button"
                  onClick={() => {
                    setVb(DEFAULT_VIEWBOX);
                    setDragOverrides({});
                  }}
                  className="glass-pill h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  style={{ color: "var(--ink)" }}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            <svg
              ref={svgRef}
              viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
              onMouseDown={handleGraphMouseDown}
              onMouseMove={handleGraphMouseMove}
              onMouseUp={handleGraphMouseUp}
              onMouseLeave={handleGraphMouseUp}
              className="w-full h-full cursor-grab active:cursor-grabbing"
            >
              <defs>
                <marker
                  id="arrow-supersedes"
                  viewBox="0 0 10 10"
                  refX="14"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="var(--warn)" />
                </marker>
              </defs>

              {visibleEdges.map((edge, idx) => {
                const s = positions.get(edge.source);
                const t = positions.get(edge.target);
                if (!s || !t) return null;
                const lit = edge.source === activeFocusId || edge.target === activeFocusId;
                const isSup = edge.kind === "supersedes";
                return (
                  <line
                    key={idx}
                    x1={s.x}
                    y1={s.y}
                    x2={t.x}
                    y2={t.y}
                    stroke={isSup ? "var(--warn)" : lit ? "var(--accent)" : "var(--hairline-strong)"}
                    strokeWidth={lit ? 1.8 : 1}
                    strokeOpacity={lit ? 0.9 : 0.45}
                    strokeDasharray={isSup ? "4 3" : undefined}
                    markerEnd={isSup ? "url(#arrow-supersedes)" : undefined}
                  />
                );
              })}

              {visibleNodes.map((node: GraphNode) => {
                const p = positions.get(node.id);
                if (!p) return null;
                const isSel = selectedPath === node.id;
                const isNeighbor = neighborIds.has(node.id);
                const isRoot = node.category === "root";
                const isSearchMatch = graphMatchSet ? graphMatchSet.has(node.id) : true;
                const showLabel =
                  isSel ||
                  hoveredNodeId === node.id ||
                  isRoot ||
                  isNeighbor ||
                  (graphMatchSet !== null && isSearchMatch);
                const r = isRoot ? 6.5 : isSel ? 7 : 4.8;
                const shortLabel = node.label.length > 26 ? `${node.label.slice(0, 24)}…` : node.label;
                const catColor = CATEGORY_COLORS[node.category] ?? "var(--ink-3)";

                return (
                  <g
                    key={node.id}
                    data-node="true"
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      nodeDragRef.current = { id: node.id, moved: false };
                    }}
                    onMouseEnter={() => setHoveredNodeId(node.id)}
                    onMouseLeave={() => setHoveredNodeId(null)}
                    className="cursor-pointer"
                  >
                    {isSel && (
                      <circle cx={p.x} cy={p.y} r={r + 5} fill="none" stroke="var(--accent)" strokeWidth="1.25" />
                    )}
                    <circle
                      cx={p.x}
                      cy={p.y}
                      r={r}
                      fill={isSel ? "var(--accent)" : catColor}
                      fillOpacity={
                        !isSearchMatch
                          ? 0.16
                          : node.status === "superseded"
                          ? 0.35
                          : isNeighbor || isRoot
                          ? 0.95
                          : 0.65
                      }
                    />
                    {showLabel && (
                      <text
                        x={p.x}
                        y={p.y + r + 13}
                        textAnchor="middle"
                        fill={isSel ? "var(--ink)" : "var(--ink-2)"}
                        fillOpacity={!isSearchMatch ? 0.25 : 1}
                        fontWeight={isSel ? 600 : 450}
                        fontSize="10"
                      >
                        {shortLabel}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            <div className="absolute bottom-4 left-5 text-[11px]" style={{ color: "var(--ink-3)" }}>
              Scroll to zoom · drag canvas to pan · drag any node to reposition
            </div>

            {/* Interactive Category Toggle Legend */}
            <div
              className="absolute bottom-4 right-4 px-2 py-1 rounded-lg border flex flex-wrap items-center gap-1 text-[10.5px]"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline)",
                color: "var(--ink-2)",
              }}
            >
              {ALL_GRAPH_CATEGORIES.map((cat) => {
                const active = visibleCategories.has(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setVisibleCategories((prev) => {
                        const next = new Set(prev);
                        if (next.has(cat)) next.delete(cat);
                        else next.add(cat);
                        return next;
                      });
                    }}
                    className="px-1.5 py-0.5 rounded inline-flex items-center gap-1 capitalize cursor-pointer transition-opacity"
                    style={{
                      opacity: active ? 1 : 0.38,
                      backgroundColor: active ? "var(--surface-subtle)" : "transparent",
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: CATEGORY_COLORS[cat] }}
                    />
                    <span>{cat}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <aside
            className="glass-pane-detail w-[380px] shrink-0 border-l overflow-y-auto px-6 py-7 space-y-4"
            style={{ borderColor: "var(--hairline)" }}
          >
            {selectedPath ? (
              renderNoteMetaAndLinks(true)
            ) : (
              <div className="text-xs" style={{ color: "var(--ink-3)" }}>
                Click a node to inspect it.
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Frictionless New Memory Note Modal (Title-first with auto-derived slug) */}
      {showCreate && (
        <div
          data-modal="true"
          onClick={() => {
            if (!creating) setShowCreate(false);
          }}
          className="glass-modal-veil fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel glass-bevel w-full max-w-lg rounded-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ borderColor: "var(--hairline)" }}>
              <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>New memory note</h3>
              <button
                type="button"
                aria-label="Close"
                disabled={creating}
                onClick={() => setShowCreate(false)}
                className="p-1 rounded btn-ghost cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateMemory} className="p-5 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Type</label>
                  <select
                    value={noteType}
                    onChange={(e) => {
                      const next = e.target.value as "decision" | "fact" | "lesson";
                      setNoteType(next);
                      if (!tagsTouched) setTags(next);
                    }}
                    className="w-full h-8 px-2 rounded-md border"
                    style={inputStyle}
                  >
                    <option value="decision">Decision</option>
                    <option value="fact">Fact</option>
                    <option value="lesson">Lesson</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Title</label>
                  <input
                    autoFocus
                    required
                    value={title}
                    onChange={(e) => {
                      const next = e.target.value;
                      setTitle(next);
                      if (!slugTouched) setSlug(slugifyTitle(next));
                    }}
                    placeholder="Short clear title"
                    className="w-full h-8 px-2.5 rounded-md border"
                    style={inputStyle}
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 text-[11px]" style={{ color: "var(--ink-3)" }}>
                <span className="shrink-0 font-mono">
                  02_memory/{noteType}s/
                </span>
                <input
                  value={effectiveSlugPreview}
                  onChange={(e) => {
                    setSlug(e.target.value);
                    setSlugTouched(true);
                  }}
                  placeholder="auto-generated-slug"
                  className="flex-1 h-6 px-2 rounded border font-mono text-[11px]"
                  style={inputStyle}
                />
                <span className="shrink-0 font-mono">.md</span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Tags</label>
                  <input
                    value={tags}
                    onChange={(e) => {
                      setTags(e.target.value);
                      setTagsTouched(true);
                    }}
                    className="w-full h-8 px-2.5 rounded-md border font-mono"
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Supersedes (optional)</label>
                  <select value={supersedesId} onChange={(e) => setSupersedesId(e.target.value)} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                    <option value="">None</option>
                    {activeNotesForSupersede.map((n) => (
                      <option key={n.rel_path} value={n.id || n.rel_path}>
                        {n.id ? `${n.id} (${n.title})` : n.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Verification</label>
                  <select
                    value={confidence}
                    onChange={(e) => setConfidence(e.target.value as "" | "confirmed" | "hypothesis")}
                    className="w-full h-8 px-2 rounded-md border"
                    style={inputStyle}
                  >
                    <option value="">Standard note</option>
                    <option value="confirmed">Confirmed rule / fact</option>
                    <option value="hypothesis">Unverified hypothesis</option>
                  </select>
                </div>
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Evidence (optional)</label>
                  <input
                    value={evidence}
                    onChange={(e) => setEvidence(e.target.value)}
                    placeholder="Test, commit SHA, or [[source]]"
                    className="w-full h-8 px-2.5 rounded-md border"
                    style={inputStyle}
                  />
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Body (Markdown supported)</label>
                <textarea
                  required
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={5}
                  placeholder="Context, key facts, and [[note-links]] to related notes…"
                  className="w-full p-2.5 rounded-md border font-mono"
                  style={inputStyle}
                />
              </div>
              <div className="pt-2 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
                <button type="button" disabled={creating} onClick={() => setShowCreate(false)} className="h-8 px-3 rounded-md btn-subtle cursor-pointer">Cancel</button>
                <button type="submit" disabled={creating || !effectiveSlugPreview} className="h-8 px-4 rounded-md btn-primary font-medium cursor-pointer disabled:opacity-50">
                  {creating ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
