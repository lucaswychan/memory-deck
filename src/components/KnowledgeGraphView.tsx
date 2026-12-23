import React, { useMemo, useState } from "react";
import { Network, Plus, Sparkles, X } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, GraphNode } from "../types";

interface KnowledgeGraphViewProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

const CATEGORY_COLORS: Record<string, { fill: string; stroke: string; badge: string }> = {
  root: { fill: "#38bdf8", stroke: "#7dd3fc", badge: "bg-sky-500/20 text-sky-300" },
  context: { fill: "#818cf8", stroke: "#a5b4fc", badge: "bg-indigo-500/20 text-indigo-300" },
  decision: { fill: "#34d399", stroke: "#6ee7b7", badge: "bg-emerald-500/20 text-emerald-300" },
  fact: { fill: "#60a5fa", stroke: "#93c5fd", badge: "bg-blue-500/20 text-blue-300" },
  lesson: { fill: "#fbbf24", stroke: "#fcd34d", badge: "bg-amber-500/20 text-amber-300" },
  skill: { fill: "#c084fc", stroke: "#d8b4fe", badge: "bg-purple-500/20 text-purple-300" },
  journal: { fill: "#94a3b8", stroke: "#cbd5e1", badge: "bg-slate-700 text-slate-300" },
  claim: { fill: "#fb7185", stroke: "#fda4af", badge: "bg-rose-500/20 text-rose-300" },
};

export function KnowledgeGraphView({
  snapshot,
  onRefresh,
  onNotify,
}: KnowledgeGraphViewProps) {
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(
    snapshot.knowledge_graph.nodes[0] ?? null
  );
  const [noteContent, setNoteContent] = useState<string>("");
  const [catFilter, setCatFilter] = useState<string>("all");
  const [showCreate, setShowCreate] = useState(false);

  // New memory note form state
  const [noteType, setNoteType] = useState<"decision" | "fact" | "lesson">("decision");
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("architecture, vault");
  const [supersedesId, setSupersedesId] = useState("");
  const [creating, setCreating] = useState(false);

  const visibleNodes = useMemo(() => {
    const all = snapshot.knowledge_graph.nodes;
    return catFilter === "all" ? all : all.filter((n) => n.category === catFilter);
  }, [snapshot.knowledge_graph.nodes, catFilter]);

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const w = 720;
    const h = 440;
    const cx = w / 2;
    const cy = h / 2;

    const roots = visibleNodes.filter((n) => n.category === "root");
    const inner = visibleNodes.filter((n) =>
      ["decision", "fact", "lesson", "context"].includes(n.category)
    );
    const outer = visibleNodes.filter(
      (n) => !["root", "decision", "fact", "lesson", "context"].includes(n.category)
    );

    roots.forEach((n, i) => {
      const angle = (i / Math.max(1, roots.length)) * Math.PI * 2 - Math.PI / 2;
      const r = roots.length === 1 ? 0 : 62;
      map.set(n.id, { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
    });
    inner.forEach((n, i) => {
      const angle = (i / Math.max(1, inner.length)) * Math.PI * 2 - Math.PI / 3;
      map.set(n.id, { x: cx + Math.cos(angle) * 145, y: cy + Math.sin(angle) * 130 });
    });
    outer.forEach((n, i) => {
      const angle = (i / Math.max(1, outer.length)) * Math.PI * 2 + Math.PI / 6;
      map.set(n.id, { x: cx + Math.cos(angle) * 265, y: cy + Math.sin(angle) * 185 });
    });
    return map;
  }, [visibleNodes]);

  const visibleEdges = useMemo(() => {
    return snapshot.knowledge_graph.edges.filter(
      (e) => positions.has(e.source) && positions.has(e.target)
    );
  }, [snapshot.knowledge_graph.edges, positions]);

  const selectNode = async (node: GraphNode) => {
    setSelectedNode(node);
    try {
      const txt = await api.readVaultFile(node.rel_path);
      setNoteContent(txt);
    } catch (e) {
      setNoteContent(`Error loading ${node.rel_path}: ${String(e)}`);
    }
  };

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
      onNotify(`Saved & indexed new ${noteType}: ${rel}`);
    } catch (err) {
      onNotify(`Failed saving note: ${String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const connectedEdges = selectedNode
    ? snapshot.knowledge_graph.edges.filter(
        (e) => e.source === selectedNode.id || e.target === selectedNode.id
      )
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Knowledge Graph & Memory Studio
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Live <span className="font-mono text-slate-300">[[wikilink]]</span> &{" "}
            <span className="font-mono text-amber-300">superseded_by</span> graph across{" "}
            {snapshot.knowledge_graph.nodes.length} vault notes and{" "}
            {snapshot.knowledge_graph.edges.length} edges — zero Obsidian.app required
          </p>
        </div>

        <button
          onClick={() => setShowCreate((v) => !v)}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          New Memory Note
        </button>
      </div>

      {/* Category Filter Strip */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {["all", "root", "context", "decision", "fact", "lesson", "skill", "journal"].map((c) => (
          <button
            key={c}
            onClick={() => setCatFilter(c)}
            className={`px-2.5 py-1 rounded-full border capitalize cursor-pointer transition-colors ${
              catFilter === c
                ? "bg-indigo-600/25 border-indigo-400/50 text-white"
                : "bg-[#111623] border-slate-800 text-slate-400 hover:text-slate-200"
            }`}
          >
            {c}
          </button>
        ))}
      </div>

      {/* Interactive SVG Graph + Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-4">
        <div className="xl:col-span-3 rounded-xl bg-[#0d121e] border border-slate-800/80 overflow-hidden relative">
          <div className="px-4 py-2.5 border-b border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5">
              <Network className="w-3.5 h-3.5 text-sky-400" />
              Interactive Vault Topology
            </span>
            <span className="font-mono">
              Solid = [[wikilink]] · Dashed amber = supersedes
            </span>
          </div>

          <svg viewBox="0 0 720 440" className="w-full h-[440px] bg-[#090d16]">
            <defs>
              <radialGradient id="vaultGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#6366f1" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#090d16" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle cx="360" cy="220" r="220" fill="url(#vaultGlow)" />

            {/* Edges */}
            {visibleEdges.map((edge, idx) => {
              const s = positions.get(edge.source)!;
              const t = positions.get(edge.target)!;
              const highlighted =
                selectedNode &&
                (edge.source === selectedNode.id || edge.target === selectedNode.id);
              const isSupersede = edge.kind === "supersedes";
              return (
                <line
                  key={idx}
                  x1={s.x}
                  y1={s.y}
                  x2={t.x}
                  y2={t.y}
                  stroke={isSupersede ? "#fbbf24" : highlighted ? "#38bdf8" : "#334155"}
                  strokeWidth={highlighted ? 2.1 : 1.1}
                  strokeOpacity={highlighted ? 0.95 : 0.45}
                  strokeDasharray={isSupersede ? "5 4" : undefined}
                />
              );
            })}

            {/* Nodes */}
            {visibleNodes.map((node) => {
              const pos = positions.get(node.id);
              if (!pos) return null;
              const style = CATEGORY_COLORS[node.category] ?? CATEGORY_COLORS.context;
              const isSelected = selectedNode?.id === node.id;
              const isSuperseded = node.status === "superseded";
              const r = node.category === "root" ? 11 : isSelected ? 10 : 7.5;
              const shortLabel =
                node.label.length > 22 ? `${node.label.slice(0, 20)}…` : node.label;

              return (
                <g
                  key={node.id}
                  onClick={() => selectNode(node)}
                  className="cursor-pointer"
                >
                  {isSelected && (
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r={r + 6}
                      fill="none"
                      stroke={style.stroke}
                      strokeWidth="1.5"
                      strokeOpacity="0.7"
                    />
                  )}
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={r}
                    fill={style.fill}
                    fillOpacity={isSuperseded ? 0.35 : 0.92}
                    stroke={isSelected ? "#ffffff" : style.stroke}
                    strokeWidth={isSelected ? 2 : 1}
                  />
                  <text
                    x={pos.x}
                    y={pos.y + r + 13}
                    textAnchor="middle"
                    fill={isSelected ? "#f8fafc" : "#94a3b8"}
                    fontSize="9.5"
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {shortLabel}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Selected Node Inspector */}
        <div className="xl:col-span-2 rounded-xl bg-[#111623] border border-slate-800/80 flex flex-col overflow-hidden">
          {selectedNode ? (
            <>
              <div className="px-4 py-3 border-b border-slate-800 space-y-1">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded ${
                      (CATEGORY_COLORS[selectedNode.category] ?? CATEGORY_COLORS.context).badge
                    }`}
                  >
                    {selectedNode.category}
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {selectedNode.status}
                  </span>
                </div>
                <div className="text-sm font-semibold text-white truncate">
                  {selectedNode.label}
                </div>
                <div className="text-[11px] font-mono text-slate-500 truncate">
                  {selectedNode.rel_path}
                </div>
              </div>

              {connectedEdges.length > 0 && (
                <div className="px-4 py-2 border-b border-slate-800/70 bg-[#0c101a] text-[11px] space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                    Connected Links ({connectedEdges.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {connectedEdges.slice(0, 6).map((e, i) => {
                      const otherId = e.source === selectedNode.id ? e.target : e.source;
                      const dir = e.source === selectedNode.id ? "→" : "←";
                      return (
                        <button
                          key={i}
                          onClick={() => {
                            const targetNode = snapshot.knowledge_graph.nodes.find(
                              (n) => n.id === otherId
                            );
                            if (targetNode) selectNode(targetNode);
                          }}
                          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-indigo-500/25 font-mono text-[10px] text-sky-300 cursor-pointer"
                        >
                          {dir} {otherId.split("/").pop()}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <pre className="flex-1 p-4 bg-[#0a0d14] text-[11px] font-mono text-slate-300 whitespace-pre-wrap overflow-y-auto max-h-[320px]">
                {noteContent || "Click a node on the graph to preview its full Markdown note."}
              </pre>
            </>
          ) : (
            <div className="p-6 text-xs text-slate-500">
              Click any node to inspect its Markdown content and backlinks.
            </div>
          )}
        </div>
      </div>

      {/* Create Memory Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[#111624] border border-slate-700/80 shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-semibold text-white">Promote Structured Memory Note</h3>
              </div>
              <button
                onClick={() => setShowCreate(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateMemory} className="p-5 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Type</label>
                  <select
                    value={noteType}
                    onChange={(e) => setNoteType(e.target.value as "decision" | "fact" | "lesson")}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
                  >
                    <option value="decision">Decision (ADR)</option>
                    <option value="fact">Fact</option>
                    <option value="lesson">Lesson Learned</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block text-slate-400 mb-1">Slug</label>
                  <input
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="002-rust-hybrid-mcp"
                    className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 font-mono text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Title</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Adopt Native Rust Hybrid Search (FTS5 + Ollama RRF)"
                  className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Tags (comma separated)</label>
                  <input
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Supersedes Note ID (optional)</label>
                  <input
                    value={supersedesId}
                    onChange={(e) => setSupersedesId(e.target.value)}
                    placeholder="ADR-001-..."
                    className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 font-mono text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Markdown Body (supports [[wikilinks]])</label>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={5}
                  placeholder="## Context&#10;Why this matters...&#10;&#10;## Decision&#10;Concrete details..."
                  className="w-full p-2.5 rounded-lg bg-[#0b0e16] border border-slate-700 font-mono text-slate-100"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {creating ? "Indexing…" : "Save & Vectorize Note"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
