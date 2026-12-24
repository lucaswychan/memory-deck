import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookMarked, Copy, Eye, Pencil, Plus, Save, Search, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";
import { MarkdownView, resolveWikilinkPath, splitFrontmatter } from "./MarkdownView";

interface SourcesViewProps {
  snapshot: DashboardSnapshot;
  requestedPath?: string | null;
  onConsumeRequestedPath?: () => void;
  createSourceSignal?: number;
  paletteOpen?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenVaultPath?: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function SourcesView({
  snapshot,
  requestedPath,
  onConsumeRequestedPath,
  createSourceSignal,
  paletteOpen = false,
  onDirtyChange,
  onOpenVaultPath,
  onRefresh,
  onNotify,
}: SourcesViewProps) {
  const [filterQuery, setFilterQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string>("all");
  const [selectedPath, setSelectedPath] = useState<string>(
    requestedPath ?? snapshot.sources[0]?.rel_path ?? ""
  );
  const [rawContent, setRawContent] = useState<string>("");
  const [loadingNote, setLoadingNote] = useState(false);

  const [editingNote, setEditingNote] = useState(false);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("paper");
  const [body, setBody] = useState("");
  const [creating, setCreating] = useState(false);

  const filterInputRef = useRef<HTMLInputElement>(null);
  const reqIdRef = useRef(0);

  const isEditDirty = Boolean(selectedPath) && editDraft !== rawContent;
  const canDeleteSelected = Boolean(selectedPath) && selectedPath.startsWith("06_sources/") && selectedPath.endsWith(".md");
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
    const q = filterQuery.trim().toLowerCase();
    return snapshot.sources.filter((s) => {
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
  }, [snapshot.sources, activeTag, filterQuery]);

  const loadPathDirect = useCallback(async (relPath: string) => {
    if (!relPath) return;
    const id = ++reqIdRef.current;
    setSelectedPath(relPath);
    setEditingNote(false);
    setConfirmDelete(false);
    setPendingSwitch(null);
    setLoadingNote(true);
    try {
      const txt = await api.readVaultFile(relPath);
      if (reqIdRef.current === id) {
        setRawContent(txt);
        setEditDraft(txt);
      }
    } catch (e) {
      if (reqIdRef.current === id) setRawContent(`Could not read ${relPath}: ${String(e)}`);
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
    if (createSourceSignal && createSourceSignal > 0) {
      setShowCreate(true);
    }
  }, [createSourceSignal]);

  const handleSaveInlineEdit = useCallback(async (): Promise<boolean> => {
    if (!selectedPath || savingEdit) return false;
    setSavingEdit(true);
    try {
      await api.writeVaultFile(selectedPath, editDraft);
      setRawContent(editDraft);
      setEditingNote(false);
      await onRefresh();
      onNotify(`Saved ${selectedPath}`);
      return true;
    } catch (e) {
      onNotify(`Could not save source: ${String(e)}`);
      return false;
    } finally {
      setSavingEdit(false);
    }
  }, [selectedPath, editDraft, savingEdit, onRefresh, onNotify]);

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
      await api.deleteVaultFile(deletedPath);
      setConfirmDelete(false);
      setEditingNote(false);
      setPendingSwitch(null);
      setRawContent("");
      setEditDraft("");
      await onRefresh();
      if (nextPath) {
        await loadPathDirect(nextPath);
      } else {
        setSelectedPath("");
      }
      onNotify(`Deleted ${deletedPath} (backup saved)`);
    } catch (e) {
      onNotify(`Could not delete source: ${String(e)}`);
    } finally {
      setDeleting(false);
    }
  }, [selectedPath, canDeleteSelected, deleting, filteredSources, onRefresh, loadPathDirect, onNotify]);

  useEffect(() => {
    if (paletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && key === "f" && !showCreate) {
        e.preventDefault();
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "s" && (editingNote || isEditDirty) && !showCreate) {
        e.preventDefault();
        void handleSaveInlineEdit();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && key === "v" && selectedPath && !showCreate) {
        e.preventDefault();
        setConfirmDelete(false);
        setEditingNote((prev) => !prev);
        return;
      }
      if (
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        e.key === "Backspace" &&
        !showCreate &&
        !editingNote &&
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
        } else if (editingNote) {
          e.preventDefault();
          setEditingNote(false);
        }
        return;
      }
      if (!showCreate && !editingNote && !confirmDelete && (e.key === "ArrowDown" || e.key === "ArrowUp") && filteredSources.length > 0) {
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
    editingNote,
    isEditDirty,
    canDeleteSelected,
    filteredSources,
    selectedPath,
    loadPath,
    handleSaveInlineEdit,
  ]);

  const { meta, tags: noteTags, body: cleanBody } = useMemo(
    () => splitFrontmatter(isEditDirty ? editDraft : rawContent),
    [isEditDirty, editDraft, rawContent]
  );

  const connectedEdges = useMemo(
    () =>
      snapshot.knowledge_graph.edges.filter(
        (e) => e.source === selectedPath || e.target === selectedPath
      ),
    [snapshot.knowledge_graph.edges, selectedPath]
  );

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

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug.trim() || !title.trim() || !body.trim()) return;
    setCreating(true);
    try {
      const rel = await api.writeMemoryNote({
        noteType: "source",
        slug: slug.trim(),
        title: title.trim(),
        body: body.trim(),
        agentId: "memorydeck",
        tags: tags
          .split(",")
          .map((t) => t.trim().replace(/^#+/, ""))
          .filter(Boolean),
        supersedesId: null,
      });
      setSlug("");
      setTitle("");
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

  return (
    <div className="h-full flex flex-col overflow-hidden">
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

        <button
          onClick={() => setShowCreate(true)}
          title="New reference source (⌘N)"
          className="h-8 px-3 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New source</span>
        </button>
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
              style={{ backgroundColor: "var(--err)" }}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* Two-Column Editorial Reference Library */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <aside
          className="w-[288px] shrink-0 border-r flex flex-col overflow-hidden"
          style={{ backgroundColor: "var(--canvas)", borderColor: "var(--hairline)" }}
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
                placeholder="Filter sources or #tags (⌘F)"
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
                    : "No organized sources yet. Give any paper, report, or blog post to an agent using the memorydeck-source-ingest skill."}
                </div>
              </div>
            ) : (
              filteredSources.map((s) => {
                const sel = selectedPath === s.rel_path;
                return (
                  <button
                    key={s.rel_path}
                    onClick={() => loadPath(s.rel_path)}
                    data-selected={sel}
                    className="row-interactive w-full text-left px-3 py-2.5 rounded-lg cursor-pointer"
                  >
                    <div
                      className={`text-[13px] font-medium truncate ${s.status === "superseded" ? "line-through opacity-60" : ""}`}
                      style={{ color: sel ? "var(--accent)" : "var(--ink)" }}
                    >
                      {s.title}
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

        {/* Source Reference Reader / Inline Editor */}
        <div className="flex-1 overflow-y-auto px-12 py-9" style={{ backgroundColor: "var(--surface)" }}>
          <div className="max-w-[70ch] space-y-5">
            {selectedPath ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-2 min-w-0">
                    <div className="text-[11.5px] font-mono select-text break-all" style={{ color: "var(--ink-3)" }}>
                      {selectedPath}
                      {meta.updated_by ? ` · organized by ${meta.updated_by}` : ""}
                      {meta.updated_at ? ` · ${meta.updated_at.slice(0, 10)}` : ""}
                    </div>

                    {noteTags.length > 0 && !editingNote && (
                      <div className="flex flex-wrap gap-1.5">
                        {noteTags.map((t) => (
                          <span
                            key={t}
                            className="px-2 py-0.5 rounded-full text-[11px] font-mono"
                            style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!editingNote && !isEditDirty && (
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
                    {editingNote || isEditDirty ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setEditingNote((v) => !v)}
                          title="Toggle Edit / Preview (⌘⇧V)"
                          className="h-7 px-2.5 rounded-md btn-subtle text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          {editingNote ? <Eye className="w-3 h-3" /> : <Pencil className="w-3 h-3" />}
                          <span>{editingNote ? "Preview" : "Edit"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNote(false);
                            setEditDraft(rawContent);
                          }}
                          className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer"
                        >
                          {isEditDirty ? "Discard" : "Cancel"}
                        </button>
                        <button
                          type="button"
                          disabled={savingEdit || !isEditDirty}
                          onClick={handleSaveInlineEdit}
                          title="Save source (⌘S)"
                          className="h-7 px-2.5 rounded-md btn-primary text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                        >
                          <Save className="w-3 h-3" />
                          <span>{savingEdit ? "Saving…" : "Save"}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDelete(false);
                            setEditDraft(rawContent);
                            setEditingNote(true);
                          }}
                          title="Edit source (⌘⇧V)"
                          className="h-7 px-2.5 rounded-md btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        {canDeleteSelected && (
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(true)}
                            title="Delete source (⌘⌫)"
                            className="h-7 px-2 rounded-md btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer"
                            style={{ color: "var(--err)" }}
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Delete</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {confirmDelete && canDeleteSelected && (
                  <div
                    className="px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs"
                    style={{ backgroundColor: "var(--err-soft)", borderColor: "var(--hairline)" }}
                  >
                    <div className="min-w-0" style={{ color: "var(--err)" }}>
                      Delete <span className="font-mono font-medium">{selectedPath.split("/").pop()}</span>? A backup is saved automatically under Agents → Backups.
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
                        style={{ backgroundColor: "var(--err)" }}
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
                ) : editingNote ? (
                  <textarea
                    autoFocus
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    spellCheck={false}
                    className="w-full min-h-[60vh] p-4 rounded-xl border font-mono text-[12.5px] leading-[1.7] resize-y"
                    style={{
                      backgroundColor: "var(--surface-subtle)",
                      borderColor: "var(--hairline-strong)",
                      color: "var(--ink)",
                    }}
                  />
                ) : (
                  <MarkdownView content={cleanBody} onOpenWikilink={handleOpenWikilink} />
                )}

                {!editingNote && connectedEdges.length > 0 && (
                  <div className="pt-6 border-t space-y-2" style={{ borderColor: "var(--hairline)" }}>
                    <div className="text-xs font-medium" style={{ color: "var(--ink-3)" }}>
                      Referenced in memory &amp; sources
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {connectedEdges.map((e, i) => {
                        const otherId = e.source === selectedPath ? e.target : e.source;
                        const otherNode = snapshot.knowledge_graph.nodes.find((n) => n.id === otherId);
                        return (
                          <button
                            key={`${otherId}-${i}`}
                            onClick={() => {
                              if (otherId.startsWith("06_sources/")) {
                                void loadPath(otherId);
                              } else {
                                onOpenVaultPath?.(otherId);
                              }
                            }}
                            className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer"
                            style={{ color: "var(--accent)" }}
                          >
                            {otherNode?.label ?? otherId.split("/").pop()}
                          </button>
                        );
                      })}
                    </div>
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
                  <span className="font-mono">02_memory/</span> so future R&amp;D can cite them cleanly.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* New Reference Source Modal */}
      {showCreate && (
        <div
          data-modal="true"
          onClick={() => {
            if (!creating) setShowCreate(false);
          }}
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border overflow-hidden"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              boxShadow: "var(--shadow-popover)",
            }}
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
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                    Slug (06_sources/&lt;slug&gt;.md)
                  </label>
                  <input
                    autoFocus
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="attention-is-all-you-need"
                    required
                    className="w-full h-8 px-2.5 rounded-md border font-mono"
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
                    placeholder="paper, llm, architecture"
                    className="w-full h-8 px-2.5 rounded-md border font-mono"
                    style={inputStyle}
                  />
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                  Title
                </label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Paper, report, or article title"
                  required
                  className="w-full h-8 px-2.5 rounded-md border"
                  style={inputStyle}
                />
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                  Structured notes (Markdown)
                </label>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={6}
                  placeholder="## TL;DR&#10;...&#10;&#10;## Core Ideas & Evidence&#10;- ..."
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
                  disabled={creating}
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
