import React, { useEffect, useState } from "react";
import { ExternalLink, GitCommitHorizontal, Power, RefreshCw, Stethoscope } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, McpHealthReport } from "../types";
import { AgentIcon, StatusDot } from "./AgentIcon";

export function TrayPopover() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [mcpHealth, setMcpHealth] = useState<McpHealthReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = async () => {
    try {
      const s = await api.getSnapshot();
      setSnapshot(s);
    } catch (e) {
      setToast(String(e));
    }
  };

  useEffect(() => {
    // Sync theme with main window preference
    if (localStorage.getItem("memorydeck-theme") === "dark") {
      document.documentElement.classList.add("dark");
    }
    load();
    const unsubs: Array<() => void> = [];
    api.onTrayOpened(() => load()).then((u) => unsubs.push(u));
    api.onVaultChanged(() => load()).then((u) => unsubs.push(u));
    api.onTraySyncComplete(() => load()).then((u) => unsubs.push(u));
    return () => unsubs.forEach((u) => u());
  }, []);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const handleAutoSync = async () => {
    setBusy("sync");
    try {
      const rep = await api.autoDiscoverSyncAll();
      flash(`Synced ${rep.synced_agents} agents (${rep.errors} errors)`);
      await load();
    } catch (e) {
      flash(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleConnect = async (agentId: string) => {
    setBusy(agentId);
    try {
      await api.connectAgentOneClick(agentId);
      flash(`Connected ${agentId}`);
      await load();
    } catch (e) {
      flash(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleHealth = async () => {
    setBusy("mcp");
    try {
      const rep = await api.checkMcpHealth();
      setMcpHealth(rep);
      flash(rep.reachable ? `MCP ready (${rep.tool_count} tools, ${rep.latency_ms} ms)` : rep.message);
    } catch (e) {
      flash(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSnapshot = async () => {
    setBusy("git");
    try {
      const msg = await api.gitSnapshot("memorydeck");
      flash(msg);
      await load();
    } catch (e) {
      flash(String(e));
    } finally {
      setBusy(null);
    }
  };

  const b = snapshot?.budgets;

  return (
    <div
      className="h-screen w-screen flex flex-col border rounded-xl overflow-hidden"
      style={{ backgroundColor: "var(--canvas)", borderColor: "var(--hairline-strong)", color: "var(--ink)" }}
    >
      {/* Header */}
      <div
        className="px-4 py-3 border-b flex items-center justify-between"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div>
          <div className="text-[13px] font-semibold">MemoryDeck</div>
          <div className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
            {snapshot?.config.hostname ?? "Mac"} ({b ? `${b.total_per_turn_tokens_est} tok/turn` : "…"})
          </div>
        </div>
        <button
          onClick={() => api.openMainDashboard()}
          className="h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
          style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink)" }}
        >
          <span>Open</span>
          <ExternalLink className="w-3 h-3" />
        </button>
      </div>

      {toast && (
        <div
          className="mx-3 mt-2 px-3 py-1.5 rounded-md text-xs border"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline-strong)", color: "var(--ink)" }}
        >
          {toast}
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
        {snapshot && snapshot.unconnected_detected.length > 0 && (
          <div
            className="p-2.5 rounded-md border space-y-1.5"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline-strong)" }}
          >
            <div className="text-xs font-medium" style={{ color: "var(--ink)" }}>
              New agent detected
            </div>
            <div className="flex flex-wrap gap-1.5">
              {snapshot.unconnected_detected.map((a) => (
                <button
                  key={a.id}
                  onClick={() => handleConnect(a.id)}
                  disabled={busy !== null}
                  className="h-6 px-2 rounded border text-[11px] font-medium cursor-pointer"
                  style={{
                    backgroundColor: "var(--ok-soft)",
                    borderColor: "var(--hairline)",
                    color: "var(--ok)",
                  }}
                >
                  Connect {a.display_name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div
          className="rounded-md border divide-y overflow-hidden"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          {snapshot?.agents
            .filter((a) => a.enabled)
            .map((a) => (
              <div
                key={a.id}
                className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                style={{ borderColor: "var(--hairline)" }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <StatusDot status={a.overall_status} />
                  <AgentIcon icon={a.icon} className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-medium truncate">{a.display_name}</span>
                </div>
                <span className="text-[11px] tabular shrink-0" style={{ color: "var(--ink-3)" }}>
                  {a.linked_skills_count} skills
                </span>
              </div>
            ))}
        </div>

        {b && (
          <div
            className="px-3 py-2.5 rounded-md border space-y-1.5 text-xs tabular"
            style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
          >
            <div className="flex justify-between">
              <span style={{ color: "var(--ink-2)" }}>Hermes MEMORY.md</span>
              <span style={{ color: b.hermes_memory_over_budget ? "var(--err)" : "var(--ink)" }}>
                {b.hermes_memory_chars} / {b.hermes_memory_limit}
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: "var(--ink-2)" }}>Hermes USER.md</span>
              <span style={{ color: b.hermes_user_over_budget ? "var(--err)" : "var(--ink)" }}>
                {b.hermes_user_chars} / {b.hermes_user_limit}
              </span>
            </div>
          </div>
        )}

        {mcpHealth && (
          <div className="px-1 text-[11px] tabular flex justify-between" style={{ color: "var(--ink-2)" }}>
            <span>MCP search</span>
            <span style={{ color: mcpHealth.reachable ? "var(--ok)" : "var(--err)" }}>
              {mcpHealth.reachable ? `${mcpHealth.tool_count} tools (${mcpHealth.latency_ms} ms)` : "Offline"}
            </span>
          </div>
        )}
      </div>

      <div
        className="p-3 border-t space-y-2"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={handleAutoSync}
            disabled={busy !== null}
            className="h-8 px-2.5 rounded-md text-xs font-medium text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy === "sync" ? "animate-spin" : ""}`} />
            <span>Sync all</span>
          </button>
          <button
            onClick={handleHealth}
            disabled={busy !== null}
            className="h-8 px-2.5 rounded-md border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)", color: "var(--ink)" }}
          >
            <Stethoscope className="w-3.5 h-3.5" />
            <span>Check MCP</span>
          </button>
        </div>

        <div className="flex items-center justify-between pt-0.5 text-[11px]">
          {snapshot?.config.machine_role === "primary_historian" ? (
            <button
              onClick={handleSnapshot}
              disabled={busy !== null}
              className="inline-flex items-center gap-1 cursor-pointer hover:underline"
              style={{ color: "var(--ink-2)" }}
            >
              <GitCommitHorizontal className="w-3.5 h-3.5" />
              <span>Snapshot Git ({snapshot.git.dirty_files.length})</span>
            </button>
          ) : (
            <span style={{ color: "var(--ink-3)" }}>Secondary node</span>
          )}
          <button
            onClick={() => api.quitApp()}
            className="inline-flex items-center gap-1 cursor-pointer hover:underline"
            style={{ color: "var(--ink-3)" }}
          >
            <Power className="w-3 h-3" />
            <span>Quit</span>
          </button>
        </div>
      </div>
    </div>
  );
}
