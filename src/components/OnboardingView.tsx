import React, { useState } from "react";
import { RefreshCw } from "lucide-react";
import type { DashboardSnapshot } from "../types";
import { AgentIcon } from "./AgentIcon";

interface OnboardingViewProps {
  snapshot: DashboardSnapshot;
  onBootstrap: () => Promise<void>;
}

export function OnboardingView({ snapshot, onBootstrap }: OnboardingViewProps) {
  const [busy, setBusy] = useState(false);
  const detected = snapshot.agents.filter((a) => a.detected);

  const handleGo = async () => {
    setBusy(true);
    try {
      await onBootstrap();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col" style={{ backgroundColor: "var(--canvas)", color: "var(--ink)" }}>
      <div className="h-10 macos-drag shrink-0" />
      <div className="flex-1 flex items-center justify-center p-8 overflow-y-auto">
        <div
          className="max-w-lg w-full rounded-xl border p-8 space-y-6"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <div>
            <h1 className="text-2xl font-semibold">Set up MemoryDeck</h1>
            <p className="text-[13px] mt-1.5 leading-relaxed" style={{ color: "var(--ink-2)" }}>
              Create a shared Markdown vault at{" "}
              <span className="font-mono text-xs">{snapshot.config.vault_path}</span> and connect the coding agents installed on this Mac. Existing configs are backed up before anything changes.
            </p>
          </div>

          <div
            className="rounded-lg border divide-y overflow-hidden"
            style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)" }}
          >
            <div className="px-3.5 py-2 text-xs font-medium" style={{ color: "var(--ink-2)" }}>
              Detected on {snapshot.config.hostname} ({detected.length})
            </div>
            {detected.length > 0 ? (
              detected.map((a) => (
                <div
                  key={a.id}
                  className="px-3.5 py-2 flex items-center justify-between text-xs"
                  style={{ borderColor: "var(--hairline)" }}
                >
                  <span className="flex items-center gap-2 font-medium">
                    <AgentIcon icon={a.icon} className="w-3.5 h-3.5" />
                    <span>{a.display_name}</span>
                  </span>
                  <span className="text-[11px] font-mono truncate max-w-[200px]" style={{ color: "var(--ink-3)" }}>
                    {a.cli_path ?? a.detected_paths_found[0]}
                  </span>
                </div>
              ))
            ) : (
              <div className="px-3.5 py-3 text-xs" style={{ color: "var(--ink-3)" }}>
                No agents found yet. MemoryDeck will initialize the vault now and detect agents as you install them.
              </div>
            )}
          </div>

          <button
            onClick={handleGo}
            disabled={busy}
            className="w-full h-10 px-4 rounded-md text-xs font-semibold text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
            <span>{busy ? "Setting up vault…" : "Initialize vault and sync all detected agents"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
