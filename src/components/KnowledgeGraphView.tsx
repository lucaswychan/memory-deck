import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, GraphNode } from "../types";
import { MarkdownView, resolveWikilinkPath, splitFrontmatter } from "./MarkdownView";

interface KnowledgeGraphViewProps {
  snapshot: DashboardSnapshot;
  requestedPath?: string | null;
  onConsumeRequestedPath?: () => void;
  onOpenVaultPath?: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function KnowledgeGraphView({
  snapshot,
  requestedPath,
  onConsumeRequestedPath,
  onOpenVaultPath,
  onRefresh,
  onNotify,
}: KnowledgeGraphViewProps) {
  const [viewMode, setViewMode] = useState<"notes" | "graph">("notes");
  const [filterType, setFilterType] = useState<"all" | "decision" | "fact" | "lesson">("all");
  const [selectedPath, setSelectedPath] = useState<string>(
    requestedPath ?? snapshot.memory_notes[0]?.rel_path ?? snapshot.knowledge_graph.nodes[0]?.rel_path ?? ""
  );
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [rawContent, setRawContent] = useState<string>("");
  const [loadingNote, setLoadingNote] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  const [noteType, setNoteType] = useState<"decision" | "fact" | "lesson">("decision");
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("architecture");
  const [supersedesId, setSupersedesId] = useState("");
  const [creating, setCreating] = useState(false);
  const reqIdRef = useRef(0);

  const knownPaths = useMemo(
    () => snapshot.knowledge_graph.nodes.map((n) => n.rel_path),
    [snapshot.knowledge_graph.nodes]
  );

  const loadPath = useCallback(async (relPath: string) => {
    if (!relPath) return;
    const id = ++reqIdRef.current;
    setSelectedPath(relPath);
    setLoadingNote(true);
    try {
      const txt = await api.readVaultFile(relPath);
      if (reqIdRef.current === id) setRawContent(txt);
    } catch (e) {
      if (reqIdRef.current === id) setRawContent(`Could not read ${relPath}: ${String(e)}`);
    } finally {
      if (reqIdRef.current === id) setLoadingNote(false);
    }
  }, []);

  useEffect(() => {
    if (selectedPath) loadPath(selectedPath);
  }, []);

  // Respond when CommandPalette, Home, or Sync navigates to a specific note
  useEffect(() => {
    if (requestedPath) {
      loadPath(requestedPath);
      onConsumeRequestedPath?.();
    }
  }, [requestedPath, loadPath, onConsumeRequestedPath]);

  // Escape closes New Memory Note modal
  useEffect(() => {
    if (!showCreate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setShowCreate(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showCreate]);

  const filteredNotes = useMemo(() => {
    return snapshot.memory_notes.filter((n) =>
      filterType === "all" ? true : n.note_type === filterType
    );
  }, [snapshot.memory_notes, filterType]);

  const activeNotesForSupersede = useMemo(
    () => snapshot.memory_notes.filter((n) => n.status === "active"),
    [snapshot.memory_notes]
  );

  // Gentle force-relaxed monochrome constellation layout with post-attraction boundary clamp
  const nodes = snapshot.knowledge_graph.nodes;
  const edges = snapshot.knowledge_graph.edges;

  const positions = useMemo(() => {
    const pos = new Map<string, { x: number; y: number }>();
    const w = 740;
    const h = 460;
    const cx = w / 2;
    const cy = h / 2;
    const clampX = (x: number) => Math.max(88, Math.min(w - 88, x));
    const clampY = (y: number) => Math.max(46, Math.min(h - 48, y));

    nodes.forEach((n, idx) => {
      const goldenAngle = idx * 2.3999632;
      const radius = n.category === "root" ? 45 + idx * 14 : 95 + Math.sqrt(idx + 1) * 44;
      pos.set(n.id, {
        x: clampX(cx + Math.cos(goldenAngle) * radius * 1.2),
        y: clampY(cy + Math.sin(goldenAngle) * radius * 0.8),
      });
    });

    for (let iter = 0; iter < 25; iter++) {
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = pos.get(nodes[i].id)!;
          const b = pos.get(nodes[j].id)!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 1;
          if (dist < 80) {
            const push = (80 - dist) * 0.14;
            const ux = dx / dist;
            const uy = dy / dist;
            a.x = clampX(a.x - ux * push);
            a.y = clampY(a.y - uy * push);
            b.x = clampX(b.x + ux * push);
            b.y = clampY(b.y + uy * push);
          }
        }
      }
      for (const e of edges) {
        const a = pos.get(e.source);
        const b = pos.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist > 130) {
          const pull = (dist - 130) * 0.04;
          a.x = clampX(a.x + (dx / dist) * pull);
          a.y = clampY(a.y + (dy / dist) * pull);
          b.x = clampX(b.x - (dx / dist) * pull);
          b.y = clampY(b.y - (dy / dist) * pull);
        }
      }
    }
    return pos;
  }, [nodes, edges]);

  const activeFocusId = hoveredNodeId ?? selectedPath;
  const neighborIds = useMemo(() => {
    const s = new Set<string>();
    if (!activeFocusId) return s;
    s.add(activeFocusId);
    for (const e of edges) {
      if (e.source === activeFocusId) s.add(e.target);
      if (e.target === activeFocusId) s.add(e.source);
    }
    return s;
  }, [edges, activeFocusId]);

  const connectedEdges = useMemo(
    () => edges.filter((e) => e.source === selectedPath || e.target === selectedPath),
    [edges, selectedPath]
  );

  const { meta, tags: noteTags, body: cleanBody } = useMemo(
    () => splitFrontmatter(rawContent),
    [rawContent]
  );

  const handleOpenWikilink = useCallback(
    (target: string) => {
      const resolved = resolveWikilinkPath(target, knownPaths);
      if (resolved) {
        if (
          onOpenVaultPath &&
          (resolved === "AGENTS.md" || resolved.startsWith("03_skills/"))
        ) {
          onOpenVaultPath(resolved);
        } else {
          loadPath(resolved);
        }
      } else {
        onNotify(`Linked note not found: ${target}`);
      }
    },
    [knownPaths, loadPath, onNotify, onOpenVaultPath]
  );

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug.trim() || !title.trim() || !body.trim()) return;
    setCreating(true);
    try {
      const rel = await api.writeMemoryNote({
        noteType,
        slug: slug.trim(),
        title: title.trim(),
        body: body.trim(),
        agentId: "memorydeck",
        tags: tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        supersedesId: supersedesId.trim() || null,
      });
      setSlug("");
      setTitle("");
      setBody("");
      setSupersedesId("");
      setShowCreate(false);
      await onRefresh();
      await loadPath(rel);
      onNotify(`Saved ${rel}`);
    } catch (err) {
      onNotify(`Could not save note: ${String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const inputStyle = {
    backgroundColor: "var(--surface-subtle)",
    borderColor: "var(--hairline)",
    color: "var(--ink)",
  };

  const isNonMemorySelected =
    Boolean(selectedPath) && !snapshot.memory_notes.some((n) => n.rel_path === selectedPath);

  const renderNoteMetaAndLinks = () => (
    <>
      {meta.status === "superseded" && meta.superseded_by && (
        <div
          className="px-3.5 py-2 rounded-lg text-xs"
          style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
        >
          Superseded by{" "}
          <button
            type="button"
            onClick={() => handleOpenWikilink(meta.superseded_by)}
            className="font-mono font-medium underline cursor-pointer"
          >
            {meta.superseded_by}
          </button>
        </div>
      )}

      <div className="space-y-2">
        <div className="text-[11.5px] font-mono select-text break-all" style={{ color: "var(--ink-3)" }}>
          {selectedPath}
          {meta.updated_by ? ` · recorded by ${meta.updated_by}` : ""}
          {meta.updated_at ? ` · ${meta.updated_at.slice(0, 10)}` : ""}
        </div>

        {noteTags.length > 0 && (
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

      {loadingNote ? (
        <div className="text-xs" style={{ color: "var(--ink-3)" }}>
          Loading note…
        </div>
      ) : (
        <MarkdownView content={cleanBody} onOpenWikilink={handleOpenWikilink} />
      )}

      {connectedEdges.length > 0 && (
        <div className="pt-6 border-t space-y-2" style={{ borderColor: "var(--hairline)" }}>
          <div className="text-xs font-medium" style={{ color: "var(--ink-3)" }}>
            Linked notes
          </div>
          <div className="flex flex-wrap gap-1.5">
            {connectedEdges.map((e, i) => {
              const otherId = e.source === selectedPath ? e.target : e.source;
              const otherNode = nodes.find((n) => n.id === otherId);
              return (
                <button
                  key={`${otherId}-${i}`}
                  onClick={() => loadPath(otherId)}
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
  );

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Top Bar (pt-8 clears the 28px macOS drag region cleanly) */}
      <div
        className="px-10 pt-8 pb-3.5 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ borderColor: "var(--hairline)" }}
      >
        <h1 className="text-[20px] font-semibold" style={{ color: "var(--ink)" }}>
          Memory
        </h1>

        <div className="flex items-center gap-2.5">
          <div
            className="inline-flex p-0.5 rounded-lg text-xs"
            style={{ backgroundColor: "var(--surface-subtle)" }}
          >
            {(["notes", "graph"] as const).map((m) => {
              const active = viewMode === m;
              return (
                <button
                  key={m}
                  onClick={() => setViewMode(m)}
                  className="h-7 px-3 rounded-md capitalize font-medium cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? "var(--surface)" : "transparent",
                    color: active ? "var(--ink)" : "var(--ink-2)",
                    boxShadow: active ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                  }}
                >
                  {m}
                </button>
              );
            })}
          </div>

          <button
            onClick={() => setShowCreate(true)}
            className="h-8 px-3 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New note</span>
          </button>
        </div>
      </div>

      {viewMode === "notes" ? (
        /* Editorial Bear-style 2-Column Notes Reader */
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <aside
            className="w-[275px] shrink-0 border-r flex flex-col overflow-hidden"
            style={{ backgroundColor: "var(--canvas)", borderColor: "var(--hairline)" }}
          >
            <div className="px-3 py-2.5 flex gap-1 text-[11.5px] border-b" style={{ borderColor: "var(--hairline)" }}>
              {(["all", "decision", "fact", "lesson"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setFilterType(t)}
                  className="px-2 py-1 rounded-md capitalize cursor-pointer"
                  style={{
                    backgroundColor: filterType === t ? "var(--accent-soft)" : "transparent",
                    color: filterType === t ? "var(--accent)" : "var(--ink-3)",
                    fontWeight: filterType === t ? 560 : 450,
                  }}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
              {isNonMemorySelected && (
                <div className="mb-1 pb-1.5 border-b" style={{ borderColor: "var(--hairline)" }}>
                  <div className="px-3 py-1 text-[10.5px]" style={{ color: "var(--ink-3)" }}>
                    Opened vault note
                  </div>
                  <button
                    data-selected={true}
                    className="row-interactive w-full text-left px-3 py-2 rounded-lg cursor-pointer"
                  >
                    <div className="text-[12.5px] font-medium truncate" style={{ color: "var(--accent)" }}>
                      {selectedPath.split("/").pop()}
                    </div>
                    <div className="text-[10.5px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                      {selectedPath}
                    </div>
                  </button>
                </div>
              )}

              {filteredNotes.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs" style={{ color: "var(--ink-3)" }}>
                  No {filterType === "all" ? "memory" : filterType} notes yet.
                </div>
              ) : (
                filteredNotes.map((n) => {
                  const sel = selectedPath === n.rel_path;
                  return (
                    <button
                      key={n.rel_path}
                      onClick={() => loadPath(n.rel_path)}
                      data-selected={sel}
                      className="row-interactive w-full text-left px-3 py-2.5 rounded-lg cursor-pointer"
                    >
                      <div
                        className={`text-[13px] font-medium truncate ${n.status === "superseded" ? "line-through opacity-60" : ""}`}
                        style={{ color: sel ? "var(--accent)" : "var(--ink)" }}
                      >
                        {n.title}
                      </div>
                      <div className="mt-0.5 text-[11px] flex justify-between" style={{ color: "var(--ink-3)" }}>
                        <span className="capitalize">{n.note_type}</span>
                        <span className="tabular">{n.updated_at ? n.updated_at.slice(0, 10) : ""}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Editorial Reader Pane */}
          <div className="flex-1 overflow-y-auto px-12 py-9" style={{ backgroundColor: "var(--surface)" }}>
            <div className="max-w-[68ch] space-y-5">
              {selectedPath ? (
                renderNoteMetaAndLinks()
              ) : (
                <div className="text-xs" style={{ color: "var(--ink-3)" }}>
                  Select a memory note or click &ldquo;New note&rdquo; to create one.
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* Serene Monochrome Force Constellation */
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <div className="flex-1 relative" style={{ backgroundColor: "var(--canvas)" }}>
            <svg viewBox="0 0 740 460" className="w-full h-full">
              {edges.map((edge, idx) => {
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
                  />
                );
              })}

              {nodes.map((node: GraphNode) => {
                const p = positions.get(node.id);
                if (!p) return null;
                const isSel = selectedPath === node.id;
                const isNeighbor = neighborIds.has(node.id);
                const isRoot = node.category === "root";
                const showLabel = isSel || hoveredNodeId === node.id || isRoot || isNeighbor;
                const r = isRoot ? 6.5 : isSel ? 7 : 4.5;
                const shortLabel = node.label.length > 26 ? `${node.label.slice(0, 24)}…` : node.label;

                return (
                  <g
                    key={node.id}
                    onClick={() => loadPath(node.rel_path)}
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
                      fill={isSel ? "var(--accent)" : isNeighbor ? "var(--ink)" : "var(--ink-3)"}
                      fillOpacity={node.status === "superseded" ? 0.35 : isNeighbor || isRoot ? 0.95 : 0.55}
                    />
                    {showLabel && (
                      <text
                        x={p.x}
                        y={p.y + r + 13}
                        textAnchor="middle"
                        fill={isSel ? "var(--ink)" : "var(--ink-2)"}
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
            <div className="absolute bottom-4 left-6 text-[11px]" style={{ color: "var(--ink-3)" }}>
              Hover or click any node to inspect its neighborhood
            </div>
          </div>

          <aside
            className="w-[360px] shrink-0 border-l overflow-y-auto px-6 py-7 space-y-4"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            {selectedPath ? (
              renderNoteMetaAndLinks()
            ) : (
              <div className="text-xs" style={{ color: "var(--ink-3)" }}>
                Click a node to inspect it.
              </div>
            )}
          </aside>
        </div>
      )}

      {showCreate && (
        <div onClick={() => setShowCreate(false)} className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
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
              <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>New memory note</h3>
              <button onClick={() => setShowCreate(false)} className="p-1 rounded btn-ghost cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateMemory} className="p-5 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Type</label>
                  <select value={noteType} onChange={(e) => setNoteType(e.target.value as "decision" | "fact" | "lesson")} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                    <option value="decision">Decision</option>
                    <option value="fact">Fact</option>
                    <option value="lesson">Lesson</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Slug</label>
                  <input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="002-hybrid-search" className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Short clear title" className="w-full h-8 px-2.5 rounded-md border" style={inputStyle} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Tags</label>
                  <input value={tags} onChange={(e) => setTags(e.target.value)} className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
                </div>
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Supersedes (optional)</label>
                  <select value={supersedesId} onChange={(e) => setSupersedesId(e.target.value)} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                    <option value="">None</option>
                    {activeNotesForSupersede.map((n) => (
                      <option key={n.rel_path} value={n.id || n.rel_path}>
                        {n.id ? `${n.id} — ${n.title}` : n.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Body (Markdown supported)</label>
                <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} className="w-full p-2.5 rounded-md border font-mono" style={inputStyle} />
              </div>
              <div className="pt-2 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
                <button type="button" onClick={() => setShowCreate(false)} className="h-8 px-3 rounded-md btn-subtle cursor-pointer">Cancel</button>
                <button type="submit" disabled={creating} className="h-8 px-4 rounded-md btn-primary font-medium cursor-pointer disabled:opacity-50">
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
