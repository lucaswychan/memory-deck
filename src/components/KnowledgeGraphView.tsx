import React, { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, GraphNode } from "../types";

interface KnowledgeGraphViewProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

const NODE_COLORS: Record<string, string> = {
  root: "#0055ff",
  context: "#475569",
  decision: "#15803d",
  fact: "#0369a1",
  lesson: "#b45309",
  skill: "#6d28d9",
  journal: "#64748b",
  claim: "#b91c1c",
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

  const [noteType, setNoteType] = useState<"decision" | "fact" | "lesson">("decision");
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("architecture");
  const [supersedesId, setSupersedesId] = useState("");
  const [creating, setCreating] = useState(false);

  const visibleNodes = useMemo(() => {
    const all = snapshot.knowledge_graph.nodes;
    return catFilter === "all" ? all : all.filter((n) => n.category === catFilter);
  }, [snapshot.knowledge_graph.nodes, catFilter]);

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    const cx = 360;
    const cy = 225;

    const roots = visibleNodes.filter((n) => n.category === "root");
    const inner = visibleNodes.filter((n) =>
      ["decision", "fact", "lesson", "context"].includes(n.category)
    );
    const outer = visibleNodes.filter(
      (n) => !["root", "decision", "fact", "lesson", "context"].includes(n.category)
    );

    roots.forEach((n, i) => {
      const a = (i / Math.max(1, roots.length)) * Math.PI * 2 - Math.PI / 2;
      const r = roots.length === 1 ? 0 : 60;
      map.set(n.id, { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    });
    inner.forEach((n, i) => {
      const a = (i / Math.max(1, inner.length)) * Math.PI * 2 - Math.PI / 3;
      map.set(n.id, { x: cx + Math.cos(a) * 145, y: cy + Math.sin(a) * 130 });
    });
    outer.forEach((n, i) => {
      const a = (i / Math.max(1, outer.length)) * Math.PI * 2 + Math.PI / 6;
      map.set(n.id, { x: cx + Math.cos(a) * 265, y: cy + Math.sin(a) * 185 });
    });
    return map;
  }, [visibleNodes]);

  const visibleEdges = useMemo(
    () =>
      snapshot.knowledge_graph.edges.filter(
        (e) => positions.has(e.source) && positions.has(e.target)
      ),
    [snapshot.knowledge_graph.edges, positions]
  );

  const selectNode = async (node: GraphNode) => {
    setSelectedNode(node);
    try {
      const txt = await api.readVaultFile(node.rel_path);
      setNoteContent(txt);
    } catch (e) {
      setNoteContent(`Could not read ${node.rel_path}: ${String(e)}`);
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
      onNotify(`Saved ${rel}`);
    } catch (err) {
      onNotify(`Could not save note: ${String(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const connectedEdges = selectedNode
    ? snapshot.knowledge_graph.edges.filter(
        (e) => e.source === selectedNode.id || e.target === selectedNode.id
      )
    : [];

  const inputStyle = {
    backgroundColor: "var(--surface-subtle)",
    borderColor: "var(--hairline)",
    color: "var(--ink)",
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold" style={{ color: "var(--ink)" }}>
            Knowledge graph
          </h1>
          <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
            Inspect links and decision supersession across {snapshot.knowledge_graph.nodes.length} vault notes.
          </p>
        </div>

        <button
          onClick={() => setShowCreate(true)}
          className="h-8 px-3.5 rounded-md text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer"
          style={{ backgroundColor: "var(--accent)" }}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New memory note</span>
        </button>
      </div>

      {/* Filter pills */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {["all", "root", "context", "decision", "fact", "lesson", "skill", "journal"].map((c) => {
          const active = catFilter === c;
          return (
            <button
              key={c}
              onClick={() => setCatFilter(c)}
              className="h-7 px-2.5 rounded-md border capitalize cursor-pointer transition-colors"
              style={{
                backgroundColor: active ? "var(--accent-soft)" : "var(--surface)",
                borderColor: active ? "var(--accent)" : "var(--hairline)",
                color: active ? "var(--accent)" : "var(--ink-2)",
                fontWeight: active ? 600 : 450,
              }}
            >
              {c}
            </button>
          );
        })}
      </div>

      {/* Split Graph + Inspector */}
      <div
        className="rounded-lg border overflow-hidden grid grid-cols-1 xl:grid-cols-12"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div
          className="xl:col-span-7 border-b xl:border-b-0 xl:border-r"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div
            className="px-4 py-2 border-b flex items-center justify-between text-[11px]"
            style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink-2)" }}
          >
            <span>{visibleNodes.length} notes, {visibleEdges.length} connections</span>
            <span>Solid line = wikilink, dashed = supersedes</span>
          </div>

          <svg viewBox="0 0 720 450" className="w-full h-[450px]" style={{ backgroundColor: "var(--surface)" }}>
            {visibleEdges.map((edge, idx) => {
              const s = positions.get(edge.source)!;
              const t = positions.get(edge.target)!;
              const active =
                selectedNode && (edge.source === selectedNode.id || edge.target === selectedNode.id);
              const isSup = edge.kind === "supersedes";
              return (
                <line
                  key={idx}
                  x1={s.x}
                  y1={s.y}
                  x2={t.x}
                  y2={t.y}
                  stroke={isSup ? "#b45309" : active ? "#0055ff" : "var(--hairline-strong)"}
                  strokeWidth={active ? 2 : 1}
                  strokeOpacity={active ? 0.95 : 0.65}
                  strokeDasharray={isSup ? "4 3" : undefined}
                />
              );
            })}

            {visibleNodes.map((node) => {
              const pos = positions.get(node.id);
              if (!pos) return null;
              const fill = NODE_COLORS[node.category] ?? "#475569";
              const isSel = selectedNode?.id === node.id;
              const isSup = node.status === "superseded";
              const r = node.category === "root" ? 9 : isSel ? 8.5 : 6;
              const label = node.label.length > 22 ? `${node.label.slice(0, 20)}…` : node.label;

              return (
                <g key={node.id} onClick={() => selectNode(node)} className="cursor-pointer">
                  {isSel && (
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r={r + 5}
                      fill="none"
                      stroke={fill}
                      strokeWidth="1.5"
                    />
                  )}
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={r}
                    fill={fill}
                    fillOpacity={isSup ? 0.3 : 1}
                    stroke="var(--surface)"
                    strokeWidth="1.5"
                  />
                  <text
                    x={pos.x}
                    y={pos.y + r + 13}
                    textAnchor="middle"
                    fill={isSel ? "var(--ink)" : "var(--ink-2)"}
                    fontWeight={isSel ? 600 : 400}
                    fontSize="9.5"
                  >
                    {label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Right Markdown Reader */}
        <div className="xl:col-span-5 flex flex-col" style={{ backgroundColor: "var(--surface-subtle)" }}>
          {selectedNode ? (
            <>
              <div className="px-4 py-3 border-b space-y-0.5" style={{ borderColor: "var(--hairline)" }}>
                <div className="text-sm font-semibold truncate" style={{ color: "var(--ink)" }}>
                  {selectedNode.label}
                </div>
                <div className="text-[11px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                  {selectedNode.rel_path} ({selectedNode.category}, {selectedNode.status})
                </div>
              </div>

              {connectedEdges.length > 0 && (
                <div className="px-4 py-2 border-b flex flex-wrap gap-1.5" style={{ borderColor: "var(--hairline)" }}>
                  {connectedEdges.slice(0, 6).map((e, i) => {
                    const otherId = e.source === selectedNode.id ? e.target : e.source;
                    return (
                      <button
                        key={i}
                        onClick={() => {
                          const target = snapshot.knowledge_graph.nodes.find((n) => n.id === otherId);
                          if (target) selectNode(target);
                        }}
                        className="px-2 py-0.5 rounded border font-mono text-[10px] cursor-pointer"
                        style={{
                          backgroundColor: "var(--surface)",
                          borderColor: "var(--hairline)",
                          color: "var(--accent)",
                        }}
                      >
                        {otherId.split("/").pop()}
                      </button>
                    );
                  })}
                </div>
              )}

              <pre
                className="flex-1 p-4 text-[11px] font-mono whitespace-pre-wrap overflow-y-auto max-h-[360px]"
                style={{ color: "var(--ink)" }}
              >
                {noteContent || "Select any node in the graph to read its Markdown note."}
              </pre>
            </>
          ) : (
            <div className="p-5 text-xs" style={{ color: "var(--ink-3)" }}>
              Select a node to inspect its note.
            </div>
          )}
        </div>
      </div>

      {showCreate && (
        <div onClick={() => setShowCreate(false)} className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-xl border shadow-xl overflow-hidden"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline-strong)" }}
          >
            <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ borderColor: "var(--hairline)" }}>
              <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                New memory note
              </h3>
              <button onClick={() => setShowCreate(false)} className="p-1 cursor-pointer" style={{ color: "var(--ink-2)" }}>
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
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Filename slug</label>
                  <input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="adr-002-hybrid-search" className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Decision or lesson title" className="w-full h-8 px-2.5 rounded-md border" style={inputStyle} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Tags</label>
                  <input value={tags} onChange={(e) => setTags(e.target.value)} className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
                </div>
                <div>
                  <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Supersedes ID (optional)</label>
                  <input value={supersedesId} onChange={(e) => setSupersedesId(e.target.value)} placeholder="ADR-001" className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
                </div>
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Markdown body</label>
                <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} className="w-full p-2.5 rounded-md border font-mono" style={inputStyle} />
              </div>
              <div className="pt-2 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
                <button type="button" onClick={() => setShowCreate(false)} className="h-8 px-3 rounded-md border cursor-pointer" style={inputStyle}>Cancel</button>
                <button type="submit" disabled={creating} className="h-8 px-4 rounded-md text-white font-medium cursor-pointer disabled:opacity-50" style={{ backgroundColor: "var(--accent)" }}>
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
