import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Copy, Plus, Power, RefreshCw, Search, X } from "lucide-react";
import { api } from "../api";
import type { McpSearchResponse, TraySnapshot } from "../types";
import { AgentIcon, StatusDot } from "./AgentIcon";
import { SnippetText } from "./NoteFindBar";
import { slugifyTitle } from "../utils/slugify";
import {
  applyLiquidGlassVars,
  loadLocalGlassPrefs,
  normalizeGlassStyle,
  normalizeGlassTransparency,
  saveLocalGlassPrefs,
} from "../utils/liquidGlass";

export function TrayPopover() {
  const [snapshot, setSnapshot] = useState<TraySnapshot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // Raycast-grade Quick Recall & Quick Capture state
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchRes, setSearchRes] = useState<McpSearchResponse | null>(null);
  const [selectedHitIdx, setSelectedHitIdx] = useState(0);

  const [capturing, setCapturing] = useState(false);
  const [capType, setCapType] = useState<"fact" | "decision" | "lesson" | "source">("fact");
  const [capTitle, setCapTitle] = useState("");
  const [capBody, setCapBody] = useState("");
  const [savingCap, setSavingCap] = useState(false);

  const flashTimerRef = useRef<number | null>(null);
  const staleWhileHiddenRef = useRef(false);
  const loadInFlightRef = useRef(false);
  const snapshotRef = useRef<TraySnapshot | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const syncTheme = useCallback(() => {
    const saved = localStorage.getItem("memorydeck-theme");
    const prefersDark =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    const isDark = saved ? saved === "dark" : prefersDark;
    document.documentElement.classList.toggle("dark", isDark);
    applyLiquidGlassVars(loadLocalGlassPrefs(), isDark);
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      document.documentElement.classList.add("desktop-glass");
    }
  }, []);

  const load = useCallback(async () => {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    syncTheme();
    staleWhileHiddenRef.current = false;
    try {
      const s = await api.getTraySnapshot();
      snapshotRef.current = s;
      setSnapshot(s);
    } catch (e) {
      setNote(String(e));
    } finally {
      loadInFlightRef.current = false;
    }
  }, [syncTheme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (capturing) {
          setCapturing(false);
        } else if (query) {
          setQuery("");
        } else {
          void api.hideTrayPopover();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [capturing, query]);

  useEffect(() => {
    syncTheme();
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
      if (
        e.key === "memorydeck-theme" ||
        e.key === "memorydeck-glass-style" ||
        e.key === "memorydeck-glass-transparency"
      ) {
        syncTheme();
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refreshIfNeeded);
    document.addEventListener("visibilitychange", refreshIfNeeded);

    let disposed = false;
    const unsubs: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      void promise.then((u) => {
        if (disposed) u();
        else unsubs.push(u);
      });
    };

    register(
      api.onGlassSettingsChanged((ev) => {
        saveLocalGlassPrefs({
          style: normalizeGlassStyle(ev.style),
          transparency: normalizeGlassTransparency(ev.transparency),
        });
        syncTheme();
      })
    );
    register(
      api.onTrayOpened(() => {
        void load();
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
      })
    );
    register(
      api.onVaultChanged(() => {
        if (document.hidden) {
          staleWhileHiddenRef.current = true;
          return;
        }
        void load();
      })
    );
    register(
      api.onTraySyncComplete(() => {
        if (document.hidden) {
          staleWhileHiddenRef.current = true;
          return;
        }
        void load();
      })
    );

    return () => {
      disposed = true;
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refreshIfNeeded);
      document.removeEventListener("visibilitychange", refreshIfNeeded);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
      unsubs.forEach((u) => u());
    };
  }, [load, syncTheme]);

  // Debounced instant hybrid search inside Tray
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setSearchRes(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.searchMcp(q);
        if (!cancelled) {
          setSearchRes(res);
          setSelectedHitIdx(0);
        }
      } catch {
        if (!cancelled) setSearchRes(null);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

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

  const handleCopyCite = async (relPath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const cite = `[[${relPath.replace(/\.md$/i, "")}]]`;
    try {
      await navigator.clipboard.writeText(cite);
      flash(`Copied ${cite}`);
    } catch {
      flash("Could not copy citation");
    }
  };

  const handleSaveCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = capTitle.trim();
    const cleanBody = capBody.trim();
    if (!cleanTitle || !cleanBody || savingCap) return;
    const slug = slugifyTitle(cleanTitle) || `note-${Date.now()}`;
    setSavingCap(true);
    try {
      await api.writeMemoryNote({
        noteType: capType,
        slug,
        title: cleanTitle,
        body: cleanBody,
        agentId: "memorydeck",
        tags: [capType],
        supersedesId: null,
      });
      setCapTitle("");
      setCapBody("");
      setCapturing(false);
      await load();
      flash(`Saved ${capType}: ${cleanTitle}`);
    } catch (err) {
      flash(`Save failed: ${String(err)}`);
    } finally {
      setSavingCap(false);
    }
  };

  const enabled = snapshot?.agents.filter((a) => a.enabled) ?? [];
  const healthy = enabled.filter((a) => a.overall_status === "green").length;
  const allGood = enabled.length > 0 && healthy === enabled.length;
  const hits = searchRes?.hits.slice(0, 5) ?? [];

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (hits.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedHitIdx((i) => Math.min(hits.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedHitIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = hits[selectedHitIdx];
      if (target) {
        setQuery("");
        void api.openVaultPathInDashboard(target.rel_path);
      }
    }
  };

  return (
    <div
      className="glass-popover-window glass-bevel h-screen w-screen flex flex-col overflow-hidden rounded-[22px]"
      style={{ color: "var(--ink)" }}
    >
      {/* Top 2-second status header */}
      <div
        className="px-3.5 py-2.5 border-b flex items-center justify-between gap-2 shrink-0"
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
          <span className="text-[12.5px] font-medium truncate">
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
          className="h-6 px-2 rounded-md btn-ghost text-[11.5px] inline-flex items-center gap-1 cursor-pointer shrink-0"
        >
          <span>Open</span>
          <ArrowUpRight className="w-3 h-3" />
        </button>
      </div>

      {/* Pre-onboarding graceful state */}
      {snapshot && !snapshot.vault_initialized ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
          <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
            Set up your local Markdown memory folder and connect your AI agents in one click.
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
          {/* Raycast-Grade Quick Recall & Quick Capture Bar */}
          <div
            className="px-3 py-2 border-b flex items-center gap-1.5 shrink-0"
            style={{ borderColor: "var(--hairline)" }}
          >
            <div className="relative flex-1">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: "var(--ink-3)" }}
              />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (capturing && e.target.value) setCapturing(false);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder="Recall memory or #tags…"
                className="glass-search-capsule w-full h-7 pl-7 pr-6 rounded-full text-[12px]"
                style={{ color: "var(--ink)" }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="p-0.5 absolute right-1.5 top-1/2 -translate-y-1/2 rounded btn-ghost cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setCapturing((v) => !v);
              }}
              title={capturing ? "Cancel quick capture" : "Quick capture note or source"}
              className={`h-7 px-2 rounded-md text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                capturing ? "btn-primary" : "btn-subtle"
              }`}
            >
              {capturing ? <X className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
              <span>{capturing ? "Close" : "Note"}</span>
            </button>
          </div>

          {capturing ? (
            <form onSubmit={handleSaveCapture} className="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs">
              <div className="flex gap-1">
                {(["fact", "decision", "lesson", "source"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setCapType(t)}
                    className="flex-1 h-6 rounded-md capitalize text-[11px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: capType === t ? "var(--accent-soft)" : "var(--surface-subtle)",
                      color: capType === t ? "var(--accent)" : "var(--ink-2)",
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <input
                autoFocus
                required
                value={capTitle}
                onChange={(e) => setCapTitle(e.target.value)}
                placeholder="Short clear title…"
                className="w-full h-7 px-2.5 rounded-md border text-xs"
                style={{
                  backgroundColor: "var(--surface-subtle)",
                  borderColor: "var(--hairline)",
                  color: "var(--ink)",
                }}
              />
              <textarea
                required
                value={capBody}
                onChange={(e) => setCapBody(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSaveCapture(e);
                  }
                }}
                rows={5}
                placeholder="Key detail, URL, or [[wikilink]]… (⌘↵ to save)"
                className="w-full p-2.5 rounded-md border font-mono text-[11.5px] resize-none"
                style={{
                  backgroundColor: "var(--surface-subtle)",
                  borderColor: "var(--hairline)",
                  color: "var(--ink)",
                }}
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setCapturing(false)}
                  className="h-7 px-2.5 rounded-md btn-subtle text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCap || !capTitle.trim() || !capBody.trim()}
                  className="h-7 px-3 rounded-md btn-primary text-xs font-medium cursor-pointer disabled:opacity-45"
                >
                  {savingCap ? "Saving…" : "Save note"}
                </button>
              </div>
            </form>
          ) : query.trim().length >= 2 ? (
            <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-0.5">
              <div className="px-2 py-1 flex items-center justify-between text-[10.5px]" style={{ color: "var(--ink-3)" }}>
                <span>{searching ? "Searching…" : `${hits.length} match${hits.length === 1 ? "" : "es"}`}</span>
                {searchRes && <span className="tabular">{searchRes.latency_ms} ms</span>}
              </div>
              {!searching && hits.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs" style={{ color: "var(--ink-3)" }}>
                  No matching notes
                </div>
              ) : (
                hits.map((h, idx) => (
                  <div
                    key={h.rel_path}
                    data-selected={idx === selectedHitIdx}
                    onMouseEnter={() => setSelectedHitIdx(idx)}
                    onClick={() => {
                      setQuery("");
                      void api.openVaultPathInDashboard(h.rel_path);
                    }}
                    className="row-interactive group px-2.5 py-2 rounded-lg cursor-pointer flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-xs font-medium truncate"
                        style={{ color: idx === selectedHitIdx ? "var(--accent)" : "var(--ink)" }}
                      >
                        {h.title}
                      </div>
                      <div className="text-[10.5px] line-clamp-1 mt-0.5" style={{ color: "var(--ink-2)" }}>
                        <SnippetText snippet={h.snippet} />
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleCopyCite(h.rel_path, e)}
                      title="Copy [[wikilink]] citation"
                      className="p-1 rounded btn-ghost opacity-0 group-hover:opacity-100 shrink-0 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </div>
                ))
              )}
            </div>
          ) : (
            <>
              {snapshot && snapshot.unconnected_detected.length > 0 && (
                <div
                  className="px-3.5 py-2 border-b flex items-center justify-between gap-2 text-xs shrink-0"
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
                        className="row-interactive group px-2.5 h-8 rounded-lg flex items-center justify-between gap-2 text-xs"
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
        </>
      )}

      {/* Slim native bottom action strip */}
      <div
        className="px-3.5 py-2 border-t flex items-center justify-between text-xs shrink-0"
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
          <span
            className="text-[11px] tabular"
            style={{ color: "var(--ink-3)" }}
            title="Estimated tokens added per AI turn for your shared rules and tools"
          >
            {snapshot?.vault_initialized
              ? `${snapshot.notes_count} notes · ${snapshot.total_per_turn_tokens_est} tok/turn`
              : ""}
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
