import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Gauge,
  RefreshCw,
  Search,
  Stethoscope,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, McpHealthReport, McpSearchResponse } from "../types";
import { AgentIcon, StatusDot, StatusPill } from "./AgentIcon";

interface OverviewViewProps {
  snapshot: DashboardSnapshot;
  mcpHealth: McpHealthReport | null;
  onRefresh: () => void;
  onSyncAll: (agentId?: string) => void;
  onCheckMcp: () => void;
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
          <span className="text-[11px] font-mono text-slate-300">
            {pct}%
          </span>
        )}
      </div>

      <div className="h-2 rounded-full bg-slate-800/90 overflow-hidden">
        <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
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
  onSyncAll,
  onCheckMcp,
  checkingMcp,
  syncing,
}: OverviewViewProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<McpSearchResponse | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);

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

  const b = snapshot.budgets;
  const enabledAgents = snapshot.agents.filter((a) => a.enabled);
  const healthyAgents = enabledAgents.filter((a) => a.overall_status === "green");

  return (
    <div className="space-y-6">
      {/* Top Hero Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Overview & Health Telemetry
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Live OS-level wiring across {enabledAgents.length} enabled agents · zero LLM tokens spent syncing
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={onCheckMcp}
            disabled={checkingMcp}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141b2d] hover:bg-[#1a233a] border border-slate-700/80 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50"
          >
            <Stethoscope className={`w-3.5 h-3.5 text-sky-400 ${checkingMcp ? "animate-pulse" : ""}`} />
            {checkingMcp ? "Probing MCP…" : "Health Check MCP"}
          </button>
          <button
            onClick={() => onSyncAll()}
            disabled={syncing}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            Sync / Repair All
          </button>
        </div>
      </div>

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
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">
            Local MCP Server
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <Database className="w-4 h-4 text-sky-400 shrink-0" />
            <span className="text-sm font-semibold text-white truncate font-mono">
              {mcpHealth?.engine_active ?? snapshot.manifest.mcp_server.engine}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400 truncate">
            {mcpHealth
              ? mcpHealth.reachable
                ? `Reachable · ${mcpHealth.tool_count} tools · ${mcpHealth.latency_ms}ms`
                : mcpHealth.message
              : `Index: ${snapshot.manifest.mcp_server.index_dir}`}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80">
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">
            Vault Knowledge
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-white">{snapshot.memory_notes.length}</span>
            <span className="text-xs text-slate-400">
              notes · {snapshot.skills.length} skills · {snapshot.journals.length} logs
            </span>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#111623] border border-slate-800/80">
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">
            Active Task Claims
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-white">
              {snapshot.claims.filter((c) => c.status === "in_progress").length}
            </span>
            <span className="text-xs text-slate-400">
              {snapshot.conflicts.length > 0
                ? `${snapshot.conflicts.length} sync conflict(s)!`
                : "0 sync conflicts"}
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
            subtitle={`Lines: ${b.agents_md_lines}/${b.agents_md_line_limit} · Keep turn-time prompt lean`}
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
            Manifest-driven · {snapshot.agents.length} registered adapters
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {snapshot.agents.map((agent) => (
            <div
              key={agent.id}
              className={`p-4 rounded-xl border transition-all ${
                agent.enabled
                  ? "bg-[#111623] border-slate-800/90 hover:border-slate-700"
                  : "bg-[#0e121c] border-slate-800/50 opacity-75"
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
                        : "Not detected on this Mac"}
                    </div>
                  </div>
                </div>

                {agent.enabled && (
                  <button
                    onClick={() => onSyncAll(agent.id)}
                    disabled={syncing}
                    title={`Sync ${agent.display_name}`}
                    className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 border border-slate-700/80 cursor-pointer shrink-0"
                  >
                    Repair
                  </button>
                )}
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
                      {agent.last_journal_at ? agent.last_journal_at.slice(0, 16).replace("T", " ") : "None yet"}
                    </span>
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Live MCP Hybrid Search Tester */}
      <section className="p-4 rounded-xl bg-[#111623] border border-slate-800/80 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">Live MCP Vault Search Probe</h3>
          </div>
          {mcpHealth?.reachable && (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-mono">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {mcpHealth.engine_active} · {mcpHealth.tool_count} tools ready
            </span>
          )}
        </div>

        <form onSubmit={runSearch} className="flex gap-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Query ~/agent_vault via local MCP (e.g. 'Notion API pitfalls', 'Ollama MLX', 'ADR-001')…"
            className="flex-1 px-3 py-2 rounded-lg bg-[#0b0e16] border border-slate-700/80 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
          />
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
          >
            {searching ? "Querying…" : "Search MCP"}
          </button>
        </form>

        {searchErr && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
            {searchErr}
          </div>
        )}

        {searchRes && (
          <div className="space-y-2.5">
            <div className="text-[11px] text-slate-400 font-mono">
              Engine: <span className="text-sky-300">{searchRes.engine_used}</span> ·{" "}
              {searchRes.hits.length} ranked hit(s) · {searchRes.latency_ms}ms
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {searchRes.hits.slice(0, 6).map((hit) => (
                <div
                  key={hit.rel_path}
                  className="p-2.5 rounded-lg bg-[#0c101a] border border-slate-800"
                >
                  <div className="text-xs font-medium text-indigo-300 truncate">{hit.title}</div>
                  <div className="text-[10px] font-mono text-slate-500 truncate">{hit.rel_path}</div>
                  <div className="text-[11px] text-slate-300 mt-1 line-clamp-2">{hit.snippet}</div>
                </div>
              ))}
            </div>
            {searchRes.raw_mcp_output && (
              <details className="text-[11px]">
                <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
                  View live MCP JSON-RPC tool output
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
