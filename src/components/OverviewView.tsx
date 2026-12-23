import React, { useState } from "react";
import { Download, RefreshCw, Search, Stethoscope } from "lucide-react";
import { api } from "../api";
import type { AgentHealthCard, DashboardSnapshot, McpHealthReport, McpSearchResponse } from "../types";
import { AgentIcon, StatusDot, StatusIndicator } from "./AgentIcon";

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
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    snapshot.agents.find((a) => a.enabled)?.id ?? snapshot.agents[0]?.id ?? ""
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<McpSearchResponse | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [pullingModel, setPullingModel] = useState(false);

  const selectedAgent: AgentHealthCard | undefined =
    snapshot.agents.find((a) => a.id === selectedAgentId) ?? snapshot.agents[0];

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
      const msg = await api.pullOllamaModel(
        snapshot.manifest.mcp_server.embedding_model || "nomic-embed-text"
      );
      await onRefresh();
      onNotify(msg);
    } catch (e) {
      onNotify(`Could not pull embedding model: ${String(e)}`);
    } finally {
      setPullingModel(false);
    }
  };

  const b = snapshot.budgets;
  const ol = snapshot.ollama_status;
  const totalCap = Math.max(b.baseline_verbose_per_turn_tokens, b.total_per_turn_tokens_est, 1);
  const agentsPct = Math.min(100, (b.agents_md_tokens_est / totalCap) * 100);
  const mcpPct = Math.min(100 - agentsPct, (b.mcp_schema_tokens_est / totalCap) * 100);
  const savingsPct = Math.round(
    ((b.baseline_verbose_per_turn_tokens - b.total_per_turn_tokens_est) /
      Math.max(1, b.baseline_verbose_per_turn_tokens)) *
      100
  );

  const hermesMemPct = Math.min(100, Math.round((b.hermes_memory_chars / b.hermes_memory_limit) * 100));
  const hermesUsrPct = Math.min(100, Math.round((b.hermes_user_chars / b.hermes_user_limit) * 100));

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold" style={{ color: "var(--ink)" }}>
            Overview
          </h1>
          <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
            Keep your rules, skills, and local memory search synchronized across every coding agent on this Mac.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={onCheckMcp}
            disabled={checkingMcp}
            className="h-8 px-3 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface)",
              borderColor: "var(--hairline)",
              color: "var(--ink)",
            }}
          >
            <Stethoscope className="w-3.5 h-3.5" style={{ color: "var(--ink-2)" }} />
            <span>{checkingMcp ? "Checking MCP…" : "Check search health"}</span>
          </button>
          <button
            onClick={onAutoDiscoverSyncAll}
            disabled={syncing}
            className="h-8 px-3.5 rounded-md text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span>{syncing ? "Syncing…" : "Sync all detected"}</span>
          </button>
        </div>
      </div>

      {/* Newly detected agents strip (calm, functional, direct action) */}
      {snapshot.unconnected_detected.length > 0 && (
        <div
          className="px-4 py-3 rounded-lg border flex flex-wrap items-center justify-between gap-3"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--hairline-strong)",
          }}
        >
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span
              className="inline-block w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: "var(--ok)" }}
            />
            <span className="font-medium" style={{ color: "var(--ink)" }}>
              {snapshot.unconnected_detected.length} installed{" "}
              {snapshot.unconnected_detected.length === 1 ? "agent is" : "agents are"} not connected yet:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {snapshot.unconnected_detected.map((a) => (
                <button
                  key={a.id}
                  onClick={() => onConnectAgent(a.id)}
                  disabled={syncing}
                  className="h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-85 disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                >
                  <AgentIcon icon={a.icon} className="w-3.5 h-3.5" />
                  <span>Connect {a.display_name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SIGNATURE ELEMENT: Live Per-Turn Context Budget Instrument */}
      <section
        className="p-5 rounded-lg border space-y-5"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <div className="text-xs font-medium" style={{ color: "var(--ink-2)" }}>
              Fixed context overhead per agent turn
            </div>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="text-3xl font-semibold tabular" style={{ color: "var(--ink)" }}>
                {b.total_per_turn_tokens_est.toLocaleString()} tokens
              </span>
              {savingsPct > 0 && (
                <span className="text-xs font-medium tabular" style={{ color: "var(--ok)" }}>
                  {savingsPct}% lower than unoptimized setup (saves{" "}
                  {b.tokens_saved_per_100_turns.toLocaleString()} tokens / 100 turns)
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span style={{ color: "var(--ink-2)" }}>
              Search index:{" "}
              <strong className="font-medium" style={{ color: "var(--ink)" }}>
                {ol.model_ready
                  ? `Hybrid FTS5 + ${ol.active_model}`
                  : "SQLite FTS5"}
              </strong>{" "}
              <span className="tabular" style={{ color: "var(--ink-3)" }}>
                ({ol.indexed_vectors}/{ol.indexed_notes} vectors)
              </span>
            </span>
            {ol.ollama_running && !ol.model_ready ? (
              <button
                onClick={handlePullEmbed}
                disabled={pullingModel}
                className="h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                style={{
                  borderColor: "var(--accent)",
                  color: "var(--accent)",
                  backgroundColor: "var(--accent-soft)",
                }}
              >
                <Download className="w-3 h-3" />
                <span>{pullingModel ? "Pulling…" : "Enable Ollama vectors"}</span>
              </button>
            ) : (
              <button
                onClick={onReindex}
                className="text-xs font-medium cursor-pointer hover:underline"
                style={{ color: "var(--accent)" }}
              >
                Refresh index
              </button>
            )}
          </div>
        </div>

        {/* Proportional segmented bar */}
        <div className="space-y-2">
          <div
            className="h-2.5 w-full rounded-full overflow-hidden flex"
            style={{ backgroundColor: "var(--surface-subtle)" }}
          >
            <div
              style={{ width: `${agentsPct}%`, backgroundColor: "var(--accent)" }}
              title={`AGENTS.md: ~${b.agents_md_tokens_est} tokens`}
            />
            <div
              style={{ width: `${mcpPct}%`, backgroundColor: "var(--ok)" }}
              title={`MCP tool schemas: ~${b.mcp_schema_tokens_est} tokens`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 text-xs tabular">
            <div className="flex flex-wrap items-center gap-5">
              <span className="inline-flex items-center gap-1.5" style={{ color: "var(--ink-2)" }}>
                <span
                  className="w-2.5 h-2.5 rounded-xs inline-block"
                  style={{ backgroundColor: "var(--accent)" }}
                />
                AGENTS.md: <strong style={{ color: "var(--ink)" }}>{b.agents_md_tokens_est} tok</strong> ({b.agents_md_lines} lines)
              </span>
              <span className="inline-flex items-center gap-1.5" style={{ color: "var(--ink-2)" }}>
                <span
                  className="w-2.5 h-2.5 rounded-xs inline-block"
                  style={{ backgroundColor: "var(--ok)" }}
                />
                MCP schemas:{" "}
                <strong style={{ color: "var(--ink)" }}>{b.mcp_schema_tokens_est} tok</strong> (
                {snapshot.manifest.mcp_server.engine === "basic-memory" ? "16 tools" : "4 multiplexed tools"})
              </span>
            </div>
            <span style={{ color: "var(--ink-3)" }}>
              Baseline reference: {b.baseline_verbose_per_turn_tokens.toLocaleString()} tok/turn
            </span>
          </div>
        </div>

        {/* Hermes compact limits — quiet inline row */}
        <div
          className="pt-4 border-t grid grid-cols-1 md:grid-cols-2 gap-6"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span style={{ color: "var(--ink-2)" }}>Hermes MEMORY.md compact limit</span>
              <span
                className="tabular font-medium"
                style={{ color: b.hermes_memory_over_budget ? "var(--err)" : "var(--ink)" }}
              >
                {b.hermes_memory_chars.toLocaleString()} / {b.hermes_memory_limit.toLocaleString()} chars
              </span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: "var(--surface-subtle)" }}>
              <div
                className="h-full rounded-full"
                style={{
                  width: `${hermesMemPct}%`,
                  backgroundColor: b.hermes_memory_over_budget
                    ? "var(--err)"
                    : hermesMemPct > 85
                    ? "var(--warn)"
                    : "var(--ink)",
                }}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span style={{ color: "var(--ink-2)" }}>Hermes USER.md compact limit</span>
              <span
                className="tabular font-medium"
                style={{ color: b.hermes_user_over_budget ? "var(--err)" : "var(--ink)" }}
              >
                {b.hermes_user_chars.toLocaleString()} / {b.hermes_user_limit.toLocaleString()} chars
              </span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: "var(--surface-subtle)" }}>
              <div
                className="h-full rounded-full"
                style={{
                  width: `${hermesUsrPct}%`,
                  backgroundColor: b.hermes_user_over_budget
                    ? "var(--err)"
                    : hermesUsrPct > 85
                    ? "var(--warn)"
                    : "var(--ink)",
                }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Master-Detail Connected Agents Table + Right Inspector */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold" style={{ color: "var(--ink)" }}>
            Agent wiring status
          </h2>
          <span className="text-xs tabular" style={{ color: "var(--ink-3)" }}>
            {snapshot.agents.filter((a) => a.overall_status === "green").length} of{" "}
            {snapshot.agents.filter((a) => a.enabled).length} enabled agents healthy
          </span>
        </div>

        <div
          className="rounded-lg border overflow-hidden grid grid-cols-1 lg:grid-cols-12"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          {/* Left Precision Table */}
          <div className="lg:col-span-8 overflow-x-auto border-b lg:border-b-0 lg:border-r" style={{ borderColor: "var(--hairline)" }}>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    borderColor: "var(--hairline)",
                    backgroundColor: "var(--surface-subtle)",
                    color: "var(--ink-2)",
                  }}
                >
                  <th className="py-2.5 px-4 font-medium">Agent</th>
                  <th className="py-2.5 px-3 font-medium">Rules</th>
                  <th className="py-2.5 px-3 font-medium">Skills</th>
                  <th className="py-2.5 px-3 font-medium">Memory</th>
                  <th className="py-2.5 px-3 font-medium">MCP</th>
                  <th className="py-2.5 px-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                {snapshot.agents.map((a) => {
                  const isSel = selectedAgent?.id === a.id;
                  return (
                    <tr
                      key={a.id}
                      onClick={() => setSelectedAgentId(a.id)}
                      className="cursor-pointer transition-colors"
                      style={{
                        backgroundColor: isSel ? "var(--accent-soft)" : "transparent",
                        borderColor: "var(--hairline)",
                      }}
                    >
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-2.5">
                          <StatusDot status={a.overall_status} />
                          <AgentIcon icon={a.icon} className="w-3.5 h-3.5 shrink-0" />
                          <div className="min-w-0">
                            <div className="font-medium truncate" style={{ color: "var(--ink)" }}>
                              {a.display_name}
                            </div>
                            <div className="text-[11px] truncate" style={{ color: "var(--ink-3)" }}>
                              {a.detected ? (a.enabled ? "Connected" : "Installed, not connected") : "Not installed"}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusIndicator status={a.enabled ? a.rules_status : "na"} />
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusIndicator
                          status={a.enabled ? a.skills_status : "na"}
                          label={a.enabled && a.linked_skills_count > 0 ? String(a.linked_skills_count) : undefined}
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusIndicator status={a.enabled ? a.memory_status : "na"} />
                      </td>
                      <td className="py-2.5 px-3">
                        <StatusIndicator status={a.enabled ? a.mcp_status : "na"} />
                      </td>
                      <td className="py-2.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        {a.enabled ? (
                          <button
                            onClick={() => onSyncAll(a.id)}
                            disabled={syncing}
                            className="text-xs font-medium cursor-pointer hover:underline disabled:opacity-50"
                            style={{ color: "var(--accent)" }}
                          >
                            Repair
                          </button>
                        ) : a.detected ? (
                          <button
                            onClick={() => onConnectAgent(a.id)}
                            disabled={syncing}
                            className="text-xs font-medium cursor-pointer hover:underline disabled:opacity-50"
                            style={{ color: "var(--ok)" }}
                          >
                            Connect
                          </button>
                        ) : (
                          <span className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                            —
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Right Detail Inspector */}
          <div className="lg:col-span-4 p-4 space-y-4 text-xs" style={{ backgroundColor: "var(--surface-subtle)" }}>
            {selectedAgent ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                      {selectedAgent.display_name}
                    </div>
                    <div className="text-[11px] font-mono mt-0.5 truncate" style={{ color: "var(--ink-3)" }}>
                      {selectedAgent.cli_path ?? selectedAgent.detected_paths_found[0] ?? "Not detected on disk"}
                    </div>
                  </div>
                  <StatusIndicator
                    status={selectedAgent.overall_status}
                    label={selectedAgent.enabled ? (selectedAgent.overall_status === "green" ? "Healthy" : "Needs sync") : "Disabled"}
                  />
                </div>

                <dl className="space-y-2.5 pt-2 border-t" style={{ borderColor: "var(--hairline)" }}>
                  <div>
                    <dt className="font-medium" style={{ color: "var(--ink-2)" }}>Rules</dt>
                    <dd className="mt-0.5" style={{ color: "var(--ink)" }}>{selectedAgent.rules_detail}</dd>
                    {selectedAgent.rules_targets.map((t) => (
                      <dd key={t} className="font-mono text-[11px] truncate mt-0.5" style={{ color: "var(--ink-3)" }}>
                        {t}
                      </dd>
                    ))}
                  </div>
                  <div>
                    <dt className="font-medium" style={{ color: "var(--ink-2)" }}>Skills</dt>
                    <dd className="mt-0.5" style={{ color: "var(--ink)" }}>{selectedAgent.skills_detail}</dd>
                  </div>
                  <div>
                    <dt className="font-medium" style={{ color: "var(--ink-2)" }}>Memory</dt>
                    <dd className="mt-0.5" style={{ color: "var(--ink)" }}>{selectedAgent.memory_detail}</dd>
                  </div>
                  <div>
                    <dt className="font-medium" style={{ color: "var(--ink-2)" }}>MCP config</dt>
                    <dd className="mt-0.5" style={{ color: "var(--ink)" }}>{selectedAgent.mcp_detail}</dd>
                    {selectedAgent.mcp_targets.map((t) => (
                      <dd key={t} className="font-mono text-[11px] truncate mt-0.5" style={{ color: "var(--ink-3)" }}>
                        {t}
                      </dd>
                    ))}
                  </div>
                  <div>
                    <dt className="font-medium" style={{ color: "var(--ink-2)" }}>Last journal entry</dt>
                    <dd className="mt-0.5 tabular" style={{ color: "var(--ink)" }}>
                      {selectedAgent.last_journal_at
                        ? selectedAgent.last_journal_at.slice(0, 16).replace("T", " ")
                        : "None recorded"}
                    </dd>
                  </div>
                </dl>
              </>
            ) : (
              <div style={{ color: "var(--ink-3)" }}>Select an agent to inspect its paths.</div>
            )}
          </div>
        </div>
      </section>

      {/* Live Vault Search Testbench */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold" style={{ color: "var(--ink)" }}>
            Test local vault search
          </h2>
          {mcpHealth && (
            <span className="text-xs tabular" style={{ color: mcpHealth.reachable ? "var(--ok)" : "var(--err)" }}>
              {mcpHealth.reachable
                ? `${mcpHealth.tool_count} MCP tools ready (${mcpHealth.latency_ms} ms)`
                : mcpHealth.message}
            </span>
          )}
        </div>

        <form onSubmit={runSearch} className="flex gap-2">
          <div className="relative flex-1">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: "var(--ink-3)" }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Query your vault by meaning or exact keyword (e.g. Notion rate limit, Ollama MLX)…"
              className="w-full h-9 pl-9 pr-3 rounded-md border text-xs"
              style={{
                backgroundColor: "var(--surface)",
                borderColor: "var(--hairline)",
                color: "var(--ink)",
              }}
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="h-9 px-4 rounded-md text-xs font-medium text-white cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--ink)" }}
          >
            {searching ? "Searching…" : "Search"}
          </button>
        </form>

        {searchErr && (
          <div className="p-3 rounded-md text-xs" style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}>
            {searchErr}
          </div>
        )}

        {searchRes && (
          <div
            className="rounded-lg border divide-y overflow-hidden"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            <div
              className="px-4 py-2 text-[11px] flex items-center justify-between tabular"
              style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
            >
              <span>{searchRes.search_mode}</span>
              <span>
                {searchRes.hits.length} results in {searchRes.latency_ms} ms
              </span>
            </div>
            {searchRes.hits.slice(0, 6).map((hit) => (
              <div key={hit.rel_path} className="px-4 py-3 space-y-1" style={{ borderColor: "var(--hairline)" }}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-xs font-semibold truncate" style={{ color: "var(--ink)" }}>
                    {hit.title}
                  </span>
                  <span className="text-[11px] tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                    {hit.match_mode}
                    {hit.semantic_sim ? ` (${Math.round(hit.semantic_sim * 100)}%)` : ""}
                  </span>
                </div>
                <div className="text-[11px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                  {hit.rel_path}
                </div>
                <div className="text-xs line-clamp-2 max-w-[75ch]" style={{ color: "var(--ink-2)" }}>
                  {hit.snippet}
                </div>
              </div>
            ))}
            {searchRes.raw_mcp_output && (
              <details className="px-4 py-2.5 text-xs" style={{ borderColor: "var(--hairline)" }}>
                <summary className="cursor-pointer font-medium" style={{ color: "var(--ink-2)" }}>
                  View exact MCP tool payload ({Math.ceil(searchRes.raw_mcp_output.length / 4)} est. tokens)
                </summary>
                <pre
                  className="mt-2 p-3 rounded-md text-[11px] font-mono overflow-x-auto whitespace-pre-wrap"
                  style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
                >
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
