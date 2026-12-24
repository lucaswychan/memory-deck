import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Power, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";
import { AgentIcon, StatusDot } from "./AgentIcon";

export function TrayPopover() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const staleWhileHiddenRef = useRef(false);
  const snapshotRef = useRef<DashboardSnapshot | null>(null);

  const syncTheme = useCallback(() => {
    const saved = localStorage.getItem("memorydeck-theme");
    const prefersDark =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    const isDark = saved ? saved === "dark" : prefersDark;
    document.documentElement.classList.toggle("dark", isDark);
  }, []);

  const load = useCallback(async () => {
    syncTheme();
    staleWhileHiddenRef.current = false;
    try {
      const s = await api.getSnapshot();
      snapshotRef.current = s;
      setSnapshot(s);
    } catch (e) {
      setNote(String(e));
    }
  }, [syncTheme]);

  useEffect(() => {
    syncTheme();
    // Skip cold-boot fetch ONLY while hidden; if visible (even before focus), load immediately
    if (!document.hidden) {
      void load();
    } else {
      staleWhileHiddenRef.current = true;
    }

    const refreshIfNeeded = () => {
      if (!document.hidden && (staleWhileHiddenRef.current || !snapshotRef.current)) {
        void load();
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === "memorydeck-theme") syncTheme();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        api.hideTrayPopover();
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("keydown", onKey);
    window.addEventListener("focus", refreshIfNeeded);
    document.addEventListener("visibilitychange", refreshIfNeeded);

    const unsubs: Array<() => void> = [];
    api
      .onTrayOpened(() => {
        void load();
      })
      .then((u) => unsubs.push(u));
    api
      .onVaultChanged(() => {
        if (document.hidden) {
          staleWhileHiddenRef.current = true;
          return;
        }
        void load();
      })
      .then((u) => unsubs.push(u));
    api
      .onTraySyncComplete(() => {
        if (document.hidden) {
          staleWhileHiddenRef.current = true;
          return;
        }
        void load();
      })
      .then((u) => unsubs.push(u));

    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", refreshIfNeeded);
      document.removeEventListener("visibilitychange", refreshIfNeeded);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      unsubs.forEach((u) => u());
    };
  }, [load, syncTheme]);

  const flash = (msg: string) => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    setNote(msg);
    flashTimerRef.current = window.setTimeout(() => {
      setNote(null);
      flashTimerRef.current = null;
    }, 3200);
  };

  const handleSync = async (agentId?: string) => {
    setBusy(agentId ?? "all");
    try {
      if (agentId) {
        const rep = await api.syncAll(agentId);
        flash(`Synced ${rep.synced_agents} agent(s)`);
      } else {
        const rep = await api.syncAllDevices();
        flash(rep.summary);
      }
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
      className="h-screen w-screen flex flex-col overflow-hidden border"
      style={{
        backgroundColor: "var(--surface)",
        color: "var(--ink)",
        borderColor: "var(--hairline-strong)",
      }}
    >
      {/* Top 2-second status header */}
      <div
        className="px-4 py-3 border-b flex items-center justify-between gap-2"
        style={{ borderColor: "var(--hairline)" }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <StatusDot
            status={
              !snapshot?.vault_initialized
                ? "disabled"
                : enabled.length === 0
                ? "disabled"
                : allGood
                ? "green"
                : "amber"
            }
          />
          <span className="text-[13px] font-medium truncate">
            {note ??
              (!snapshot
                ? "Loading…"
                : !snapshot.vault_initialized
                ? "Setup required"
                : enabled.length === 0
                ? "No agents connected"
                : allGood
                ? `All ${enabled.length} agents synced`
                : `${healthy} of ${enabled.length} synced`)}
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

      {/* Pre-onboarding graceful state */}
      {snapshot && !snapshot.vault_initialized ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
          <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
            Initialize your local Markdown vault and wire detected AI agents in one click.
          </p>
          <button
            onClick={() => api.openMainDashboard()}
            className="h-8 px-4 rounded-lg btn-primary text-xs font-medium cursor-pointer"
          >
            Set up MemoryDeck
          </button>
        </div>
      ) : (
        <>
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
                className="text-xs font-medium cursor-pointer shrink-0 disabled:opacity-50"
                style={{ color: "var(--accent)" }}
              >
                {busy === snapshot.unconnected_detected[0].id ? "Connecting…" : "Connect"}
              </button>
            </div>
          )}

          {/* Frameless native agent rows */}
          <div className="flex-1 overflow-y-auto px-2 py-1.5">
            {enabled.length === 0 ? (
              <div className="py-10 px-4 text-center text-xs" style={{ color: "var(--ink-3)" }}>
                Open MemoryDeck to connect your coding agents.
              </div>
            ) : (
              enabled.map((a) => {
                const isBusy = busy === a.id;
                return (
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
                      className={`${
                        isBusy ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      } text-[11px] font-medium cursor-pointer transition-opacity shrink-0`}
                      style={{ color: "var(--accent)" }}
                    >
                      {isBusy ? "Syncing…" : "Sync"}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {/* Slim native bottom action strip */}
      <div
        className="px-3.5 py-2.5 border-t flex items-center justify-between text-xs"
        style={{ borderColor: "var(--hairline)" }}
      >
        <button
          onClick={() => handleSync()}
          disabled={busy !== null || !snapshot?.vault_initialized}
          className="h-7 px-2.5 rounded-md btn-primary font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${busy === "all" ? "animate-spin" : ""}`} />
          <span>Sync devices</span>
        </button>

        <div className="flex items-center gap-2">
          <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
            {snapshot?.vault_initialized ? `${snapshot.budgets.total_per_turn_tokens_est} tok` : ""}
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
