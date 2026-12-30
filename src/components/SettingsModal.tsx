import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDownCircle,
  ArrowLeftRight,
  ClipboardCopy,
  Cloud,
  Download,
  FolderOpen,
  Keyboard,
  Moon,
  Palette,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  CloudMcpStatus,
  DashboardSnapshot,
  DreamAgentModelsResult,
  DreamBrief,
  LiquidGlassStyle,
  MachineRole,
  UpdateInfo,
} from "../types";
import type { LiquidGlassPrefs } from "../utils/liquidGlass";
import { ShortcutsPanel } from "./ShortcutsModal";
import { LiquidGlassTrack } from "./LiquidGlassTrack";
import { LiquidGlassSlider } from "./LiquidGlassSlider";

export type SettingsSection = "appearance" | "general" | "dream" | "shortcuts";

interface SettingsModalProps {
  snapshot: DashboardSnapshot;
  initialSection?: SettingsSection;
  dark: boolean;
  onSetDark: (dark: boolean) => void;
  glassPrefs: LiquidGlassPrefs;
  onPreviewGlass: (prefs: LiquidGlassPrefs) => void;
  onCommitGlass: (prefs: LiquidGlassPrefs) => Promise<void>;
  onSaveKeybindings: (nextOverrides: Record<string, string>) => Promise<void>;
  onReindex: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  updateInfo?: UpdateInfo | null;
  checkingUpdate?: boolean;
  onCheckForUpdates?: () => Promise<void>;
  onOpenUpdateModal?: () => void;
  onClose: () => void;
}

const GLASS_STYLES: Array<{
  id: LiquidGlassStyle;
  label: string;
  subtitle: string;
}> = [
  {
    id: "clear",
    label: "Clear",
    subtitle: "Crystal lensing with live desktop refraction",
  },
  {
    id: "regular",
    label: "Regular",
    subtitle: "Balanced macOS Liquid Glass optics",
  },
  {
    id: "tinted",
    label: "Tinted",
    subtitle: "Higher contrast frosted glass tint",
  },
];

const TRANSPARENCY_PRESETS = [
  { label: "Solid", value: 0 },
  { label: "Frosted", value: 45 },
  { label: "Balanced", value: 78 },
  { label: "Crystal", value: 100 },
];

function formatDreamTime(hour: number, minute: number): string {
  const h = Math.max(0, Math.min(23, Math.trunc(Number.isFinite(hour) ? hour : 3)));
  const m = Math.max(0, Math.min(59, Math.trunc(Number.isFinite(minute) ? minute : 30)));
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function SettingsModal({
  snapshot,
  initialSection = "appearance",
  dark,
  onSetDark,
  glassPrefs,
  onPreviewGlass,
  onCommitGlass,
  onSaveKeybindings,
  onReindex,
  onRefresh,
  onNotify,
  updateInfo = null,
  checkingUpdate = false,
  onCheckForUpdates,
  onOpenUpdateModal,
  onClose,
}: SettingsModalProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [recordingShortcut, setRecordingShortcut] = useState(false);

  // General & Sync form state
  const [folderPath, setFolderPath] = useState(snapshot.config.vault_path);
  const [syncthingUrl, setSyncthingUrl] = useState(snapshot.config.syncthing_url);
  const [intervalMins, setIntervalMins] = useState(
    snapshot.git.auto_snapshot_interval_minutes || 30
  );
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  // Cloud MCP & Two-Way Sync state
  const [cloudStatus, setCloudStatus] = useState<CloudMcpStatus | null>(null);
  const [cloudUrl, setCloudUrl] = useState(snapshot.manifest.mcp_server.remote_url ?? "");
  const [cloudToken, setCloudToken] = useState("");
  const [cloudBusy, setCloudBusy] = useState<"connect" | "sync" | "disconnect" | null>(null);

  // Dream settings state
  const [dreamBrief, setDreamBrief] = useState<DreamBrief | null>(null);
  const [selectedDreamAgent, setSelectedDreamAgent] = useState(snapshot.config.dream_agent ?? "");
  const [dreamModelsByAgent, setDreamModelsByAgent] = useState<Record<string, string>>(
    snapshot.config.dream_agent_models ?? {}
  );
  const [fetchedModelsByAgent, setFetchedModelsByAgent] = useState<
    Record<string, DreamAgentModelsResult>
  >({});
  const [loadingModelsFor, setLoadingModelsFor] = useState<string | null>(null);
  const [modelErrorsByAgent, setModelErrorsByAgent] = useState<Record<string, string | null>>({});
  const [editingCustomModel, setEditingCustomModel] = useState(false);
  const [customModelDraft, setCustomModelDraft] = useState("");
  const inFlightAgentsRef = useRef<Set<string>>(new Set());
  const [dreamHour, setDreamHour] = useState(snapshot.config.auto_dream_hour ?? 3);
  const [dreamMinute, setDreamMinute] = useState(snapshot.config.auto_dream_minute ?? 30);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    setFolderPath(snapshot.config.vault_path);
    setSyncthingUrl(snapshot.config.syncthing_url);
    setIntervalMins(snapshot.git.auto_snapshot_interval_minutes || 30);
    setSelectedDreamAgent(snapshot.config.dream_agent ?? "");
    setDreamModelsByAgent(snapshot.config.dream_agent_models ?? {});
    setDreamHour(snapshot.config.auto_dream_hour ?? 3);
    setDreamMinute(snapshot.config.auto_dream_minute ?? 30);
  }, [snapshot.config, snapshot.git.auto_snapshot_interval_minutes]);

  useEffect(() => {
    if (section !== "general") return;
    api
      .getCloudMcpStatus()
      .then((st) => {
        setCloudStatus(st);
        setCloudUrl((prev) => (prev.trim() ? prev : st.url));
      })
      .catch(() => {});
  }, [section]);

  useEffect(() => {
    if (section !== "dream" || dreamBrief) return;
    api
      .getDreamBrief()
      .then((b) => {
        setDreamBrief(b);
        setSelectedDreamAgent(b.preferred_dream_agent || snapshot.config.dream_agent || "");
        if (b.preferred_dream_models) {
          setDreamModelsByAgent(b.preferred_dream_models);
        }
      })
      .catch(() => {});
  }, [section, dreamBrief, snapshot.config.dream_agent]);

  const availableDreamAgents = dreamBrief?.available_dream_agents ?? [];
  const activeDreamAgentId =
    availableDreamAgents.length > 0
      ? availableDreamAgents.some((a) => a.id === selectedDreamAgent)
        ? selectedDreamAgent
        : dreamBrief?.preferred_dream_agent || availableDreamAgents[0].id
      : "";

  const fetchModelsForAgent = async (agentId: string, forceRefresh = false) => {
    if (!agentId) return;
    if (!forceRefresh && inFlightAgentsRef.current.has(agentId)) return;
    inFlightAgentsRef.current.add(agentId);
    setLoadingModelsFor(agentId);
    setModelErrorsByAgent((prev) => ({ ...prev, [agentId]: null }));
    try {
      const res = await api.listDreamAgentModels(agentId, forceRefresh);
      setFetchedModelsByAgent((prev) => ({ ...prev, [agentId]: res }));
      setModelErrorsByAgent((prev) => ({ ...prev, [agentId]: res.warning ?? null }));
    } catch (err) {
      setModelErrorsByAgent((prev) => ({ ...prev, [agentId]: String(err) }));
    } finally {
      inFlightAgentsRef.current.delete(agentId);
      setLoadingModelsFor((cur) => (cur === agentId ? null : cur));
    }
  };

  useEffect(() => {
    setEditingCustomModel(false);
    setCustomModelDraft("");
  }, [section, activeDreamAgentId]);

  useEffect(() => {
    if (section !== "dream" || !dreamBrief || !activeDreamAgentId) return;
    if (fetchedModelsByAgent[activeDreamAgentId] || inFlightAgentsRef.current.has(activeDreamAgentId)) {
      return;
    }
    inFlightAgentsRef.current.add(activeDreamAgentId);
    setLoadingModelsFor(activeDreamAgentId);
    setModelErrorsByAgent((prev) => ({ ...prev, [activeDreamAgentId]: null }));
    api
      .listDreamAgentModels(activeDreamAgentId, false)
      .then((res) => {
        setFetchedModelsByAgent((prev) => ({ ...prev, [activeDreamAgentId]: res }));
        setModelErrorsByAgent((prev) => ({ ...prev, [activeDreamAgentId]: res.warning ?? null }));
      })
      .catch((err) => {
        setModelErrorsByAgent((prev) => ({ ...prev, [activeDreamAgentId]: String(err) }));
      })
      .finally(() => {
        inFlightAgentsRef.current.delete(activeDreamAgentId);
        setLoadingModelsFor((cur) => (cur === activeDreamAgentId ? null : cur));
      });
  }, [section, dreamBrief, activeDreamAgentId, fetchedModelsByAgent]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !recordingShortcut && !e.defaultPrevented) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recordingShortcut, onClose]);

  const isPrimary = snapshot.config.machine_role === "primary_historian";
  const remoteCmd = `/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-mcp --http --port 7842 --dir "${snapshot.config.vault_path}" --token "$(openssl rand -hex 24)"`;

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Copied ${label}`);
    } catch {
      onNotify(`Could not copy ${label}`);
    }
  };

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGeneral(true);
    try {
      await api.updateAppConfig({
        ...snapshot.config,
        vault_path: folderPath.trim() || snapshot.config.vault_path,
        syncthing_url: syncthingUrl.trim() || "http://127.0.0.1:8384",
      });
      await onRefresh();
      onNotify("Saved general settings");
    } catch (err) {
      onNotify(`Could not save settings: ${String(err)}`);
    } finally {
      setSavingGeneral(false);
    }
  };

  const handleRoleSwitch = async (nextRole: MachineRole) => {
    if (snapshot.config.machine_role === nextRole) return;
    try {
      await api.updateAppConfig({ ...snapshot.config, machine_role: nextRole });
      await onRefresh();
      onNotify(
        nextRole === "primary_historian"
          ? "Switched to Primary Mac"
          : "Switched to Companion Mac"
      );
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleToggleAutoSnapshot = async (enabled: boolean, customInterval?: number) => {
    const mins = customInterval ?? intervalMins;
    try {
      await api.toggleAutoSnapshot(enabled, mins);
      await onRefresh();
      onNotify(enabled ? `Automatic snapshots enabled (${mins} min)` : "Automatic snapshots paused");
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleToggleAutoDream = async (
    enabled: boolean,
    customHour?: number,
    customMinute?: number,
    timeOnlyChange = false
  ) => {
    const h = customHour ?? dreamHour;
    const m = customMinute ?? dreamMinute;
    const label = formatDreamTime(h, m);
    try {
      await api.toggleAutoDream(enabled, h, m);
      await onRefresh();
      if (timeOnlyChange) {
        onNotify(
          enabled
            ? `Updated consolidation schedule to ${label} HKT`
            : `Saved consolidation time (${label} HKT)`
        );
      } else {
        onNotify(
          enabled
            ? `Enabled daily consolidation check (${label} HKT)`
            : "Disabled daily consolidation check"
        );
      }
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleDreamTimeChange = (raw: string) => {
    const parts = raw.split(":");
    if (parts.length !== 2) return;
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
      return;
    }
    setDreamHour(h);
    setDreamMinute(m);
  };

  const commitDreamTimeIfChanged = () => {
    const savedHour = snapshot.config.auto_dream_hour ?? 3;
    const savedMinute = snapshot.config.auto_dream_minute ?? 30;
    if (dreamHour === savedHour && dreamMinute === savedMinute) return;
    void handleToggleAutoDream(
      Boolean(snapshot.config.auto_dream_enabled),
      dreamHour,
      dreamMinute,
      true
    );
  };

  const handleSelectDreamAgent = async (agentId: string) => {
    setSelectedDreamAgent(agentId);
    setEditingCustomModel(false);
    try {
      await api.setDreamAgent(agentId);
      await onRefresh();
      onNotify("Updated Dream consolidation agent");
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleSelectDreamModel = async (agentId: string, model: string) => {
    if (!agentId) return;
    if (model === "__custom__") {
      setCustomModelDraft(dreamModelsByAgent[agentId] ?? "");
      setEditingCustomModel(true);
      return;
    }
    try {
      const saved = await api.setDreamAgentModel(agentId, model);
      setEditingCustomModel(false);
      setDreamModelsByAgent((prev) => {
        const next = { ...prev };
        if (saved) next[agentId] = saved;
        else delete next[agentId];
        return next;
      });
      await onRefresh();
      onNotify(saved ? `Saved Dream model: ${saved}` : "Using CLI default model");
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleSaveCustomDreamModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDreamAgentId) return;
    await handleSelectDreamModel(activeDreamAgentId, customModelDraft.trim());
  };

  const handleExportBootstrap = async () => {
    try {
      const p = await api.exportBootstrapScript();
      onNotify(`Exported ${p}`);
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleConnectCloudMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetUrl = cloudUrl.trim();
    if (!targetUrl) {
      onNotify("Enter your Cloud MCP URL first");
      return;
    }
    setCloudBusy("connect");
    try {
      const res = await api.connectCloudMcp(targetUrl, cloudToken.trim(), true, true);
      setCloudStatus(res.status);
      setCloudUrl(res.status.url);
      setCloudToken("");
      await onRefresh();
      const syncText = res.cloud_sync ? `, notes: ${res.cloud_sync.summary}` : "";
      onNotify(
        `Connected Cloud MCP (${res.probe.latency_ms} ms), migrated ${res.sync_report.synced_agents} agents${syncText}`
      );
    } catch (err) {
      onNotify(`Cloud MCP connection failed: ${String(err)}`);
    } finally {
      setCloudBusy(null);
    }
  };

  const handleSyncCloudNow = async () => {
    setCloudBusy("sync");
    try {
      const rep = await api.syncCloudBidirectional();
      const st = await api.getCloudMcpStatus();
      setCloudStatus(st);
      await onRefresh();
      onNotify(
        rep.errors.length > 0
          ? `Cloud sync finished with warnings: ${rep.summary}`
          : `Cloud sync complete: ${rep.summary}`
      );
    } catch (err) {
      onNotify(`Cloud sync failed: ${String(err)}`);
    } finally {
      setCloudBusy(null);
    }
  };

  const handleDisconnectCloudMcp = async () => {
    setCloudBusy("disconnect");
    try {
      const rep = await api.disconnectCloudMcp();
      const st = await api.getCloudMcpStatus();
      setCloudStatus(st);
      await onRefresh();
      onNotify(`Switched ${rep.synced_agents} agents back to local Rust MCP`);
    } catch (err) {
      onNotify(`Could not switch back to local MCP: ${String(err)}`);
    } finally {
      setCloudBusy(null);
    }
  };

  const navItems: Array<{ id: SettingsSection; label: string; icon: React.ReactNode }> = [
    { id: "appearance", label: "Appearance", icon: <Palette className="w-3.5 h-3.5" /> },
    { id: "general", label: "General & Sync", icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
    { id: "dream", label: "Dream & AI", icon: <Sparkles className="w-3.5 h-3.5" /> },
    { id: "shortcuts", label: "Shortcuts", icon: <Keyboard className="w-3.5 h-3.5" /> },
  ];

  const transparencyLabel =
    glassPrefs.transparency === 0
      ? "Opaque"
      : glassPrefs.transparency <= 35
      ? "Subtle frost"
      : glassPrefs.transparency <= 65
      ? "Frosted glass"
      : glassPrefs.transparency <= 88
      ? "Liquid Glass"
      : "Crystal clear";

  return (
    <div
      data-modal="true"
      onClick={() => {
        if (!recordingShortcut) onClose();
      }}
      className="glass-modal-veil fixed inset-0 z-50 flex items-center justify-center p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-panel glass-bevel w-full max-w-[780px] h-[600px] max-h-[86vh] rounded-[22px] overflow-hidden flex"
        style={{ color: "var(--ink)" }}
      >
        {/* Left macOS System Settings Sidebar */}
        <aside
          className="w-[196px] shrink-0 border-r p-3 flex flex-col gap-1"
          style={{ borderColor: "var(--hairline)", backgroundColor: "var(--glass-pane-list)" }}
        >
          <div className="px-2.5 pt-1.5 pb-2.5">
            <h2 className="text-[14px] font-semibold tracking-tight">Settings</h2>
            <p className="text-[11px] mt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
              MemoryDeck {snapshot.app_version ?? "1.0.5"}
            </p>
          </div>
          <LiquidGlassTrack
            orientation="vertical"
            variant="sidebar"
            ariaLabel="Settings categories"
            value={section}
            liveSelect
            onChange={setSection}
            className="flex flex-col gap-1"
            itemClassName="w-full h-9 px-3 rounded-[11px] flex items-center gap-2.5 text-[12.5px] text-left transition-colors hover:bg-[var(--row-hover)] data-[selected=true]:hover:bg-transparent"
            itemStyle={({ highlighted }) => ({
              color: highlighted ? "var(--accent)" : "var(--ink-2)",
              fontWeight: highlighted ? 590 : 470,
            })}
            options={navItems.map((item) => ({
              id: item.id,
              content: () => (
                <>
                  {item.icon}
                  <span>{item.label}</span>
                </>
              ),
            }))}
          />
        </aside>

        {/* Right Detail Panel */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div
            className="px-6 py-4 border-b flex items-center justify-between shrink-0"
            style={{ borderColor: "var(--hairline)" }}
          >
            <div>
              <h3 className="text-[15px] font-semibold tracking-tight">
                {navItems.find((n) => n.id === section)?.label}
              </h3>
              <p className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                {section === "appearance"
                  ? "Tune macOS Liquid Glass style, transparency, and light or dark mode"
                  : section === "general"
                  ? "Shared folder path, Mac role, snapshots, search index, and remote access"
                  : section === "dream"
                  ? "Choose your consolidation agent and automatic nightly hygiene schedule"
                  : "Click any keybinding to record a new shortcut"}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="p-1.5 rounded-full btn-ghost cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {section === "shortcuts" ? (
            <ShortcutsPanel
              onSaveKeybindings={onSaveKeybindings}
              onRecordingChange={setRecordingShortcut}
            />
          ) : (
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
              {/* TAB 1: APPEARANCE & LIQUID GLASS */}
              {section === "appearance" && (
                <>
                  {/* Theme Mode */}
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-semibold">Color mode</div>
                        <div className="text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                          Adapts both the workspace and native macOS Liquid Glass optics
                        </div>
                      </div>
                      <LiquidGlassTrack
                        orientation="horizontal"
                        variant="pill"
                        ariaLabel="Color mode"
                        value={dark ? "dark" : "light"}
                        liveSelect
                        onChange={(m) => onSetDark(m === "dark")}
                        className="liquid-glass-track p-0.5 rounded-full inline-flex items-center gap-0.5"
                        itemClassName="h-7 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                        itemStyle={({ highlighted }) => ({
                          color: highlighted ? "var(--accent)" : "var(--ink-2)",
                        })}
                        options={[
                          {
                            id: "light",
                            content: () => (
                              <>
                                <Sun className="w-3.5 h-3.5" />
                                <span>Light</span>
                              </>
                            ),
                          },
                          {
                            id: "dark",
                            content: () => (
                              <>
                                <Moon className="w-3.5 h-3.5" />
                                <span>Dark</span>
                              </>
                            ),
                          },
                        ]}
                      />
                    </div>
                  </section>

                  {/* Liquid Glass Material Style (macOS 26/27 Clear vs Regular vs Tinted) */}
                  <section
                    className="pt-5 border-t space-y-3"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div>
                      <div className="text-xs font-semibold">Liquid Glass style</div>
                      <div className="text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                        Choose between Clear refractive glass, balanced Regular, or high contrast Tinted
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2.5">
                      {GLASS_STYLES.map((opt) => {
                        const active = glassPrefs.style === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              const next: LiquidGlassPrefs = {
                                style: opt.id,
                                transparency: glassPrefs.transparency,
                              };
                              onPreviewGlass(next);
                              void onCommitGlass(next);
                            }}
                            className="p-3 rounded-2xl text-left cursor-pointer transition-all relative overflow-hidden"
                            style={{
                              backgroundColor: active
                                ? "var(--accent-soft)"
                                : "var(--glass-control)",
                              boxShadow: active
                                ? "0 0 0 1.5px var(--accent), inset 0 1.5px 0 var(--glass-specular)"
                                : "0 0 0 0.5px var(--glass-rim-outer), inset 0 1px 0 var(--glass-specular)",
                            }}
                          >
                            {/* Visual mini swatch */}
                            <div
                              className="h-9 rounded-xl mb-2.5 relative overflow-hidden flex items-center px-2 gap-1.5"
                              style={{
                                background: dark
                                  ? "linear-gradient(135deg, #0d3a54 0%, #3a2448 52%, #134a3a 100%)"
                                  : "linear-gradient(135deg, #62a8cc 0%, #b589c4 52%, #6ab89b 100%)",
                              }}
                            >
                              <div
                                className="h-6 flex-1 rounded-lg"
                                style={{
                                  backgroundColor:
                                    opt.id === "clear"
                                      ? dark
                                        ? "rgba(18, 24, 32, 0.22)"
                                        : "rgba(255, 255, 255, 0.28)"
                                      : opt.id === "regular"
                                      ? dark
                                        ? "rgba(18, 24, 32, 0.48)"
                                        : "rgba(255, 255, 255, 0.55)"
                                      : dark
                                      ? "rgba(18, 24, 32, 0.78)"
                                      : "rgba(244, 248, 252, 0.84)",
                                  backdropFilter:
                                    opt.id === "clear"
                                      ? "blur(8px) saturate(200%)"
                                      : opt.id === "regular"
                                      ? "blur(14px) saturate(180%)"
                                      : "blur(20px) saturate(140%)",
                                  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.75)",
                                }}
                              />
                            </div>
                            <div
                              className="text-xs font-semibold"
                              style={{ color: active ? "var(--accent)" : "var(--ink)" }}
                            >
                              {opt.label}
                            </div>
                            <div
                              className="text-[11px] mt-0.5 leading-snug"
                              style={{ color: "var(--ink-3)" }}
                            >
                              {opt.subtitle}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  {/* Liquid Glass Transparency Slider */}
                  <section
                    className="pt-5 border-t space-y-3"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold">Glass transparency</div>
                        <div className="text-[11.5px]" style={{ color: "var(--ink-3)" }}>
                          Drag to adjust real time translucency, refraction clarity, and specular edge glint
                        </div>
                      </div>
                      <span
                        className="text-xs font-semibold tabular shrink-0"
                        style={{ color: "var(--accent)" }}
                      >
                        {glassPrefs.transparency}% · {transparencyLabel}
                      </span>
                    </div>

                    <div className="space-y-2.5 pt-1">
                      <LiquidGlassSlider
                        ariaLabel="Liquid Glass transparency"
                        value={glassPrefs.transparency}
                        min={0}
                        max={100}
                        step={1}
                        onPreview={(transparency) => {
                          onPreviewGlass({
                            style: glassPrefs.style,
                            transparency,
                          });
                        }}
                        onCommit={(transparency) => {
                          void onCommitGlass({
                            style: glassPrefs.style,
                            transparency,
                          });
                        }}
                      />

                      <div className="flex items-center justify-between gap-2">
                        {TRANSPARENCY_PRESETS.map((p) => {
                          const isNear = Math.abs(glassPrefs.transparency - p.value) <= 4;
                          return (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => {
                                const next: LiquidGlassPrefs = {
                                  style: glassPrefs.style,
                                  transparency: p.value,
                                };
                                onPreviewGlass(next);
                                void onCommitGlass(next);
                              }}
                              className="h-6 px-2.5 rounded-full text-[11px] font-medium cursor-pointer transition-all"
                              style={{
                                backgroundColor: isNear
                                  ? "var(--accent-soft)"
                                  : "var(--glass-control)",
                                color: isNear ? "var(--accent)" : "var(--ink-2)",
                              }}
                            >
                              {p.label} ({p.value}%)
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </section>
                </>
              )}

              {/* TAB 2: GENERAL & SYNC */}
              {section === "general" && (
                <>
                  {/* Software Updates */}
                  <section
                    className="pb-5 border-b flex flex-wrap items-center justify-between gap-3"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold flex items-center gap-1.5">
                        <ArrowDownCircle
                          className="w-3.5 h-3.5"
                          style={{ color: updateInfo?.update_available ? "var(--accent)" : "var(--ink-3)" }}
                        />
                        <span>App updates</span>
                      </div>
                      <div className="text-[11.5px] mt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
                        {updateInfo?.update_available
                          ? `MemoryDeck ${updateInfo.latest_version} is ready to install (you're on ${snapshot.app_version ?? updateInfo.current_version})`
                          : `Version ${snapshot.app_version ?? "1.0.5"} · Up to date`}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {onCheckForUpdates && (
                        <button
                          type="button"
                          disabled={checkingUpdate}
                          onClick={() => void onCheckForUpdates()}
                          className="h-8 px-3 rounded-full btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
                          <span>{checkingUpdate ? "Checking…" : "Check for updates"}</span>
                        </button>
                      )}
                      {updateInfo?.update_available && onOpenUpdateModal && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenUpdateModal();
                          }}
                          className="h-8 px-3.5 rounded-full btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ArrowDownCircle className="w-3.5 h-3.5" />
                          <span>Update to {updateInfo.latest_version}</span>
                        </button>
                      )}
                    </div>
                  </section>

                  <form onSubmit={handleSaveGeneral} className="space-y-4">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold flex items-center gap-1.5">
                        <FolderOpen className="w-3.5 h-3.5" style={{ color: "var(--ink-3)" }} />
                        <span>Shared memory folder</span>
                      </label>
                      <input
                        value={folderPath}
                        onChange={(e) => setFolderPath(e.target.value)}
                        className="glass-search-capsule w-full h-9 px-3 rounded-xl text-xs font-mono"
                        style={{ color: "var(--ink)" }}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">
                        Local Syncthing REST URL
                      </label>
                      <div className="flex gap-2">
                        <input
                          value={syncthingUrl}
                          onChange={(e) => setSyncthingUrl(e.target.value)}
                          className="glass-search-capsule flex-1 h-9 px-3 rounded-xl text-xs font-mono"
                          style={{ color: "var(--ink)" }}
                        />
                        <button
                          type="submit"
                          disabled={savingGeneral}
                          className="h-9 px-4 rounded-full btn-primary text-xs font-medium cursor-pointer disabled:opacity-50"
                        >
                          {savingGeneral ? "Saving…" : "Save"}
                        </button>
                      </div>
                    </div>
                  </form>

                  {/* Machine Role */}
                  <section
                    className="pt-5 border-t flex items-center justify-between gap-4"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div>
                      <div className="text-xs font-semibold">This Mac&apos;s role</div>
                      <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                        Primary Mac owns Git snapshots; Companion Mac syncs Markdown cleanly
                      </div>
                    </div>
                    <LiquidGlassTrack
                      orientation="horizontal"
                      variant="pill"
                      ariaLabel="Machine role"
                      value={snapshot.config.machine_role}
                      onChange={(r) => void handleRoleSwitch(r)}
                      className="liquid-glass-track p-0.5 rounded-full inline-flex items-center gap-0.5 shrink-0"
                      itemClassName="h-7 px-3 rounded-full text-xs font-medium transition-colors"
                      itemStyle={({ highlighted }) => ({
                        color: highlighted ? "var(--accent)" : "var(--ink-2)",
                      })}
                      options={[
                        { id: "primary_historian", content: () => "Primary Mac" },
                        { id: "secondary_node", content: () => "Companion Mac" },
                      ]}
                    />
                  </section>

                  {/* Automatic Git Snapshots */}
                  {isPrimary && (
                    <section
                      className="pt-5 border-t flex items-center justify-between gap-4"
                      style={{ borderColor: "var(--hairline)" }}
                    >
                      <div>
                        <div className="text-xs font-semibold">Automatic Git snapshots</div>
                        <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                          Commit memory changes automatically in the background
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          value={intervalMins}
                          onChange={(e) => {
                            const next = Number(e.target.value);
                            setIntervalMins(next);
                            if (snapshot.git.auto_snapshot_enabled) {
                              void handleToggleAutoSnapshot(true, next);
                            }
                          }}
                          className="h-7 px-2.5 rounded-full text-xs btn-subtle cursor-pointer"
                        >
                          <option value={15}>Every 15m</option>
                          <option value={30}>Every 30m</option>
                          <option value={60}>Every 60m</option>
                        </select>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={snapshot.git.auto_snapshot_enabled}
                          data-checked={snapshot.git.auto_snapshot_enabled}
                          onClick={() =>
                            void handleToggleAutoSnapshot(!snapshot.git.auto_snapshot_enabled)
                          }
                          className="switch-track"
                        >
                          <span className="switch-thumb" />
                        </button>
                      </div>
                    </section>
                  )}

                  {/* Cloud MCP & Two-Way Sync */}
                  <section
                    className="pt-5 border-t space-y-3"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold flex items-center gap-1.5">
                          <Cloud className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
                          <span>Cloud MCP &amp; Two Way Sync</span>
                        </div>
                        <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                          Route local agents to your remote Streamable HTTP MCP server and keep local Markdown in sync
                        </div>
                      </div>
                      <span
                        className="h-6 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1.5 shrink-0"
                        style={{
                          backgroundColor:
                            cloudStatus?.active_in_manifest && cloudStatus?.configured
                              ? "var(--ok-soft, rgba(34,197,94,0.12))"
                              : "var(--glass-control)",
                          color:
                            cloudStatus?.active_in_manifest && cloudStatus?.configured
                              ? "var(--ok)"
                              : "var(--ink-2)",
                        }}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{
                            backgroundColor:
                              cloudStatus?.active_in_manifest && cloudStatus?.configured
                                ? "var(--ok)"
                                : cloudStatus?.configured
                                ? "var(--accent)"
                                : "var(--ink-3)",
                          }}
                        />
                        {cloudStatus?.active_in_manifest && cloudStatus?.configured
                          ? "Cloud MCP active"
                          : cloudStatus?.configured
                          ? "Credentials saved"
                          : "Local Rust MCP"}
                      </span>
                    </div>

                    <form onSubmit={handleConnectCloudMcp} className="space-y-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium block" style={{ color: "var(--ink-2)" }}>
                          Cloud MCP endpoint URL
                        </label>
                        <input
                          type="url"
                          value={cloudUrl}
                          onChange={(e) => setCloudUrl(e.target.value)}
                          placeholder="https://your-service.run.app/mcp"
                          className="glass-search-capsule w-full h-9 px-3 rounded-xl text-xs font-mono"
                          style={{ color: "var(--ink)" }}
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium block" style={{ color: "var(--ink-2)" }}>
                          Personal Access Token (stored locally in ~/.memorydeck/cloud_mcp.json)
                        </label>
                        <input
                          type="password"
                          value={cloudToken}
                          onChange={(e) => setCloudToken(e.target.value)}
                          placeholder={
                            cloudStatus?.has_token
                              ? `Saved (${cloudStatus.token_preview}) — leave blank to keep`
                              : "Paste Bearer token from your Cloud MCP hub"
                          }
                          autoComplete="off"
                          className="glass-search-capsule w-full h-9 px-3 rounded-xl text-xs font-mono"
                          style={{ color: "var(--ink)" }}
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="submit"
                          disabled={cloudBusy !== null}
                          className="h-8 px-3.5 rounded-full btn-primary text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <Cloud className="w-3.5 h-3.5" />
                          <span>
                            {cloudBusy === "connect"
                              ? "Connecting & migrating…"
                              : cloudStatus?.active_in_manifest
                              ? "Reverify & Resync All Agents"
                              : "Connect & Migrate All Agents"}
                          </span>
                        </button>

                        {cloudStatus?.configured && (
                          <button
                            type="button"
                            disabled={cloudBusy !== null}
                            onClick={() => void handleSyncCloudNow()}
                            className="h-8 px-3 rounded-full btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <ArrowLeftRight
                              className={`w-3.5 h-3.5 ${cloudBusy === "sync" ? "animate-pulse" : ""}`}
                            />
                            <span>
                              {cloudBusy === "sync" ? "Syncing…" : "Sync Cloud ↔ Local Now"}
                            </span>
                          </button>
                        )}

                        {cloudStatus?.active_in_manifest && (
                          <button
                            type="button"
                            disabled={cloudBusy !== null}
                            onClick={() => void handleDisconnectCloudMcp()}
                            className="h-8 px-3 rounded-full btn-ghost text-xs font-medium cursor-pointer disabled:opacity-50"
                          >
                            {cloudBusy === "disconnect" ? "Switching…" : "Use Local MCP"}
                          </button>
                        )}
                      </div>

                      {cloudStatus?.last_summary && (
                        <div className="text-[11px] pt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
                          Last cloud sync: {cloudStatus.last_summary}
                          {cloudStatus.active_in_manifest
                            ? " · Auto syncs every 1m, on app focus & on local edits"
                            : ""}
                        </div>
                      )}
                    </form>
                  </section>

                  {/* Local Search Index */}
                  <section
                    className="pt-5 border-t flex items-center justify-between gap-4"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div>
                      <div className="text-xs font-semibold">Local hybrid search index</div>
                      <div className="text-[11.5px] mt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
                        {snapshot.ollama_status.model_ready
                          ? `FTS5 + Ollama (${snapshot.ollama_status.active_model ?? "nomic-embed-text"}) · ${snapshot.ollama_status.indexed_vectors} vectors`
                          : "SQLite FTS5 keyword search (Ollama vectors optional)"}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={reindexing}
                      onClick={async () => {
                        setReindexing(true);
                        try {
                          await onReindex();
                        } finally {
                          setReindexing(false);
                        }
                      }}
                      className="h-8 px-3 rounded-full btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reindexing ? "animate-spin" : ""}`} />
                      <span>{reindexing ? "Reindexing…" : "Reindex"}</span>
                    </button>
                  </section>

                  {/* Remote Web & Companion Mac Scripts */}
                  <section
                    className="pt-5 border-t space-y-3"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div className="text-xs font-semibold">Remote HTTPS &amp; Companion Mac CLI</div>
                    <div className="flex items-center gap-2">
                      <pre
                        className="flex-1 px-3 py-2 rounded-xl font-mono text-[11px] overflow-x-auto"
                        style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
                      >
                        {remoteCmd}
                      </pre>
                      <button
                        type="button"
                        onClick={() => void copyText(remoteCmd, "HTTP MCP command")}
                        className="h-8 px-3 rounded-full btn-subtle text-xs font-medium cursor-pointer shrink-0"
                      >
                        Copy
                      </button>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            "bash ~/agent_memory/scripts/bootstrap_secondary_mac.sh",
                            "Companion Mac command"
                          )
                        }
                        className="h-7 px-3 rounded-full btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <ClipboardCopy className="w-3.5 h-3.5" />
                        <span>Copy Companion Mac script</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExportBootstrap()}
                        className="h-7 px-3 rounded-full btn-ghost text-xs inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Export script</span>
                      </button>
                    </div>
                  </section>
                </>
              )}

              {/* TAB 3: DREAM & AUTOMATION */}
              {section === "dream" && (
                <>
                  <section className="space-y-2.5">
                    <div>
                      <div className="text-xs font-semibold">Dream consolidation agent</div>
                      <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                        Runs inside a sandboxed zero tool temp directory and stages diffs for your review
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(dreamBrief?.available_dream_agents ?? []).length === 0 ? (
                        <div className="text-xs py-2" style={{ color: "var(--ink-3)" }}>
                          Loading installed agents…
                        </div>
                      ) : (
                        (dreamBrief?.available_dream_agents ?? []).map((ag) => {
                          const selected = activeDreamAgentId === ag.id;
                          const savedModel = dreamModelsByAgent[ag.id] ?? "";
                          return (
                            <button
                              key={ag.id}
                              type="button"
                              onClick={() => void handleSelectDreamAgent(ag.id)}
                              className="p-3 rounded-2xl text-left cursor-pointer transition-all"
                              style={{
                                backgroundColor: selected
                                  ? "var(--accent-soft)"
                                  : "var(--glass-control)",
                                boxShadow: selected
                                  ? "0 0 0 1.5px var(--accent), inset 0 1px 0 var(--glass-specular)"
                                  : "0 0 0 0.5px var(--glass-rim-outer), inset 0 1px 0 var(--glass-specular)",
                              }}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className="text-xs font-semibold"
                                  style={{ color: selected ? "var(--accent)" : "var(--ink)" }}
                                >
                                  {ag.label}
                                </span>
                                <span
                                  className="text-[10.5px] font-medium uppercase"
                                  style={{ color: "var(--ok)" }}
                                >
                                  {ag.kind === "ollama" ? "Local" : "CLI"}
                                </span>
                              </div>
                              <div
                                className="text-[11px] mt-0.5 truncate"
                                style={{ color: "var(--ink-3)" }}
                              >
                                {ag.detail}
                              </div>
                              {savedModel && (
                                <div
                                  className="text-[10.5px] font-mono mt-1 truncate"
                                  style={{ color: selected ? "var(--accent)" : "var(--ink-2)" }}
                                >
                                  Model: {savedModel}
                                </div>
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>

                    {activeDreamAgentId && (() => {
                      const activeMeta = (dreamBrief?.available_dream_agents ?? []).find(
                        (a) => a.id === activeDreamAgentId
                      );
                      const fetched = fetchedModelsByAgent[activeDreamAgentId];
                      const models = fetched?.models ?? [];
                      const isFetching = loadingModelsFor === activeDreamAgentId;
                      const savedModel = dreamModelsByAgent[activeDreamAgentId] ?? "";
                      const isOllama = activeDreamAgentId === "ollama";
                      const effectiveValue =
                        isOllama && !savedModel && models.length > 0 ? models[0].id : savedModel;
                      const savedMissingFromList =
                        Boolean(effectiveValue) && !models.some((m) => m.id === effectiveValue);

                      return (
                        <div
                          className="mt-3 p-3 rounded-2xl space-y-2"
                          style={{
                            backgroundColor: "var(--glass-control)",
                            boxShadow:
                              "0 0 0 0.5px var(--glass-rim-outer), inset 0 1px 0 var(--glass-specular)",
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label
                              htmlFor="settings-dream-model"
                              className="text-xs font-semibold"
                            >
                              Model for {activeMeta?.label ?? activeDreamAgentId}
                            </label>
                            <button
                              type="button"
                              disabled={isFetching}
                              onClick={() => void fetchModelsForAgent(activeDreamAgentId, true)}
                              className="h-6 px-2 rounded-full btn-ghost text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              title="Re-fetch live models from CLI"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${isFetching ? "animate-spin" : ""}`}
                              />
                              <span>{isFetching ? "Fetching…" : "Refresh models"}</span>
                            </button>
                          </div>

                          <div className="flex items-center gap-2">
                            <select
                              id="settings-dream-model"
                              disabled={isFetching && models.length === 0}
                              value={editingCustomModel ? "__custom__" : effectiveValue}
                              onChange={(e) =>
                                void handleSelectDreamModel(activeDreamAgentId, e.target.value)
                              }
                              className="flex-1 min-w-0 h-8 px-2.5 rounded-xl text-xs font-medium cursor-pointer border"
                              style={{
                                backgroundColor: "var(--surface)",
                                borderColor: "var(--hairline-strong)",
                                color: "var(--ink)",
                              }}
                            >
                              {!isOllama && <option value="">CLI default</option>}
                              {isOllama && models.length === 0 && !savedMissingFromList && (
                                <option value="">
                                  {isFetching ? "Loading models…" : "No local chat models"}
                                </option>
                              )}
                              {savedMissingFromList && (
                                <option value={effectiveValue}>{effectiveValue}</option>
                              )}
                              {models.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.label}
                                  {m.is_default ? " (default)" : ""}
                                </option>
                              ))}
                              {!isOllama && <option value="__custom__">Custom model ID…</option>}
                            </select>
                          </div>

                          {editingCustomModel && (
                            <form
                              onSubmit={handleSaveCustomDreamModel}
                              className="flex items-center gap-2 pt-0.5"
                            >
                              <input
                                type="text"
                                value={customModelDraft}
                                onChange={(e) => setCustomModelDraft(e.target.value)}
                                placeholder="Enter model ID accepted by this CLI"
                                className="flex-1 min-w-0 h-7 px-2.5 rounded-lg text-xs font-mono border"
                                style={{
                                  backgroundColor: "var(--surface)",
                                  borderColor: "var(--hairline-strong)",
                                  color: "var(--ink)",
                                }}
                                autoFocus
                              />
                              <button
                                type="submit"
                                className="h-7 px-2.5 rounded-lg btn-primary text-xs font-medium cursor-pointer"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingCustomModel(false)}
                                className="h-7 px-2 rounded-lg btn-ghost text-xs cursor-pointer"
                              >
                                Cancel
                              </button>
                            </form>
                          )}

                          <div className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                            {isFetching
                              ? `Fetching live model list from ${activeMeta?.label ?? activeDreamAgentId}…`
                              : modelErrorsByAgent[activeDreamAgentId]
                              ? modelErrorsByAgent[activeDreamAgentId]
                              : fetched
                              ? `Fetched from ${fetched.source} · ${models.length} model${
                                  models.length === 1 ? "" : "s"
                                }`
                              : "Each CLI stores its own model preference."}
                          </div>
                        </div>
                      );
                    })()}
                  </section>

                  <section
                    className="pt-5 border-t flex flex-wrap items-center justify-between gap-4"
                    style={{ borderColor: "var(--hairline)" }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold tabular">
                        Daily Dream consolidation ({formatDreamTime(dreamHour, dreamMinute)} HKT)
                      </div>
                      <div className="text-[11.5px] mt-0.5" style={{ color: "var(--ink-3)" }}>
                        Runs your selected Dream agent (with deterministic fallback) and stages proposals for review without modifying notes automatically
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <input
                        type="time"
                        aria-label="Daily consolidation time"
                        disabled={!isPrimary}
                        value={formatDreamTime(dreamHour, dreamMinute)}
                        onChange={(e) => handleDreamTimeChange(e.target.value)}
                        onBlur={commitDreamTimeIfChanged}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.currentTarget.blur();
                          }
                        }}
                        className="h-7 px-2.5 rounded-full text-xs font-mono tabular btn-subtle cursor-pointer disabled:opacity-45"
                        style={{ color: "var(--ink)" }}
                      />
                      <button
                        type="button"
                        role="switch"
                        disabled={!isPrimary}
                        aria-checked={Boolean(snapshot.config.auto_dream_enabled)}
                        data-checked={Boolean(snapshot.config.auto_dream_enabled)}
                        onClick={() =>
                          void handleToggleAutoDream(!snapshot.config.auto_dream_enabled)
                        }
                        className="switch-track shrink-0 disabled:opacity-45"
                      >
                        <span className="switch-thumb" />
                      </button>
                    </div>
                  </section>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
