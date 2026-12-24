import React, { useEffect, useState } from "react";
import { ArrowLeft, Copy, Laptop, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";
import { AgentIcon } from "./AgentIcon";

interface OnboardingViewProps {
  snapshot: DashboardSnapshot;
  onBootstrap: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function OnboardingView({ snapshot, onBootstrap, onRefresh }: OnboardingViewProps) {
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"choice" | "companion">("choice");
  const [preparingCompanion, setPreparingCompanion] = useState(false);
  const [myPairingId, setMyPairingId] = useState<string | null>(null);
  const [primaryIdInput, setPrimaryIdInput] = useState("");
  const [primaryNameInput, setPrimaryNameInput] = useState("Mac mini");
  const [pairing, setPairing] = useState(false);
  const [waitingForSync, setWaitingForSync] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const detected = snapshot.agents.filter((a) => a.detected);
  const vaultDisplay = snapshot.config.vault_path.replace(/^\/Users\/[^/]+/, "~");

  // While waiting for the Primary Mac's vault to arrive over Syncthing, watch for manifest arrival
  useEffect(() => {
    if (!waitingForSync) return;
    let active = true;
    let wiring = false;

    const checkArrived = async () => {
      if (!active || wiring) return;
      try {
        const s = await api.getSnapshot();
        if (s.vault_initialized) {
          wiring = true;
          await api.autoDiscoverSyncAll();
          await onRefresh();
        }
      } catch {
        // Keep waiting until Syncthing finishes pulling registry/agents.manifest.yaml
      }
    };

    const timer = window.setInterval(checkArrived, 2500);
    let unsub: (() => void) | null = null;
    api.onVaultChanged(() => checkArrived()).then((u) => {
      if (active) unsub = u;
      else u();
    });

    return () => {
      active = false;
      window.clearInterval(timer);
      if (unsub) unsub();
    };
  }, [waitingForSync, onRefresh]);

  const handleGo = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await onBootstrap();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleStartCompanion = async () => {
    setMode("companion");
    setPreparingCompanion(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const id = await api.prepareCompanionMac();
      setMyPairingId(id);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setPreparingCompanion(false);
    }
  };

  const handlePairPrimary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!primaryIdInput.trim()) return;
    setPairing(true);
    setErrorMsg(null);
    try {
      const msg = await api.pairSyncthingDevice(
        primaryIdInput.trim(),
        primaryNameInput.trim() || "Primary Mac"
      );
      setStatusMsg(msg);
      setWaitingForSync(true);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setPairing(false);
    }
  };

  const copyId = async () => {
    if (!myPairingId) return;
    try {
      await navigator.clipboard.writeText(myPairingId);
      setStatusMsg("Copied this Mac's Pairing ID");
    } catch {
      setStatusMsg("Select and copy the Pairing ID above");
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col" style={{ backgroundColor: "var(--canvas)", color: "var(--ink)" }}>
      <div data-tauri-drag-region className="h-10 shrink-0" />
      <div className="flex-1 flex items-center justify-center p-8 overflow-y-auto">
        {mode === "choice" ? (
          <div className="max-w-md w-full space-y-8">
            <div className="space-y-2">
              <h1 className="text-[26px] font-semibold tracking-tight">
                Welcome to MemoryDeck
              </h1>
              <p className="text-[14px] leading-relaxed" style={{ color: "var(--ink-2)" }}>
                One local memory bank and knowledge base for all your AI agents. Decisions, skills, and organized research sources live as plain Markdown in{" "}
                <span className="font-mono text-xs">{vaultDisplay}</span>.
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

            {errorMsg && (
              <div
                className="px-3.5 py-2.5 rounded-lg text-xs"
                style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
              >
                {errorMsg}
              </div>
            )}

            <div className="space-y-2.5">
              <button
                onClick={handleGo}
                disabled={busy}
                className="w-full h-10 rounded-lg text-[13.5px] font-medium btn-primary inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {busy && <RefreshCw className="w-4 h-4 animate-spin" />}
                <span>{busy ? "Setting up…" : "Set up MemoryDeck"}</span>
              </button>
              <button
                type="button"
                onClick={handleStartCompanion}
                disabled={busy}
                className="w-full h-9 rounded-lg text-xs font-medium btn-subtle inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Laptop className="w-3.5 h-3.5" />
                <span>Link to an existing Mac instead</span>
              </button>
              <p className="text-[11.5px] text-center pt-1" style={{ color: "var(--ink-3)" }}>
                Existing agent configs are automatically backed up to ~/.memorydeck/backups before any change.
              </p>
            </div>
          </div>
        ) : (
          <div className="max-w-md w-full space-y-6">
            <button
              type="button"
              onClick={() => {
                setMode("choice");
                setWaitingForSync(false);
                setErrorMsg(null);
              }}
              className="text-xs btn-ghost px-2 py-1 -ml-2 rounded inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>

            <div className="space-y-1.5">
              <h1 className="text-[22px] font-semibold tracking-tight">
                Link to an existing Mac
              </h1>
              <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
                This Mac will join as a <strong>Companion Mac</strong> and pull your vault cleanly over Peer Sync with zero file conflicts.
              </p>
            </div>

            {preparingCompanion ? (
              <div
                className="px-4 py-5 rounded-xl text-xs flex items-center gap-3"
                style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
              >
                <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                <span>Preparing Peer Sync on this Mac (installing or starting Syncthing)…</span>
              </div>
            ) : (
              <>
                {myPairingId && (
                  <div
                    className="p-3.5 rounded-xl space-y-2 text-xs"
                    style={{ backgroundColor: "var(--surface-subtle)" }}
                  >
                    <div className="font-medium" style={{ color: "var(--ink)" }}>
                      1. Copy this Mac&apos;s Pairing ID to your Primary Mac
                    </div>
                    <div className="flex items-center gap-2">
                      <code
                        className="flex-1 font-mono text-[11px] truncate select-text"
                        style={{ color: "var(--ink-2)" }}
                      >
                        {myPairingId}
                      </code>
                      <button
                        type="button"
                        onClick={copyId}
                        className="h-7 px-2.5 rounded-md btn-subtle inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </button>
                    </div>
                  </div>
                )}

                <form onSubmit={handlePairPrimary} className="space-y-3 text-xs">
                  <div className="font-medium" style={{ color: "var(--ink)" }}>
                    2. Paste your Primary Mac&apos;s Pairing ID
                  </div>
                  <input
                    value={primaryNameInput}
                    onChange={(e) => setPrimaryNameInput(e.target.value)}
                    placeholder="Primary Mac name (e.g. Mac mini)"
                    className="w-full h-8 px-2.5 rounded-lg border"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline-strong)",
                      color: "var(--ink)",
                    }}
                  />
                  <input
                    value={primaryIdInput}
                    onChange={(e) => setPrimaryIdInput(e.target.value)}
                    placeholder="XXXXXXX-XXXXXXX-XXXXXXX-..."
                    required
                    className="w-full h-8 px-2.5 rounded-lg border font-mono"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline-strong)",
                      color: "var(--ink)",
                    }}
                  />
                  <button
                    type="submit"
                    disabled={pairing || !myPairingId}
                    className="w-full h-9 rounded-lg btn-primary font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {pairing && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                    <span>{pairing ? "Pairing…" : "Pair & Wait for Vault Sync"}</span>
                  </button>
                </form>

                {waitingForSync && (
                  <div
                    className="px-3.5 py-3 rounded-xl text-xs flex items-center gap-2.5"
                    style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>
                      Waiting for your Primary Mac to sync ~/agent_vault… Local agents will connect automatically once files arrive.
                    </span>
                  </div>
                )}
              </>
            )}

            {statusMsg && !waitingForSync && (
              <div
                className="px-3.5 py-2.5 rounded-lg text-xs"
                style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink-2)" }}
              >
                {statusMsg}
              </div>
            )}

            {errorMsg && (
              <div
                className="px-3.5 py-2.5 rounded-lg text-xs space-y-2"
                style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}
              >
                <div>{errorMsg}</div>
                <button
                  type="button"
                  onClick={handleStartCompanion}
                  className="underline font-medium cursor-pointer"
                >
                  Try again
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
