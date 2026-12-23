import React, { useEffect, useState } from "react";
import {
  ExternalLink,
  GitCommitHorizontal,
  Layers3,
  PlugZap,
  Power,
  Stethoscope,
  Zap,
} from "lucide-react";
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
      setToast(`Error: ${String(e)}`);
    }
  };

  useEffect(() => {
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
      flash(`1-Click Synced ${rep.synced_agents} agent(s) (${rep.errors} errors)`);
      await load();
    } catch (e) {
      flash(`Sync failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleConnect = async (agentId: string) => {
    setBusy(agentId);
    try {
      await api.connectAgentOneClick(agentId);
      flash(`Connected & synced ${agentId}!`);
      await load();
    } catch (e) {
      flash(`Connect failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleHealth = async () => {
    setBusy("mcp");
    try {
      const rep = await api.checkMcpHealth();
      setMcpHealth(rep);
      flash(
        rep.reachable
          ? `MCP OK (${rep.tool_count} tools · ${rep.latency_ms}ms)`
          : `MCP unreachable: ${rep.message}`
      );
    } catch (e) {
      flash(`MCP check failed: ${String(e)}`);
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
  const memPct = b ? Math.min(100, Math.round((b.hermes_memory_chars / b.hermes_memory_limit) * 100)) : 0;
  const usrPct = b ? Math.min(100, Math.round((b.hermes_user_chars / b.hermes_user_limit) * 100)) : 0;

  return (
    <div className="h-screen w-screen bg-[#0c1018] text-slate-100 flex flex-col border border-slate-700/70 rounded-xl overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 bg-[#111726] border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-sky-400 flex items-center justify-center">
            <Layers3 className="w-4 h-4 text-white" />
          </div>
          <div>
            <div className="text-[13px] font-semibold text-white leading-tight">MemoryDeck</div>
            <div className="text-[10px] font-mono text-slate-400">
              {snapshot?.config.hostname ?? "…"} ·{" "}
              {snapshot?.ollama_status.model_ready ? "Hybrid RRF" : "Rust FTS5"}
            </div>
          </div>
        </div>
        <button
          onClick={() => api.openMainDashboard()}
          className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/30 text-indigo-200 text-[11px] font-medium cursor-pointer"
        >
          Dashboard
          <ExternalLink className="w-3 h-3" />
        </button>
      </div>

      {toast && (
        <div className="mx-3 mt-2 px-2.5 py-1.5 rounded-md bg-indigo-950/90 border border-indigo-500/40 text-[11px] text-indigo-200">
          {toast}
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-2">
        {/* New Unconnected Detected Agents in Tray */}
        {snapshot && snapshot.unconnected_detected.length > 0 && (
          <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-300 uppercase tracking-wider">
              <PlugZap className="w-3 h-3" />
              New Agent Detected
            </div>
            <div className="flex flex-wrap gap-1.5">
              {snapshot.unconnected_detected.map((a) => (
                <button
                  key={a.id}
                  onClick={() => handleConnect(a.id)}
                  disabled={busy !== null}
                  className="px-2 py-1 rounded bg-emerald-600/25 hover:bg-emerald-600/40 border border-emerald-500/40 text-[11px] text-emerald-200 font-medium cursor-pointer"
                >
                  + Connect {a.display_name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between px-1">
          <span className="text-[10px] uppercase tracking-wider font-semibold text-slate-500">
            Connected Agents
          </span>
          <span className="text-[10px] font-mono text-slate-400">
            {snapshot?.agents.filter((a) => a.overall_status === "green").length ?? 0}/
            {snapshot?.agents.filter((a) => a.enabled).length ?? 0} healthy
          </span>
        </div>

        <div className="space-y-1.5">
          {snapshot?.agents
            .filter((a) => a.enabled)
            .map((a) => (
              <div
                key={a.id}
                className="flex items-center justify-between px-2.5 py-2 rounded-lg bg-[#121827] border border-slate-800/80"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <StatusDot status={a.overall_status} />
                  <AgentIcon icon={a.icon} className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100 truncate">
                      {a.display_name}
                    </div>
                    <div className="text-[10px] text-slate-400 truncate">{a.mcp_detail}</div>
                  </div>
                </div>
                <span className="text-[10px] font-mono text-slate-500 shrink-0 ml-2">
                  {a.linked_skills_count}sk
                </span>
              </div>
            ))}
        </div>

        {/* Context & Hermes Compact Budget Strip */}
        {b && (
          <div className="p-2.5 rounded-lg bg-[#121827] border border-slate-800/80 space-y-2">
            <div className="flex items-center justify-between text-[10px] uppercase tracking-wider font-semibold text-slate-500">
              <span>Context & Hermes Budgets</span>
              <span className="font-mono text-slate-400">
                AGENTS ~{b.agents_md_tokens_est} tok
              </span>
            </div>
            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-300">Hermes MEMORY.md</span>
                <span className={`font-mono ${b.hermes_memory_over_budget ? "text-rose-400 font-semibold" : "text-slate-400"}`}>
                  {b.hermes_memory_chars}/{b.hermes_memory_limit}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full ${
                    b.hermes_memory_over_budget ? "bg-rose-500" : memPct > 85 ? "bg-amber-400" : "bg-emerald-400"
                  }`}
                  style={{ width: `${memPct}%` }}
                />
              </div>
            </div>
            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-slate-300">Hermes USER.md</span>
                <span className={`font-mono ${b.hermes_user_over_budget ? "text-rose-400 font-semibold" : "text-slate-400"}`}>
                  {b.hermes_user_chars}/{b.hermes_user_limit}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full ${
                    b.hermes_user_over_budget ? "bg-rose-500" : usrPct > 85 ? "bg-amber-400" : "bg-sky-400"
                  }`}
                  style={{ width: `${usrPct}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {mcpHealth && (
          <div className="px-2.5 py-2 rounded-lg bg-[#121827] border border-slate-800/80 text-[11px] flex items-center justify-between">
            <span className="text-slate-300 font-mono">{mcpHealth.engine_active}</span>
            <span className={mcpHealth.reachable ? "text-emerald-400" : "text-rose-400"}>
              {mcpHealth.reachable
                ? `${mcpHealth.tool_count} tools · ${mcpHealth.latency_ms}ms`
                : "Offline"}
            </span>
          </div>
        )}
      </div>

      {/* Footer Quick Actions */}
      <div className="p-3 bg-[#101522] border-t border-slate-800 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={handleAutoSync}
            disabled={busy !== null}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-gradient-to-r from-indigo-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5" />
            1-Click Sync
          </button>
          <button
            onClick={handleHealth}
            disabled={busy !== null}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium border border-slate-700 cursor-pointer"
          >
            <Stethoscope className="w-3.5 h-3.5 text-sky-400" />
            Probe MCP
          </button>
        </div>

        <div className="flex items-center justify-between pt-0.5">
          {snapshot?.config.machine_role === "primary_historian" ? (
            <button
              onClick={handleSnapshot}
              disabled={busy !== null}
              className="flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-sky-300 cursor-pointer"
            >
              <GitCommitHorizontal className="w-3.5 h-3.5" />
              Snapshot Git ({snapshot.git.dirty_files.length} dirty)
            </button>
          ) : (
            <span className="text-[11px] text-slate-500">Secondary node (Syncthing)</span>
          )}
          <button
            onClick={() => api.quitApp()}
            className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-400 cursor-pointer"
          >
            <Power className="w-3 h-3" />
            Quit
          </button>
        </div>
      </div>
    </div>
  );
}
