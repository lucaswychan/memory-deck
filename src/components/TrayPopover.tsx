import React, { useEffect, useState } from "react";
import { ArrowUpRight, Power, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";
import { AgentIcon, StatusDot } from "./AgentIcon";

export function TrayPopover() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = async () => {
    try {
      setSnapshot(await api.getSnapshot());
    } catch (e) {
      setNote(String(e));
    }
  };

  useEffect(() => {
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
    setNote(msg);
    setTimeout(() => setNote(null), 3200);
  };

  const handleSync = async (agentId?: string) => {
    setBusy(agentId ?? "all");
    try {
      const rep = agentId ? await api.syncAll(agentId) : await api.autoDiscoverSyncAll();
      flash(`Synced ${rep.synced_agents} agent(s)`);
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

  const enabled = snapshot?.agents.filter((a) => a.enabled) ?? [];
  const healthy = enabled.filter((a) => a.overall_status === "green").length;
  const allGood = enabled.length > 0 && healthy === enabled.length;

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ backgroundColor: "var(--surface)", color: "var(--ink)" }}
    >
      {/* Top 2-second status header */}
      <div
        className="px-4 py-3 border-b flex items-center justify-between gap-2"
        style={{ borderColor: "var(--hairline)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <StatusDot status={allGood ? "green" : "amber"} />
          <span className="text-[13px] font-medium truncate">
            {note ?? (allGood ? `All ${enabled.length} agents synced` : `${healthy} of ${enabled.length} synced`)}
          </span>
        </div>
        <button
          onClick={() => api.openMainDashboard()}
          title="Open MemoryDeck"
          className="h-7 px-2 rounded-md btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer shrink-0"
        >
          <span>Open</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Conditional 1-line newly detected agent prompt */}
      {snapshot && snapshot.unconnected_detected.length > 0 && (
        <div
          className="px-4 py-2 border-b flex items-center justify-between gap-2 text-xs"
          style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)" }}
        >
          <span className="truncate" style={{ color: "var(--ink-2)" }}>
            {snapshot.unconnected_detected[0].display_name} detected
          </span>
          <button
            onClick={() => handleConnect(snapshot.unconnected_detected[0].id)}
            disabled={busy !== null}
            className="text-xs font-medium cursor-pointer shrink-0"
            style={{ color: "var(--accent)" }}
          >
            Connect
          </button>
        </div>
      )}

      {/* Frameless native agent rows */}
      <div className="flex-1 overflow-y-auto px-2 py-1.5">
        {enabled.map((a) => (
          <div
            key={a.id}
            className="row-interactive group px-2.5 h-9 rounded-lg flex items-center justify-between gap-2 text-xs"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <StatusDot status={a.overall_status} />
              <AgentIcon icon={a.icon} className="w-3.5 h-3.5 shrink-0" />
              <span className="font-medium truncate">{a.display_name}</span>
            </div>
            <button
              onClick={() => handleSync(a.id)}
              disabled={busy !== null}
              className="opacity-0 group-hover:opacity-100 text-[11px] font-medium cursor-pointer transition-opacity"
              style={{ color: "var(--accent)" }}
            >
              Sync
            </button>
          </div>
        ))}
      </div>

      {/* Slim native bottom action strip */}
      <div
        className="px-3.5 py-2.5 border-t flex items-center justify-between text-xs"
        style={{ borderColor: "var(--hairline)" }}
      >
        <button
          onClick={() => handleSync()}
          disabled={busy !== null}
          className="h-7 px-2.5 rounded-md btn-primary font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${busy === "all" ? "animate-spin" : ""}`} />
          <span>Sync all</span>
        </button>

        <div className="flex items-center gap-2">
          <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
            {snapshot ? `${snapshot.budgets.total_per_turn_tokens_est} tok` : ""}
          </span>
          <button
            onClick={() => api.quitApp()}
            title="Quit MemoryDeck"
            className="p-1.5 rounded-md btn-ghost cursor-pointer"
          >
            <Power className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
