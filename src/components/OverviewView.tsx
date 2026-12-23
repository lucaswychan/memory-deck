import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  Gauge,
  PlugZap,
  RefreshCw,
  Search,
  Sparkles,
  Stethoscope,
  Zap,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, McpHealthReport, McpSearchResponse } from "../types";
import { AgentIcon, StatusDot, StatusPill } from "./AgentIcon";

interface OverviewViewProps {
  snapshot: DashboardSnapshot;
  mcpHealth: McpHealthReport | null;
  onRefresh: () => Promise<void>;
  onSyncAll: (agentId?: string) => void;
  onAutoDiscoverSyncAll: () => void;
  onConnectAgent: (agentId: string) => void;
  onCheckMcp: () => void;
  onReindex: () => void;
  onNotify: (msg: string) => void;
  checkingMcp: boolean;
  syncing: boolean;
}

function BudgetMeter({
  title,
  subtitle,
  current,
  limit,
  unit,
  extra,
}: {
  title: string;
  subtitle: string;
  current: number;
  limit: number;
  unit: string;
  extra?: string;
}) {
  const pct = Math.min(100, Math.round((current / Math.max(1, limit)) * 100));
  const over = current > limit;
  const near = !over && pct >= 85;
  const barColor = over
    ? "bg-rose-500"
    : near
    ? "bg-amber-400"
    : "bg-gradient-to-r from-indigo-500 to-sky-400";

  return (
    <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-slate-100">{title}</div>
          <div className="text-[11px] text-slate-400">{subtitle}</div>
        </div>
        {over ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/15 text-rose-300 border border-rose-500/30">
            <AlertTriangle className="w-3 h-3" /> OVER LIMIT
          </span>
        ) : (
          <span className="text-[11px] font-mono text-slate-300">{pct}%</span>
        )}
      </div>

      <div className="h-2 rounded-full bg-slate-800/90 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-[11px] font-mono">
        <span className={over ? "text-rose-300 font-semibold" : "text-slate-300"}>
          {current.toLocaleString()} / {limit.toLocaleString()} {unit}
        </span>
        {extra && <span className="text-slate-500">{extra}</span>}
      </div>
    </div>
  );
}

export function OverviewView({
  snapshot,
  mcpHealth,
  onRefresh,
  onSyncAll,
  onAutoDiscoverSyncAll,
  onConnectAgent,
  onCheckMcp,
  onReindex,
  onNotify,
  checkingMcp,
  syncing,
}: OverviewViewProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<McpSearchResponse | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [pullingModel, setPullingModel] = useState(false);

  const runSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setSearchErr(null);
    try {
      const res = await api.searchMcp(searchQuery.trim());
      setSearchRes(res);
    } catch (err) {
      setSearchErr(String(err));
    } finally {
      setSearching(false);
    }
  };

  const handlePullEmbed = async () => {
    setPullingModel(true);
    try {
      const msg = await api.pullOllamaModel(snapshot.manifest.mcp_server.embedding_model || "nomic-embed-text");
      await onRefresh();
      onNotify(msg);
    } catch (e) {
      onNotify(`Ollama pull failed: ${String(e)}`);
    } finally {
      setPullingModel(false);
    }
  };

  const b = snapshot.budgets;
  const enabledAgents = snapshot.agents.filter((a) => a.enabled);
  const healthyAgents = enabledAgents.filter((a) => a.overall_status === "green");
  const ol = snapshot.ollama_status;

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Overview & Health Telemetry
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Native Rust Hybrid Memory Bank · zero-token OS wiring across {enabledAgents.length} connected agent(s)
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={onCheckMcp}
            disabled={checkingMcp}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141b2d] hover:bg-[#1a233a] border border-slate-700/80 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
          >
            <Stethoscope className={`w-3.5 h-3.5 text-sky-400 ${checkingMcp ? "animate-pulse" : ""}`} />
            {checkingMcp ? "Probing MCP…" : "Probe Hybrid MCP"}
          </button>
          <button
            onClick={() => onSyncAll()}
            disabled={syncing}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141b2d] hover:bg-[#1a233a] border border-slate-700/80 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-indigo-400 ${syncing ? "animate-spin" : ""}`} />
            Repair Enabled
          </button>
          <button
            onClick={onAutoDiscoverSyncAll}
            disabled={syncing}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 text-xs font-semibold text-white shadow-md shadow-indigo-950/40 cursor-pointer disabled:opacity-50"
          >
            <Zap className="w-3.5 h-3.5" />
            1-Click Sync All Detected
          </button>
        </div>
      </div>

      {/* NEW AGENT AUTO-DISCOVERY SPOTLIGHT BANNER */}
      {snapshot.unconnected_detected.length > 0 && (
        <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-500/12 via-sky-500/10 to-indigo-500/12 border border-emerald-500/35 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
              <PlugZap className="w-4 h-4" />
              <span>
                {snapshot.unconnected_detected.length} Newly Detected Agent
                {snapshot.unconnected_detected.length > 1 ? "s" : ""} Ready to Connect!
              </span>
            </div>
            <p className="text-[11px] text-slate-300">
              Installed on this Mac and not yet synced to your unified memory bank — connect any agent in 1 click (backup-first):
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {snapshot.unconnected_detected.map((agent) => (
                <button
                  key={agent.id}
                  onClick={() => onConnectAgent(agent.id)}
                  disabled={syncing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-400/40 text-emerald-200 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  <AgentIcon icon={agent.icon} className="w-3.5 h-3.5" />
                  <span>Connect {agent.display_name}</span>
                </button>
              ))}
            </div>
          </div>

          <button
            onClick={onAutoDiscoverSyncAll}
            disabled={syncing}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-50"
          >
            Connect All ({snapshot.unconnected_detected.length})
          </button>
        </div>
      )}

      {/* KPI Summary Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80">
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">
            Agents Healthy
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-white">
              {healthyAgents.length}/{enabledAgents.length}
            </span>
            <span className="text-xs text-emerald-400">
              ({snapshot.agents.filter((a) => a.detected).length} detected)
            </span>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80">
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold flex items-center justify-between">
            <span>Native Hybrid MCP</span>
            <button
              onClick={onReindex}
              className="text-[10px] text-sky-400 hover:text-sky-300 font-normal normal-case cursor-pointer"
            >
              Re-index
            </button>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <Cpu className="w-4 h-4 text-sky-400 shrink-0" />
            <span className="text-sm font-semibold text-white truncate font-mono">
              {ol.model_ready ? "FTS5 + Ollama RRF" : snapshot.manifest.mcp_server.engine}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400 flex items-center justify-between gap-2">
            <span className="truncate">
              {ol.model_ready
                ? `${ol.active_model} · ${ol.indexed_vectors}/${ol.indexed_notes} vec`
                : ol.ollama_running
                ? "FTS5 ready (no embed model)"
                : "FTS5 BM25 ready (0 deps)"}
            </span>
            {ol.ollama_running && !ol.model_ready && (
              <button
                onClick={handlePullEmbed}
                disabled={pullingModel}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px] cursor-pointer shrink-0"
              >
                <Download className="w-2.5 h-2.5" />
                {pullingModel ? "Pulling…" : "Pull Embed"}
              </button>
            )}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80">
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">
            Unified Knowledge
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-white">
              {snapshot.knowledge_graph.nodes.length}
            </span>
            <span className="text-xs text-slate-400">
              notes · {snapshot.knowledge_graph.edges.length} links · {snapshot.skills.length} skills
            </span>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80">
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">
            Sync & Claims Safety
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-white">
              {snapshot.claims.filter((c) => c.status === "in_progress").length}
            </span>
            <span className="text-xs text-slate-400">
              locks ·{" "}
              <span className={snapshot.conflicts.length > 0 ? "text-rose-400" : "text-emerald-400"}>
                {snapshot.conflicts.length} conflicts
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* Token & Character Budget Gauges */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Gauge className="w-4 h-4 text-indigo-400" />
          <h3 className="text-sm font-semibold text-white">
            Token & Hermes Character Budget Gauges
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <BudgetMeter
            title="AGENTS.md (Global Contract)"
            subtitle={`Lines: ${b.agents_md_lines}/${b.agents_md_line_limit} · Lean turn-time prompt`}
            current={b.agents_md_tokens_est}
            limit={b.agents_md_token_limit}
            unit="est tokens"
            extra={`${b.agents_md_chars.toLocaleString()} chars`}
          />
          <BudgetMeter
            title="Hermes MEMORY.md Compact"
            subtitle="Compiled from ## Hermes Compact Summary"
            current={b.hermes_memory_chars}
            limit={b.hermes_memory_limit}
            unit="chars"
            extra={`Full note ~${b.memory_md_tokens_est} tok`}
          />
          <BudgetMeter
            title="Hermes USER.md Compact"
            subtitle="Compiled from ## Hermes Compact Summary"
            current={b.hermes_user_chars}
            limit={b.hermes_user_limit}
            unit="chars"
            extra={`Full note ~${b.user_md_tokens_est} tok`}
          />
        </div>
      </section>

      {/* Live Agent Connection Cards */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Live Agent Connection Cards</h3>
          <span className="text-xs text-slate-400">
            Manifest-driven · {snapshot.agents.length} built-in & custom adapters
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {snapshot.agents.map((agent) => (
            <div
              key={agent.id}
              className={`p-4 rounded-xl border transition-all ${
                agent.enabled
                  ? "bg-[#111623] border-slate-800/90 hover:border-slate-700"
                  : agent.detected
                  ? "bg-[#101826] border-emerald-500/30 hover:border-emerald-400/50"
                  : "bg-[#0e121c] border-slate-800/50 opacity-70"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-slate-800/90 border border-slate-700/70 flex items-center justify-center text-sky-300 shrink-0">
                    <AgentIcon icon={agent.icon} className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <StatusDot status={agent.overall_status} />
                      <h4 className="text-sm font-semibold text-white truncate">
                        {agent.display_name}
                      </h4>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 truncate">
                      {agent.detected
                        ? agent.cli_path ?? agent.detected_paths_found[0] ?? "Detected"
                        : "Not installed yet"}
                    </div>
                  </div>
                </div>

                {agent.enabled ? (
                  <button
                    onClick={() => onSyncAll(agent.id)}
                    disabled={syncing}
                    className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 border border-slate-700/80 cursor-pointer shrink-0"
                  >
                    Repair
                  </button>
                ) : agent.detected ? (
                  <button
                    onClick={() => onConnectAgent(agent.id)}
                    disabled={syncing}
                    className="px-2.5 py-1 rounded-md bg-emerald-600/25 hover:bg-emerald-600/40 text-[11px] text-emerald-200 border border-emerald-500/40 font-medium cursor-pointer shrink-0"
                  >
                    Connect
                  </button>
                ) : null}
              </div>

              <div className="mt-3.5 flex flex-wrap gap-1.5">
                <StatusPill status={agent.rules_status} label="Rules" />
                <StatusPill status={agent.skills_status} label={`Skills (${agent.linked_skills_count})`} />
                <StatusPill status={agent.memory_status} label="Memory" />
                <StatusPill status={agent.mcp_status} label="MCP" />
              </div>

              <div className="mt-3 pt-2.5 border-t border-slate-800/70 space-y-1 text-[11px] text-slate-400">
                <div className="truncate" title={agent.mcp_detail}>
                  <span className="text-slate-500">MCP:</span> {agent.mcp_detail}
                </div>
                <div className="truncate" title={agent.skills_detail}>
                  <span className="text-slate-500">Skills:</span> {agent.skills_detail}
                </div>
                <div className="flex items-center gap-1 text-slate-500 pt-0.5">
                  <Clock className="w-3 h-3" />
                  <span>
                    Last journal:{" "}
                    <span className="font-mono text-slate-300">
                      {agent.last_journal_at
                        ? agent.last_journal_at.slice(0, 16).replace("T", " ")
                        : "None yet"}
                    </span>
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Live Hybrid Vault Search Tester */}
      <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">
              Live Hybrid MCP Search Probe (SQLite FTS5 + Local Ollama RRF)
            </h3>
          </div>
          {mcpHealth?.reachable && (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-mono">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {mcpHealth.engine_active} · {mcpHealth.tool_count} tools · {mcpHealth.latency_ms}ms
            </span>
          )}
        </div>

        <form onSubmit={runSearch} className="flex gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Try conceptual or exact search (e.g. 'how to avoid rate limiting in Notion', 'Apple silicon local model', 'ADR-001')…"
            className="flex-1 px-3 py-2 rounded-lg bg-[#0b0e16] border border-slate-700/80 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
          >
            {searching ? "Querying…" : "Hybrid Search"}
          </button>
        </form>

        {searchErr && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
            {searchErr}
          </div>
        )}

        {searchRes && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-mono">
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                <span className="text-sky-300">{searchRes.search_mode}</span>
              </span>
              <span>
                {searchRes.hits.length} hit(s) · {searchRes.latency_ms}ms
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {searchRes.hits.slice(0, 6).map((hit) => (
                <div
                  key={hit.rel_path}
                  className="p-2.5 rounded-lg bg-[#0c101a] border border-slate-800"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-indigo-300 truncate">{hit.title}</div>
                    <span
                      className={`text-[9px] font-mono uppercase px-1.5 py-0.5 rounded shrink-0 ${
                        hit.match_mode === "hybrid"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : hit.match_mode === "semantic"
                          ? "bg-violet-500/20 text-violet-300"
                          : "bg-sky-500/15 text-sky-300"
                      }`}
                    >
                      {hit.match_mode}
                      {hit.semantic_sim ? ` ${(hit.semantic_sim * 100).toFixed(0)}%` : ""}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 truncate">{hit.rel_path}</div>
                  <div className="text-[11px] text-slate-300 mt-1 line-clamp-2">{hit.snippet}</div>
                </div>
              ))}
            </div>
            {searchRes.raw_mcp_output && (
              <details className="text-[11px]">
                <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
                  Inspect raw MCP stdio JSON-RPC response
                </summary>
                <pre className="mt-1.5 p-2.5 rounded-lg bg-black/50 border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-48 whitespace-pre-wrap">
                  {searchRes.raw_mcp_output}
                </pre>
              </details>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
