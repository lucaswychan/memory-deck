import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  Copy,
  Globe,
  Pin,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, ToastAction } from "../types";
import { resolveWikilinkPath, splitFrontmatter } from "./MarkdownView";
import { MarkdownStudio, type StudioMode } from "./MarkdownStudio";
import { LiquidGlassTrack } from "./LiquidGlassTrack";
import { extractNoteTitle, slugifyTitle, toggleMarkdownCheckboxAtLine } from "../utils/slugify";
import { matchesBinding, useKeybindings } from "../utils/keybindings";

interface SourcesViewProps {
  snapshot: DashboardSnapshot;
  requestedPath?: string | null;
  onConsumeRequestedPath?: () => void;
  initialFindQuery?: string | null;
  onConsumeInitialFindQuery?: () => void;
  requestedCreateSource?: boolean;
  onConsumeCreateSource?: () => void;
  paletteOpen?: boolean;
  vaultRevision?: number;
  lastChangedPaths?: string[];
  onTogglePin?: (relPath: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenVaultPath?: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, action?: ToastAction) => void;
}

export function SourcesView({
  snapshot,
  requestedPath,
  onConsumeRequestedPath,
  initialFindQuery,
  onConsumeInitialFindQuery,
  requestedCreateSource,
  onConsumeCreateSource,
  paletteOpen = false,
  vaultRevision = 0,
  lastChangedPaths = [],
  onTogglePin,
  onDirtyChange,
  onOpenVaultPath,
  onRefresh,
  onNotify,
}: SourcesViewProps) {
  const kb = useKeybindings();
  const [filterQuery, setFilterQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string>("all");
  const [selectedPath, setSelectedPath] = useState<string>(
    requestedPath ?? snapshot.sources[0]?.rel_path ?? ""
  );
  const [rawContent, setRawContent] = useState<string>("");
  const [loadingNote, setLoadingNote] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [studioMode, setStudioMode] = useState<StudioMode>("read");
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [diskChangedNotice, setDiskChangedNotice] = useState<string | null>(null);
  const [dragHover, setDragHover] = useState(false);
  const lastSelfSaveRef = useRef<number>(0);

  // Create source modal state (Title-first + URL metadata fetch + auto-derived slug!)
  const [showCreate, setShowCreate] = useState(false);
  const [sourceUrl, setSourceUrl] = useState("");
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [tags, setTags] = useState("paper");
  const [body, setBody] = useState("");
  const [creating, setCreating] = useState(false);

  const filterInputRef = useRef<HTMLInputElement>(null);
  const reqIdRef = useRef(0);

  const isEditing = studioMode !== "read";
  const isEditDirty = Boolean(selectedPath) && editDraft !== rawContent;
  const canDeleteSelected =
    Boolean(selectedPath) && selectedPath.startsWith("06_sources/") && selectedPath.endsWith(".md");
  const pinnedSet = useMemo(
    () => new Set(snapshot.config.pinned_paths ?? []),
    [snapshot.config.pinned_paths]
  );

  useEffect(() => {
    onDirtyChange?.(isEditDirty);
    return () => onDirtyChange?.(false);
  }, [isEditDirty, onDirtyChange]);

  const knownPaths = useMemo(
    () => snapshot.knowledge_graph.nodes.map((n) => n.rel_path),
    [snapshot.knowledge_graph.nodes]
  );

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of snapshot.sources) {
      for (const t of s.tags) {
        const clean = t.trim().toLowerCase();
        if (!clean || clean === "source") continue;
        counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([tag]) => tag);
  }, [snapshot.sources]);

  const filteredSources = useMemo(() => {
    const q = filterQuery.trim().toLowerCase().replace(/^#+/, "");
    const list = snapshot.sources.filter((s) => {
      if (activeTag !== "all" && !s.tags.some((t) => t.toLowerCase() === activeTag)) {
        return false;
      }
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.rel_path.toLowerCase().includes(q) ||
        s.snippet.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
    return [...list].sort((a, b) => {
      const pa = pinnedSet.has(a.rel_path) ? 0 : 1;
      const pb = pinnedSet.has(b.rel_path) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return (b.updated_at || "").localeCompare(a.updated_at || "");
    });
  }, [snapshot.sources, activeTag, filterQuery, pinnedSet]);

  const loadPathDirect = useCallback(async (relPath: string) => {
    if (!relPath) return;
    const id = ++reqIdRef.current;
    setSelectedPath(relPath);
    setStudioMode("read");
    setConfirmDelete(false);
    setPendingSwitch(null);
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
        setPendingSwitch(relPath);
        return;
      }
      await loadPathDirect(relPath);
    },
    [selectedPath, isEditDirty, loadPathDirect]
  );

  useEffect(() => {
    if (selectedPath) {
      void loadPathDirect(selectedPath);
    } else if (snapshot.sources[0]) {
      void loadPathDirect(snapshot.sources[0].rel_path);
    }
  }, []);

  useEffect(() => {
    if (requestedPath) {
      void loadPath(requestedPath);
      onConsumeRequestedPath?.();
    }
  }, [requestedPath, loadPath, onConsumeRequestedPath]);

  useEffect(() => {
    if (requestedCreateSource) {
      setShowCreate(true);
      onConsumeCreateSource?.();
    }
  }, [requestedCreateSource, onConsumeCreateSource]);

  // Real-time external reload when an AI agent writes or appends to the open source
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
      onNotify(`Could not save source: ${String(e)}`);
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
    const curIdx = filteredSources.findIndex((s) => s.rel_path === deletedPath);
    const nextPath =
      curIdx >= 0
        ? filteredSources[curIdx + 1]?.rel_path ?? filteredSources[curIdx - 1]?.rel_path ?? ""
        : filteredSources.find((s) => s.rel_path !== deletedPath)?.rel_path ?? "";
    setDeleting(true);
    try {
      const backupId = await api.deleteVaultFile(deletedPath);
      setConfirmDelete(false);
      setStudioMode("read");
      setPendingSwitch(null);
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
      onNotify(`Could not delete source: ${String(e)}`);
    } finally {
      setDeleting(false);
    }
  }, [selectedPath, canDeleteSelected, deleting, filteredSources, onRefresh, loadPathDirect, onNotify]);

  useEffect(() => {
    if (paletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (matchesBinding(e, "filter") && !showCreate) {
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
      if (matchesBinding(e, "toggle_split") && selectedPath && !showCreate) {
        e.preventDefault();
        setConfirmDelete(false);
        setStudioMode((m) => (m === "split" ? "read" : "split"));
        return;
      }
      if (matchesBinding(e, "toggle_preview") && selectedPath && !showCreate) {
        e.preventDefault();
        setConfirmDelete(false);
        setStudioMode((m) => (m === "read" ? "edit" : "read"));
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
        const activeTagEl = (el?.tagName ?? "").toLowerCase();
        if (activeTagEl === "input" || activeTagEl === "textarea" || activeTagEl === "select" || el?.isContentEditable) {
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
        } else if (pendingSwitch) {
          e.preventDefault();
          setPendingSwitch(null);
        } else if (isEditing) {
          e.preventDefault();
          setStudioMode("read");
        }
        return;
      }
      if (!showCreate && !isEditing && !confirmDelete && (e.key === "ArrowDown" || e.key === "ArrowUp") && filteredSources.length > 0) {
        const activeTagEl = (document.activeElement?.tagName ?? "").toLowerCase();
        if (activeTagEl === "input" || activeTagEl === "textarea" || activeTagEl === "select") return;
        e.preventDefault();
        const curIdx = filteredSources.findIndex((s) => s.rel_path === selectedPath);
        const nextIdx =
          e.key === "ArrowDown"
            ? curIdx < 0
              ? 0
              : Math.min(filteredSources.length - 1, curIdx + 1)
            : curIdx <= 0
            ? 0
            : curIdx - 1;
        const target = filteredSources[nextIdx];
        if (target && target.rel_path !== selectedPath) {
          void loadPath(target.rel_path);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    paletteOpen,
    showCreate,
    creating,
    confirmDelete,
    deleting,
    pendingSwitch,
    isEditing,
    isEditDirty,
    canDeleteSelected,
    filteredSources,
    selectedPath,
    loadPath,
    handleSaveInlineEdit,
  ]);

  const activeContent = isEditDirty ? editDraft : rawContent;
  const { meta, tags: noteTags } = useMemo(() => splitFrontmatter(activeContent), [activeContent]);
  const { title: displayTitle, bodyWithoutDupH1 } = useMemo(
    () => extractNoteTitle(activeContent, selectedPath),
    [activeContent, selectedPath]
  );

  const backlinks = useMemo(() => {
    const incoming: string[] = [];
    const outgoing: string[] = [];
    for (const e of snapshot.knowledge_graph.edges) {
      if (e.source === selectedPath) outgoing.push(e.target);
      else if (e.target === selectedPath) incoming.push(e.source);
    }
    return { incoming, outgoing };
  }, [snapshot.knowledge_graph.edges, selectedPath]);

  const handleOpenWikilink = useCallback(
    (target: string) => {
      const resolved = resolveWikilinkPath(target, knownPaths);
      if (resolved) {
        if (resolved.startsWith("06_sources/")) {
          void loadPath(resolved);
        } else if (onOpenVaultPath) {
          onOpenVaultPath(resolved);
        }
      } else {
        onNotify(`Linked note not found: ${target}`);
      }
    },
    [knownPaths, loadPath, onOpenVaultPath, onNotify]
  );

  const handleCopyCitation = async () => {
    if (!selectedPath) return;
    const wikilink = `[[${selectedPath.replace(/\.md$/, "")}]]`;
    try {
      await navigator.clipboard.writeText(wikilink);
      onNotify(`Copied citation ${wikilink}`);
    } catch {
      onNotify("Could not copy citation");
    }
  };

  const handleCopyIngestPrompt = async () => {
    const prompt =
      "Organize the attached or pasted source into my MemoryDeck reference library (06_sources/) using the memorydeck-source-ingest skill. Use MemoryDeck MCP tools only (memorydeck_find to check related notes/duplicates, memorydeck_read for bounded excerpts, and memorydeck_write(kind=\"source\") to save—never rely on local disk paths), connect related notes with [[note-links]], and never fabricate missing details.";
    try {
      await navigator.clipboard.writeText(prompt);
      onNotify("Copied agent ingest prompt to clipboard");
    } catch {
      onNotify("Could not copy prompt");
    }
  };

  const handleFetchUrlMeta = async () => {
    if (!sourceUrl.trim() || fetchingUrl) return;
    setFetchingUrl(true);
    try {
      const info = await api.fetchUrlMetadata(sourceUrl.trim());
      setTitle(info.title);
      if (!slugTouched) setSlug(info.suggested_slug);
      const urlLine = `> Source: [${info.title}](${info.url})\n\n`;
      const descBlock = info.description ? `## TL;DR\n${info.description}\n\n` : "## TL;DR\n\n";
      const template = `${urlLine}${descBlock}## Key Takeaways\n- \n\n## Related Notes\n- \n`;
      if (!body.trim()) {
        setBody(template);
      }
      onNotify("Fetched page metadata");
    } catch (err) {
      onNotify(String(err));
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleDropFile = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragHover(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!/\.(md|markdown|txt)$/i.test(file.name)) {
      onNotify("Drop a .md or .txt file to import into Sources");
      return;
    }
    try {
      const text = await file.text();
      const baseName = file.name.replace(/\.(md|markdown|txt)$/i, "");
      const parsed = extractNoteTitle(text, file.name);
      setTitle(parsed.title || baseName);
      setSlug(slugifyTitle(baseName));
      setSlugTouched(false);
      setBody(parsed.bodyWithoutDupH1 || text);
      setSourceUrl("");
      setShowCreate(true);
      onNotify(`Loaded ${file.name} into source editor`);
    } catch (err) {
      onNotify(`Could not read dropped file: ${String(err)}`);
    }
  };

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalSlug = (slugTouched ? slug : slugifyTitle(title)).trim();
    if (!finalSlug || !title.trim() || !body.trim()) return;
    setCreating(true);
    try {
      const trimmedUrl = sourceUrl.trim();
      const bodyWithUrl =
        trimmedUrl && !body.includes(trimmedUrl)
          ? `> Source: ${trimmedUrl}\n\n${body.trim()}`
          : body.trim();
      const rel = await api.writeMemoryNote({
        noteType: "source",
        slug: finalSlug,
        title: title.trim(),
        body: bodyWithUrl,
        agentId: "memorydeck",
        tags: tags
          .split(",")
          .map((t) => t.trim().replace(/^#+/, ""))
          .filter(Boolean),
        supersedesId: null,
      });
      setSlug("");
      setSlugTouched(false);
      setTitle("");
      setSourceUrl("");
      setBody("");
      setTags("paper");
      setShowCreate(false);
      await onRefresh();
      await loadPathDirect(rel);
      onNotify(`Saved ${rel}`);
    } catch (err) {
      onNotify(`Could not save source: ${String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const inputStyle = {
    backgroundColor: "var(--surface-subtle)",
    borderColor: "var(--hairline)",
    color: "var(--ink)",
  };

  const effectiveSlugPreview = slugTouched ? slug : slugifyTitle(title);
  const isPinned = pinnedSet.has(selectedPath);

  return (
    <div
      className="h-full flex flex-col overflow-hidden relative"
      onDragOver={(e) => {
        e.preventDefault();
        setDragHover(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragHover(false);
      }}
      onDrop={handleDropFile}
    >
      {dragHover && (
        <div
          className="fixed inset-0 z-40 pointer-events-none flex items-center justify-center"
          style={{ backgroundColor: "var(--accent-soft)" }}
        >
          <div
            className="px-6 py-4 rounded-xl border text-sm font-medium flex items-center gap-2.5"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--accent)",
              color: "var(--accent)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <Upload className="w-4 h-4" />
            <span>Drop Markdown or text file to add to 06_sources/</span>
          </div>
        </div>
      )}

      {/* Top Bar */}
      <div
        className="px-10 pt-8 pb-3.5 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ borderColor: "var(--hairline)" }}
      >
        <div className="flex items-baseline gap-3">
          <h1 className="text-[20px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
            Sources
          </h1>
          <span className="text-xs font-mono" style={{ color: "var(--ink-3)" }}>
            06_sources/
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopyIngestPrompt}
            title="Copy prompt for Claude, Codex, or Gemini to organize any paper or article into 06_sources/"
            className="h-8 px-2.5 rounded-lg text-xs font-medium btn-subtle inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
            <span>Copy ingest prompt</span>
          </button>
          <button
            onClick={() => setShowCreate(true)}
            title={`New reference source${kb.compact("new_item") ? ` (${kb.compact("new_item")})` : ""}`}
            className="h-8 px-3 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New source</span>
          </button>
        </div>
      </div>

      {/* Inline Unsaved Guard */}
      {pendingSwitch && (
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
              onClick={() => setPendingSwitch(null)}
              className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                const target = pendingSwitch;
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
              onClick={() => loadPathDirect(pendingSwitch)}
              className="h-7 px-2.5 rounded-md cursor-pointer text-white"
              style={{ backgroundColor: "var(--err-solid)" }}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* Two-Column Editorial Reference Library */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <aside
          className="glass-pane-list w-[288px] shrink-0 border-r flex flex-col overflow-hidden"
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
                placeholder={`Filter sources or #tags${kb.compact("filter") ? ` (${kb.compact("filter")})` : ""}`}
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

            {allTags.length > 0 && (
              <div className="flex flex-wrap gap-1 text-[11px]">
                <button
                  onClick={() => setActiveTag("all")}
                  className="px-2 py-0.5 rounded-md cursor-pointer"
                  style={{
                    backgroundColor: activeTag === "all" ? "var(--accent-soft)" : "transparent",
                    color: activeTag === "all" ? "var(--accent)" : "var(--ink-3)",
                    fontWeight: activeTag === "all" ? 560 : 450,
                  }}
                >
                  All
                </button>
                {allTags.map((t) => (
                  <button
                    key={t}
                    onClick={() => setActiveTag(t)}
                    className="px-2 py-0.5 rounded-md font-mono cursor-pointer"
                    style={{
                      backgroundColor: activeTag === t ? "var(--accent-soft)" : "transparent",
                      color: activeTag === t ? "var(--accent)" : "var(--ink-3)",
                      fontWeight: activeTag === t ? 560 : 450,
                    }}
                  >
                    #{t}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
            {filteredSources.length === 0 ? (
              <div className="px-4 py-10 text-center space-y-2 text-xs" style={{ color: "var(--ink-3)" }}>
                <BookMarked className="w-5 h-5 mx-auto opacity-50" />
                <div>
                  {filterQuery || activeTag !== "all"
                    ? "No matching reference sources."
                    : "Drop any .md/.txt file here, paste a URL in New source, or use the memorydeck-source-ingest skill."}
                </div>
              </div>
            ) : (
              filteredSources.map((s) => {
                const sel = selectedPath === s.rel_path;
                const pin = pinnedSet.has(s.rel_path);
                return (
                  <button
                    key={s.rel_path}
                    onClick={() => loadPath(s.rel_path)}
                    data-selected={sel}
                    className="row-interactive w-full text-left px-3 py-2.5 rounded-lg cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      {pin && <Pin className="w-3 h-3 shrink-0" style={{ color: "var(--accent)" }} />}
                      <span
                        className={`text-[13px] font-medium truncate ${s.status === "superseded" ? "line-through opacity-60" : ""}`}
                        style={{ color: sel ? "var(--accent)" : "var(--ink)" }}
                      >
                        {s.title}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] flex items-center justify-between gap-2" style={{ color: "var(--ink-3)" }}>
                      <span className="truncate font-mono">
                        {s.tags
                          .slice(0, 2)
                          .map((t) => `#${t}`)
                          .join(" ")}
                      </span>
                      <span className="tabular shrink-0">{s.updated_at ? s.updated_at.slice(0, 10) : ""}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Source Reference Reader / Studio */}
        <div className="glass-pane-detail flex-1 overflow-y-auto px-10 py-8">
          <div className={`${studioMode === "split" ? "max-w-none" : "max-w-[70ch]"} space-y-5`}>
            {selectedPath ? (
              <>
                {diskChangedNotice !== null && (
                  <div
                    className="px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs"
                    style={{ backgroundColor: "var(--accent-soft)", borderColor: "var(--hairline)" }}
                  >
                    <span style={{ color: "var(--accent)" }}>
                      Source updated on disk while editing.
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
                          onNotify("Reloaded source from disk");
                        }}
                        className="h-7 px-2.5 rounded-md btn-primary cursor-pointer"
                      >
                        Reload
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-2.5 pb-4 border-b" style={{ borderColor: "var(--hairline)" }}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="px-2 py-0.5 rounded-full text-[10.5px] font-medium"
                          style={{ backgroundColor: "var(--accent-sources-soft)", color: "var(--accent-sources)" }}
                        >
                          Source
                        </span>
                        {meta.updated_at && (
                          <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
                            {meta.updated_at.slice(0, 10)}
                          </span>
                        )}
                        {meta.updated_by && (
                          <span className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                            organized by {meta.updated_by}
                          </span>
                        )}
                      </div>
                      <h2 className="text-[20px] font-semibold tracking-tight leading-snug select-text" style={{ color: "var(--ink)" }}>
                        {displayTitle}
                      </h2>
                      <div className="text-[11px] font-mono select-text break-all" style={{ color: "var(--ink-3)" }}>
                        {selectedPath}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {onTogglePin && (
                        <button
                          type="button"
                          onClick={() => onTogglePin(selectedPath)}
                          title={isPinned ? "Unpin source" : "Pin source"}
                          className="h-7 px-2 rounded-md btn-ghost text-xs inline-flex items-center cursor-pointer"
                          style={{ color: isPinned ? "var(--accent)" : "var(--ink-3)" }}
                        >
                          <Pin className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {!isEditing && !isEditDirty && (
                        <button
                          type="button"
                          onClick={handleCopyCitation}
                          title="Copy [[wikilink]] citation for future R&D"
                          className="h-7 px-2.5 rounded-md btn-subtle text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          <span>Cite</span>
                        </button>
                      )}

                      <LiquidGlassTrack
                        orientation="horizontal"
                        variant="pill"
                        ariaLabel="Source display mode"
                        value={studioMode}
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
                        options={[
                          { id: "read", title: `Preview${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Read" },
                          { id: "edit", title: `Edit${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Edit" },
                          { id: "split", title: `Side by side${kb.compact("toggle_split") ? ` (${kb.compact("toggle_split")})` : ""}`, content: () => "Split" },
                        ]}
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
                            title={`Save source${kb.compact("save") ? ` (${kb.compact("save")})` : ""}`}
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
                            title={`Delete source${kb.compact("delete_note") ? ` (${kb.compact("delete_note")})` : ""}`}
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
                          onClick={() => setFilterQuery(t)}
                          title={`Filter sources by #${t}`}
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
                        {deleting ? "Deleting…" : "Delete source"}
                      </button>
                    </div>
                  </div>
                )}

                {loadingNote ? (
                  <div className="text-xs" style={{ color: "var(--ink-3)" }}>
                    Loading source…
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
                    <div className="font-semibold">Unable to read source</div>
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
                    nodes={snapshot.knowledge_graph.nodes}
                    knownPaths={knownPaths}
                    stripFrontmatter={false}
                    previewContent={bodyWithoutDupH1}
                    autoFocus={studioMode === "edit"}
                    findDisabled={paletteOpen || showCreate}
                    initialFindQuery={loadingNote || Boolean(requestedPath) ? null : initialFindQuery}
                    onConsumeInitialFindQuery={onConsumeInitialFindQuery}
                    onOpenWikilink={handleOpenWikilink}
                    onToggleCheckbox={handleToggleCheckbox}
                  />
                )}

                {studioMode === "read" && (backlinks.incoming.length > 0 || backlinks.outgoing.length > 0) && (
                  <div className="pt-6 border-t space-y-4" style={{ borderColor: "var(--hairline)" }}>
                    {backlinks.incoming.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                          Cited by ({backlinks.incoming.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {backlinks.incoming.map((otherId) => {
                            const otherNode = snapshot.knowledge_graph.nodes.find((n) => n.id === otherId);
                            return (
                              <button
                                key={`in-${otherId}`}
                                onClick={() => handleOpenWikilink(otherId)}
                                className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer"
                                style={{ color: "var(--accent)" }}
                              >
                                {otherNode?.label ?? otherId.split("/").pop()?.replace(/\.md$/i, "")}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {backlinks.outgoing.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
                          Links to ({backlinks.outgoing.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {backlinks.outgoing.map((otherId) => {
                            const otherNode = snapshot.knowledge_graph.nodes.find((n) => n.id === otherId);
                            return (
                              <button
                                key={`out-${otherId}`}
                                onClick={() => handleOpenWikilink(otherId)}
                                className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer"
                                style={{ color: "var(--ink-2)" }}
                              >
                                {otherNode?.label ?? otherId.split("/").pop()?.replace(/\.md$/i, "")}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="py-12 space-y-2 text-xs" style={{ color: "var(--ink-3)" }}>
                <div className="text-sm font-medium" style={{ color: "var(--ink)" }}>
                  Your research &amp; reference library
                </div>
                <p className="max-w-[54ch] leading-relaxed">
                  Organized papers, research reports, blog posts, and docs live here in{" "}
                  <span className="font-mono">06_sources/</span>, kept separate from distilled agent memory in{" "}
                  <span className="font-mono">02_memory/</span> so future R&amp;D can cite them cleanly. Drop a Markdown or text file anywhere here, or click New source to paste a URL.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Frictionless New Reference Source Modal (URL fetch + Title-first auto-slug) */}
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
              <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                New reference source
              </h3>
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
            <form onSubmit={handleCreateSource} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                  Source URL (optional)
                </label>
                <div className="flex gap-2">
                  <input
                    autoFocus
                    value={sourceUrl}
                    onChange={(e) => setSourceUrl(e.target.value)}
                    placeholder="https://arxiv.org/abs/1706.03762"
                    className="flex-1 h-8 px-2.5 rounded-md border font-mono text-[11.5px]"
                    style={inputStyle}
                  />
                  <button
                    type="button"
                    disabled={!sourceUrl.trim() || fetchingUrl}
                    onClick={handleFetchUrlMeta}
                    className="h-8 px-2.5 rounded-md btn-subtle inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>{fetchingUrl ? "Fetching…" : "Fetch info"}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                    Title
                  </label>
                  <input
                    value={title}
                    onChange={(e) => {
                      const next = e.target.value;
                      setTitle(next);
                      if (!slugTouched) setSlug(slugifyTitle(next));
                    }}
                    placeholder="Paper, report, or article title"
                    required
                    className="w-full h-8 px-2.5 rounded-md border"
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                    Tags
                  </label>
                  <input
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder="paper, llm"
                    className="w-full h-8 px-2.5 rounded-md border font-mono"
                    style={inputStyle}
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 text-[11px]" style={{ color: "var(--ink-3)" }}>
                <span className="shrink-0 font-mono">06_sources/</span>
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

              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                  Structured notes (Markdown)
                </label>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={6}
                  placeholder="## TL;DR&#10;...&#10;&#10;## Key Takeaways&#10;- ..."
                  required
                  className="w-full p-2.5 rounded-md border font-mono"
                  style={inputStyle}
                />
              </div>
              <div className="pt-2 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setShowCreate(false)}
                  className="h-8 px-3 rounded-md btn-subtle cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating || !effectiveSlugPreview}
                  className="h-8 px-4 rounded-md btn-primary font-medium cursor-pointer disabled:opacity-50"
                >
                  {creating ? "Saving…" : "Save to 06_sources"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
