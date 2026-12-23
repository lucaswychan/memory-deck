import React, { useState } from "react";
import { CheckCircle2, Layers3, ShieldCheck, Sparkles, Zap } from "lucide-react";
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
    <div className="h-screen w-screen bg-[#090d16] text-slate-100 flex flex-col">
      <div className="h-10 macos-drag shrink-0" />
      <div className="flex-1 flex items-center justify-center p-8 overflow-y-auto">
        <div className="max-w-2xl w-full rounded-2xl bg-[#101624] border border-slate-800/90 shadow-2xl p-8 space-y-6">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500 via-violet-500 to-sky-400 p-[1px] shadow-lg shadow-indigo-500/25">
              <div className="w-full h-full rounded-[15px] bg-[#0e1422] flex items-center justify-center">
                <Layers3 className="w-7 h-7 text-sky-300" />
              </div>
            </div>
            <div>
              <h1 className="text-2xl font-bold text-white tracking-tight">
                Welcome to MemoryDeck
              </h1>
              <p className="text-sm text-slate-400">
                One local, zero-token unified memory bank for every AI coding agent on your Mac.
              </p>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#0b101b] border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                Detected AI Coding Agents on {snapshot.config.hostname}
              </span>
              <span className="font-mono text-emerald-400">{detected.length} ready to wire</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {detected.length > 0 ? (
                detected.map((a) => (
                  <div
                    key={a.id}
                    className="px-3 py-2 rounded-lg bg-[#121929] border border-slate-800 flex items-center gap-2 text-xs text-slate-200"
                  >
                    <AgentIcon icon={a.icon} className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span className="truncate">{a.display_name}</span>
                  </div>
                ))
              ) : (
                <div className="col-span-full text-xs text-slate-400">
                  No agent dotfiles detected yet — MemoryDeck will initialize your vault cleanly and auto-detect agents as you install them.
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[#0c111d] border border-slate-800/80">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 mb-1.5" />
              <div className="font-semibold text-white">Backup-First Safety</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Every config is backed up to ~/.memorydeck/backups before surgical merge.
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#0c111d] border border-slate-800/80">
              <Zap className="w-4 h-4 text-sky-400 mb-1.5" />
              <div className="font-semibold text-white">Native Rust Hybrid MCP</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Built-in SQLite FTS5 + local Ollama semantic search. Zero Python required.
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#0c111d] border border-slate-800/80">
              <ShieldCheck className="w-4 h-4 text-indigo-400 mb-1.5" />
              <div className="font-semibold text-white">100% Local Markdown</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Plain Obsidian-compatible vault at {snapshot.config.vault_path}.
              </div>
            </div>
          </div>

          <button
            onClick={handleGo}
            disabled={busy}
            className="w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-sky-600 hover:from-indigo-500 hover:to-sky-500 text-white font-semibold text-sm shadow-lg shadow-indigo-900/40 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <Zap className="w-4 h-4" />
            {busy
              ? "Initializing Vault & Wiring All Detected Agents…"
              : "1-Click Setup: Initialize Vault & Sync All Detected Agents"}
          </button>
        </div>
      </div>
    </div>
  );
}
