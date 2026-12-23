import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Download, RefreshCw, Search, X } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, McpHealthReport, McpSearchResponse } from "../types";
import { AgentIcon, StatusDot } from "./AgentIcon";

interface OverviewViewProps {
  snapshot: DashboardSnapshot;
  mcpHealth: McpHealthReport | null;
  onRefresh: () => Promise<void>;
  onAutoDiscoverSyncAll: () => void;
  onConnectAgent: (agentId: string) => void;
  onReindex: () => void;
  onNotify: (msg: string) => void;
  syncing: boolean;
}

export function OverviewView({
  snapshot,
  onRefresh,
  onAutoDiscoverSyncAll,
  onConnectAgent,
  onReindex,
  onNotify,
  syncing,
}: OverviewViewProps) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<McpSearchResponse | null>(null);
  const [readingPath, setReadingPath] = useState<string | null>(null);
  const [readingContent, setReadingContent] = useState<string>("");
  const [showFootprint, setShowFootprint] = useState(false);
  const [pullingModel, setPullingModel] = useState(false);

  // Instant inline debounced search (Spotlight feel)
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setSearchRes(null);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.searchMcp(q);
        setSearchRes(res);
      } catch {
        setSearchRes(null);
      } finally {
        setSearching(false);
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  const openNote = async (relPath: string) => {
    setReadingPath(relPath);
    try {
      const txt = await api.readVaultFile(relPath);
      setReadingContent(txt);
    } catch (e) {
      setReadingContent(`Could not read ${relPath}: ${String(e)}`);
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

  // Recent notes + journals combined calmly for the empty search state
  const recentItems = [
    ...snapshot.memory_notes.slice(0, 4).map((n) => ({
      rel_path: n.rel_path,
      title: n.title,
      meta: `${n.note_type}${n.status === "superseded" ? " (superseded)" : ""}`,
      date: n.updated_at ? n.updated_at.slice(0, 10) : "",
    })),
    ...snapshot.journals.slice(0, 3).map((j) => ({
      rel_path: j.rel_path,
      title: j.title,
      meta: `Journal, ${j.agent_id}`,
      date: j.modified_at ? j.modified_at.slice(0, 10) : "",
    })),
  ].slice(0, 6);

  return (
    <div className="max-w-[780px] mx-auto px-12 pt-8 pb-16 space-y-10">
      {/* Calm Header & Reassurance Line */}
      <header className="flex items-start justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
            Home
          </h1>
          <div className="flex items-center gap-2 text-[13px]" style={{ color: "var(--ink-2)" }}>
            <StatusDot status={allHealthy ? "green" : "amber"} />
            <span>
              {allHealthy
                ? `All ${enabledAgents.length} connected agents in sync`
                : `${healthyCount} of ${enabledAgents.length} agents healthy`}
            </span>
            <span style={{ color: "var(--ink-3)" }}>,</span>
            <span className="tabular" style={{ color: "var(--ink-3)" }}>
              {snapshot.knowledge_graph.nodes.length} notes indexed
            </span>
          </div>
        </div>

        <button
          onClick={onAutoDiscoverSyncAll}
          disabled={syncing}
          className="h-8 px-3.5 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
          <span>{syncing ? "Syncing…" : "Sync"}</span>
        </button>
      </header>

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
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your shared memory by concept or keyword…"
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

        {/* Live Search Hits OR Recent Memory */}
        {query.trim().length >= 2 ? (
          <div className="space-y-1">
            <div className="px-2 pb-1 flex items-center justify-between text-[11.5px]" style={{ color: "var(--ink-3)" }}>
              <span>
                {searching
                  ? "Searching…"
                  : searchRes
                  ? `${searchRes.hits.length} matches via ${searchRes.search_mode}`
                  : "No results"}
              </span>
              {searchRes && <span className="tabular">{searchRes.latency_ms} ms</span>}
            </div>

            <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
              {searchRes?.hits.slice(0, 6).map((hit) => (
                <button
                  key={hit.rel_path}
                  onClick={() => openNote(hit.rel_path)}
                  className="row-interactive w-full text-left px-2.5 py-3 -mx-2.5 rounded-lg cursor-pointer block"
                >
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="text-[13px] font-medium truncate" style={{ color: "var(--ink)" }}>
                      {hit.title}
                    </span>
                    <span className="text-[11px] tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                      {hit.semantic_sim ? `${Math.round(hit.semantic_sim * 100)}% match` : hit.match_mode}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs line-clamp-2 max-w-[70ch]" style={{ color: "var(--ink-2)" }}>
                    {hit.snippet}
                  </p>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <div className="px-2 pb-1 text-xs font-medium" style={{ color: "var(--ink-3)" }}>
              Recent memory
            </div>
            <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
              {recentItems.map((item) => (
                <button
                  key={item.rel_path}
                  onClick={() => openNote(item.rel_path)}
                  className="row-interactive w-full px-2.5 h-10 -mx-2.5 rounded-lg flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <span className="text-[13px] truncate" style={{ color: "var(--ink)" }}>
                    {item.title}
                  </span>
                  <span className="text-[11.5px] tabular shrink-0 capitalize" style={{ color: "var(--ink-3)" }}>
                    {item.meta} {item.date}
                  </span>
                </button>
              ))}
            </div>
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
                  Index:{" "}
                  <strong style={{ color: "var(--ink)" }}>
                    {ol.model_ready ? `Hybrid (${ol.indexed_vectors} vectors)` : "FTS5"}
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

      {/* Editorial Quick-Read Drawer when clicking any search hit or recent note */}
      {readingPath && (
        <div
          onClick={() => setReadingPath(null)}
          className="fixed inset-0 z-40 bg-black/25 flex justify-end"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl h-full border-l flex flex-col"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline-strong)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            <div
              className="px-6 py-4 border-b flex items-center justify-between gap-3"
              style={{ borderColor: "var(--hairline)" }}
            >
              <span className="text-xs font-mono truncate" style={{ color: "var(--ink-2)" }}>
                {readingPath}
              </span>
              <button
                onClick={() => setReadingPath(null)}
                className="p-1 rounded-md btn-ghost cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre
              className="flex-1 px-8 py-6 text-[12.5px] font-mono leading-relaxed whitespace-pre-wrap overflow-y-auto"
              style={{ color: "var(--ink)" }}
            >
              {readingContent}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
