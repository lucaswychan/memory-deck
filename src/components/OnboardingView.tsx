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
      <div data-tauri-drag-region className="h-10 macos-drag shrink-0" />
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="max-w-md w-full space-y-8">
          <div className="space-y-2">
            <h1 className="text-[26px] font-semibold tracking-tight">
              Welcome to MemoryDeck
            </h1>
            <p className="text-[14px] leading-relaxed" style={{ color: "var(--ink-2)" }}>
              Teach one AI coding agent once. Every agent on your Mac remembers it automatically — stored as plain Markdown in{" "}
              <span className="font-mono text-xs">~/agent_vault</span>.
            </p>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium" style={{ color: "var(--ink-3)" }}>
              Ready to connect on {snapshot.config.hostname}
            </div>
            <div className="divide-y border-y" style={{ borderColor: "var(--hairline)" }}>
              {detected.length > 0 ? (
                detected.map((a) => (
                  <div key={a.id} className="h-10 flex items-center justify-between text-[13px]">
                    <span className="flex items-center gap-2.5 font-medium">
                      <AgentIcon icon={a.icon} className="w-4 h-4" />
                      <span>{a.display_name}</span>
                    </span>
                    <span className="text-xs" style={{ color: "var(--ok)" }}>Found</span>
                  </div>
                ))
              ) : (
                <div className="py-3 text-xs" style={{ color: "var(--ink-3)" }}>
                  Your vault will be ready immediately; agents are detected as you install them.
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            <button
              onClick={handleGo}
              disabled={busy}
              className="w-full h-10 rounded-lg btn-primary text-[13px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
              <span>{busy ? "Setting up…" : "Set up MemoryDeck"}</span>
            </button>
            <p className="text-[11.5px] text-center" style={{ color: "var(--ink-3)" }}>
              Existing dotfiles and MCP configs are automatically backed up first.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
