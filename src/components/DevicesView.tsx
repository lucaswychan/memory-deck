import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Cloud,
  Copy,
  GitBranch,
  Laptop,
  Link2,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  DashboardSnapshot,
  DevicesOverview,
  DirectTunnelStatus,
  LinkedDevice,
  MachineRole,
  SyncAllDevicesReport,
} from "../types";
import { StatusDot } from "./AgentIcon";

interface DevicesViewProps {
  snapshot: DashboardSnapshot;
  syncingDevices: boolean;
  enablingPeer: boolean;
  lastDeviceSync: SyncAllDevicesReport | null;
  onSyncAllDevices: () => Promise<void>;
  onEnablePeerSync: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

function formatRelativeTime(iso: string, _nowTick?: number): string {
  if (!iso) return "Never";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso.slice(0, 16);
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function formatExpiry(epochSec?: number | null): string {
  if (!epochSec) return "";
  const d = new Date(epochSec * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function DevicesView({
  snapshot,
  syncingDevices,
  enablingPeer,
  lastDeviceSync,
  onSyncAllDevices,
  onEnablePeerSync,
  onRefresh,
  onNotify,
}: DevicesViewProps) {
  const [overview, setOverview] = useState<DevicesOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(0);

  const [showPairModal, setShowPairModal] = useState(false);
  const [peerIdInput, setPeerIdInput] = useState("");
  const [peerNameInput, setPeerNameInput] = useState("MacBook");
  const [pairing, setPairing] = useState(false);

  const [showGitRemote, setShowGitRemote] = useState(false);
  const [gitRemoteInput, setGitRemoteInput] = useState("");
  const [savingRemote, setSavingRemote] = useState(false);
  const [updatingRole, setUpdatingRole] = useState(false);

  const [confirmUnpairId, setConfirmUnpairId] = useState<string | null>(null);
  const [unpairing, setUnpairing] = useState(false);
  const [confirmRevokeClient, setConfirmRevokeClient] = useState<string | null>(null);
  const [revokingClient, setRevokingClient] = useState<string | null>(null);

  const [tunnelStatus, setTunnelStatus] = useState<DirectTunnelStatus | null>(null);
  const [showTunnelSetup, setShowTunnelSetup] = useState(false);
  const [tunnelTab, setTunnelTab] = useState<"cloudflare" | "tailscale">("cloudflare");
  const [cfHostname, setCfHostname] = useState("");
  const [cfToken, setCfToken] = useState("");
  const [tunnelBusy, setTunnelBusy] = useState(false);

  const reqSeqRef = useRef(0);
  const prevEnablingRef = useRef(enablingPeer);

  const loadOverview = useCallback(async (preserveTunnelStatus = false) => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const data = await api.getDevicesOverview();
      if (seq !== reqSeqRef.current) return;
      setOverview(data);
      const directTun = data.direct_tunnel ?? null;
      if (directTun && !preserveTunnelStatus) {
        setTunnelStatus(directTun);
      }
      if (directTun?.hostname) {
        setCfHostname((prev) => prev || directTun.hostname || "");
      }
      setSelectedId((prev) =>
        prev && data.devices.some((d) => d.device_id === prev)
          ? prev
          : data.devices[0]?.device_id ?? null
      );
    } catch (e) {
      if (seq === reqSeqRef.current) {
        onNotify(`Could not load devices: ${String(e)}`);
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [onNotify]);

  const handleSetupCloudflareTunnel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cfHostname.trim() || !cfToken.trim()) {
      onNotify("Enter both your Cloudflare hostname and tunnel token.");
      return;
    }
    setTunnelBusy(true);
    try {
      const res = await api.setupCloudflareNamedTunnel(cfHostname.trim(), cfToken.trim());
      setCfToken("");
      setTunnelStatus(res);
      setShowTunnelSetup(false);
      onNotify(res.message || "Cloudflare Named Tunnel configured.");
      await loadOverview(true);
    } catch (err) {
      onNotify(`Tunnel setup failed: ${String(err)}`);
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleSetupTailscaleFunnel = async () => {
    setTunnelBusy(true);
    try {
      const res = await api.setupTailscaleFunnel();
      setTunnelStatus(res);
      setShowTunnelSetup(false);
      onNotify(res.message || "Tailscale Funnel enabled.");
      await loadOverview(true);
    } catch (err) {
      onNotify(`Tailscale Funnel failed: ${String(err)}`);
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleDisconnectDirectTunnel = async () => {
    setTunnelBusy(true);
    try {
      const res = await api.disconnectDirectTunnel();
      setTunnelStatus(res);
      onNotify(res.message || "Direct Mac Tunnel disconnected.");
      await loadOverview();
    } catch (err) {
      onNotify(`Could not disconnect tunnel: ${String(err)}`);
    } finally {
      setTunnelBusy(false);
    }
  };

  useEffect(() => {
    loadOverview();
  }, [loadOverview, snapshot.devices_count, lastDeviceSync?.timestamp]);

  // Reload overview automatically when a hoisted Peer Sync setup finishes
  useEffect(() => {
    if (prevEnablingRef.current && !enablingPeer) {
      loadOverview();
    }
    prevEnablingRef.current = enablingPeer;
  }, [enablingPeer, loadOverview]);

  // Keep relative timestamps fresh every 30 seconds
  useEffect(() => {
    const t = window.setInterval(() => setNowTick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!showPairModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pairing && !e.defaultPrevented) {
        const modals = document.querySelectorAll('[data-modal="true"]');
        if (modals.length > 1) return;
        e.preventDefault();
        setShowPairModal(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showPairModal, pairing]);

  useEffect(() => {
    setConfirmUnpairId(null);
  }, [selectedId]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Copied ${label}`);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        onNotify(`Copied ${label}`);
      } catch {
        onNotify(`Could not copy ${label}`);
      }
    }
  };

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!peerIdInput.trim()) return;
    setPairing(true);
    try {
      const msg = await api.pairSyncthingDevice(peerIdInput.trim(), peerNameInput.trim() || "MacBook");
      setPeerIdInput("");
      setShowPairModal(false);
      await loadOverview();
      await onRefresh();
      onNotify(msg);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setPairing(false);
    }
  };

  const handleOpenGitRemoteEditor = () => {
    if (showGitRemote) {
      setShowGitRemote(false);
    } else {
      setGitRemoteInput(overview?.git_remote_url ?? "");
      setShowGitRemote(true);
    }
  };

  const handleSaveGitRemote = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRemote(true);
    try {
      const msg = await api.setVaultGitRemote(gitRemoteInput.trim());
      setShowGitRemote(false);
      await loadOverview();
      await onRefresh();
      onNotify(msg);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setSavingRemote(false);
    }
  };

  const handleDisconnectGitRemote = async () => {
    setSavingRemote(true);
    try {
      const msg = await api.setVaultGitRemote("");
      setShowGitRemote(false);
      setGitRemoteInput("");
      await loadOverview();
      await onRefresh();
      onNotify(msg);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setSavingRemote(false);
    }
  };

  const handleSwitchRole = async (nextRole: MachineRole) => {
    if (snapshot.config.machine_role === nextRole) return;
    setUpdatingRole(true);
    try {
      await api.updateAppConfig({ ...snapshot.config, machine_role: nextRole });
      await onRefresh();
      await loadOverview();
      onNotify(
        nextRole === "primary_historian"
          ? "Switched this Mac to Primary Mac"
          : "Switched this Mac to Companion Mac"
      );
    } catch (err) {
      onNotify(String(err));
    } finally {
      setUpdatingRole(false);
    }
  };

  const handleUnpairDevice = async (dev: LinkedDevice) => {
    if (confirmUnpairId !== dev.device_id) {
      setConfirmUnpairId(dev.device_id);
      return;
    }
    setUnpairing(true);
    try {
      const msg = await api.unpairDevice(dev.device_id, dev.syncthing_device_id);
      setConfirmUnpairId(null);
      await loadOverview();
      await onRefresh();
      onNotify(msg);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setUnpairing(false);
    }
  };

  const handleRevokeCloudClient = async (clientName: string) => {
    if (confirmRevokeClient !== clientName) {
      setConfirmRevokeClient(clientName);
      return;
    }
    setRevokingClient(clientName);
    try {
      const msg = await api.revokeCloudClient(clientName);
      setConfirmRevokeClient(null);
      await loadOverview();
      await onRefresh();
      onNotify(msg);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setRevokingClient(null);
    }
  };

  const devices = overview?.devices ?? [];
  const cloudClients = overview?.cloud_clients ?? [];
  const connectedCloudCount = cloudClients.filter((c) => c.status === "connected").length;
  const selectedDevice: LinkedDevice | null =
    devices.find((d) => d.device_id === selectedId) ?? devices[0] ?? null;

  const statusTone = (st: string) => {
    if (st === "online") return "green";
    if (st === "syncing" || st === "idle") return "amber";
    return "disabled";
  };

  const remoteStartCmd =
    `/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-mcp --http --port 7842 --dir "${snapshot.config.vault_path}" --token "$(openssl rand -hex 24)"`;

  return (
    <div className="h-full flex overflow-hidden">
      {/* Main Devices List */}
      <div className="flex-1 overflow-y-auto px-12 pt-8 pb-16">
        <div className="max-w-[680px] space-y-8">
          <header className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: "var(--ink)" }}>
                Devices
              </h1>
              <p className="text-[13px] tabular" style={{ color: "var(--ink-2)" }}>
                {devices.length} linked Mac{devices.length === 1 ? "" : "s"}
                {connectedCloudCount > 0
                  ? `, ${connectedCloudCount} connected cloud app${connectedCloudCount === 1 ? "" : "s"}`
                  : ""}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {overview?.syncthing_running && (
                <button
                  onClick={() => setShowPairModal(true)}
                  className="h-8 px-2.5 rounded-lg text-xs font-medium btn-subtle inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Link Mac</span>
                </button>
              )}
              <button
                onClick={onSyncAllDevices}
                disabled={syncingDevices}
                className="h-8 px-3.5 rounded-lg text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingDevices ? "animate-spin" : ""}`} />
                <span>{syncingDevices ? "Syncing…" : "Sync all devices"}</span>
              </button>
            </div>
          </header>

          {lastDeviceSync && (
            <div
              className="px-3.5 py-2.5 rounded-xl space-y-1.5 text-xs"
              style={{
                backgroundColor: lastDeviceSync.has_errors
                  ? "var(--err-soft)"
                  : "var(--surface-subtle)",
                color: lastDeviceSync.has_errors ? "var(--err)" : "var(--ink-2)",
              }}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  {lastDeviceSync.has_errors && (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate font-medium">{lastDeviceSync.summary}</span>
                </div>
                <span
                  className="tabular shrink-0"
                  style={{ color: lastDeviceSync.has_errors ? "var(--err)" : "var(--ink-3)" }}
                >
                  {formatRelativeTime(lastDeviceSync.timestamp, nowTick)}
                </span>
              </div>
              {lastDeviceSync.has_errors && lastDeviceSync.errors.length > 0 && (
                <ul className="pl-5 list-disc space-y-0.5 text-[11.5px] break-words">
                  {lastDeviceSync.errors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Linked Macs Roster */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-medium" style={{ color: "var(--ink-3)" }}>
                Linked Macs
              </h2>
              <button
                onClick={() => loadOverview()}
                disabled={loading}
                className="text-[11.5px] btn-ghost px-2 py-0.5 rounded cursor-pointer"
              >
                Refresh
              </button>
            </div>

            {loading && !overview ? (
              <div className="py-6 text-xs" style={{ color: "var(--ink-3)" }}>
                Checking linked devices…
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                {devices.map((dev) => {
                  const isSel = selectedDevice?.device_id === dev.device_id;
                  return (
                    <div
                      key={dev.device_id}
                      onClick={() => setSelectedId(dev.device_id)}
                      data-selected={isSel}
                      className="row-interactive px-3 -mx-3 py-3 rounded-lg flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <StatusDot status={statusTone(dev.status)} />
                        {dev.machine_role === "primary_historian" ? (
                          <Server className="w-4 h-4 shrink-0" style={{ color: "var(--ink-2)" }} />
                        ) : (
                          <Laptop className="w-4 h-4 shrink-0" style={{ color: "var(--ink-2)" }} />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[13.5px] font-medium truncate" style={{ color: "var(--ink)" }}>
                              {dev.display_name}
                            </span>
                            {dev.is_this_device && (
                              <span
                                className="text-[10.5px] font-medium px-1.5 py-0.5 rounded"
                                style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                              >
                                This Mac
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] mt-0.5 tabular" style={{ color: "var(--ink-3)" }}>
                            {dev.machine_role === "primary_historian" ? "Primary Host" : "Companion Mac"}
                            {dev.connected_agents.length > 0
                              ? ` · ${dev.connected_agents.length} agent${dev.connected_agents.length === 1 ? "" : "s"}`
                              : ""}
                            {dev.sync_completion_pct !== null && dev.sync_completion_pct !== undefined
                              ? ` · ${dev.sync_completion_pct}% synced`
                              : ""}
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className="text-xs capitalize"
                          style={{
                            color:
                              dev.status === "online"
                                ? "var(--ok)"
                                : dev.status === "syncing" || dev.status === "idle"
                                ? "var(--warn)"
                                : "var(--ink-3)",
                          }}
                        >
                          {dev.status}
                        </div>
                        <div className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
                          {formatRelativeTime(dev.last_seen_at, nowTick)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Zero-CLI Multi-Mac Sync Setup */}
          <section className="pt-6 border-t space-y-4" style={{ borderColor: "var(--hairline)" }}>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                  Mac to Mac sync transport
                </h2>
                <p className="text-xs leading-relaxed" style={{ color: "var(--ink-2)" }}>
                  {overview?.syncthing_running
                    ? `Peer sync active (Syncthing ${overview.syncthing_version ?? ""}). Clicking "Sync all devices" pushes updates immediately to every paired Mac.`
                    : "Turn on peer sync so your Mac mini and MacBook stay in sync automatically over LAN or Tailscale with zero terminal commands."}
                </p>
              </div>
              {!overview?.syncthing_running && (
                <button
                  onClick={onEnablePeerSync}
                  disabled={enablingPeer}
                  className="h-8 px-3 rounded-lg text-xs font-medium btn-subtle shrink-0 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {enablingPeer ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Link2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {enablingPeer
                      ? overview?.syncthing_installed
                        ? "Starting Peer Sync…"
                        : "Installing Syncthing…"
                      : overview?.syncthing_installed
                      ? "Start Peer Sync"
                      : "Enable Peer Sync"}
                  </span>
                </button>
              )}
            </div>

            {overview?.this_syncthing_id && (
              <div
                className="px-3.5 py-2.5 rounded-lg flex items-center justify-between gap-3 text-xs"
                style={{ backgroundColor: "var(--surface-subtle)" }}
              >
                <div className="min-w-0">
                  <div className="text-[11px]" style={{ color: "var(--ink-3)" }}>
                    This Mac&apos;s Pairing ID
                  </div>
                  <div className="font-mono text-[11.5px] truncate select-text" style={{ color: "var(--ink)" }}>
                    {overview.this_syncthing_id}
                  </div>
                </div>
                <button
                  onClick={() => copyText(overview.this_syncthing_id!, "Mac Pairing ID")}
                  className="h-7 px-2.5 rounded-md btn-subtle text-xs inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  <span>Copy</span>
                </button>
              </div>
            )}

            {/* Optional Private Git Remote Sync */}
            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <GitBranch className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--ink-3)" }} />
                <span className="truncate select-text" style={{ color: "var(--ink-2)" }}>
                  {overview?.git_remote_url
                    ? `Git remote: ${overview.git_remote_url}`
                    : "Optional: attach a private Git repository for cloud backup and sync"}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                {overview?.git_remote_url && !showGitRemote && (
                  <button
                    type="button"
                    disabled={savingRemote}
                    onClick={handleDisconnectGitRemote}
                    className="text-xs cursor-pointer disabled:opacity-50"
                    style={{ color: "var(--err)" }}
                  >
                    Disconnect
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleOpenGitRemoteEditor}
                  className="text-xs font-medium cursor-pointer"
                  style={{ color: "var(--accent)" }}
                >
                  {showGitRemote ? "Cancel" : overview?.git_remote_url ? "Edit" : "Configure"}
                </button>
              </div>
            </div>

            {showGitRemote && (
              <form onSubmit={handleSaveGitRemote} className="flex gap-2 text-xs">
                <input
                  value={gitRemoteInput}
                  onChange={(e) => setGitRemoteInput(e.target.value)}
                  placeholder="https://github.com/you/private-agent-memory.git"
                  className="flex-1 h-8 px-2.5 rounded-lg border font-mono"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: "var(--hairline-strong)",
                    color: "var(--ink)",
                  }}
                />
                <button
                  type="submit"
                  disabled={savingRemote}
                  className="h-8 px-3 rounded-lg btn-primary font-medium cursor-pointer disabled:opacity-50"
                >
                  {savingRemote ? "Saving…" : "Save"}
                </button>
              </form>
            )}
          </section>

          {/* Connected Cloud Apps (Remote OAuth MCP) */}
          <section className="pt-6 border-t space-y-3" style={{ borderColor: "var(--hairline)" }}>
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-medium" style={{ color: "var(--ink-3)" }}>
                Connected web &amp; chat apps
              </h2>
              <span className="text-[11px] flex items-center gap-1.5" style={{ color: "var(--ink-3)" }}>
                <StatusDot
                  status={
                    overview?.remote_tunnel.cloud_mcp_active ||
                    overview?.remote_tunnel.http_mcp_running
                      ? "green"
                      : "disabled"
                  }
                />
                <span>
                  {overview?.remote_tunnel.cloud_mcp_active
                    ? "Cloud MCP live"
                    : overview?.remote_tunnel.http_mcp_running
                    ? overview.remote_tunnel.tunnel_running
                      ? "HTTPS tunnel live"
                      : "Local HTTP active"
                    : "Remote server stopped"}
                </span>
              </span>
            </div>

            {cloudClients.length === 0 ? (
              <p className="text-xs" style={{ color: "var(--ink-3)" }}>
                No web or chat apps linked yet. Connect Gemini, ChatGPT, or iPhone via Secure Web Login to share this Mac&apos;s memory remotely.
              </p>
            ) : (
              <div className="divide-y" style={{ borderColor: "var(--hairline)" }}>
                {cloudClients.map((client) => {
                  const confirming = confirmRevokeClient === client.client_name;
                  const revoking = revokingClient === client.client_name;
                  return (
                    <div
                      key={client.client_name}
                      className="py-3 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <StatusDot status={client.status === "connected" ? "green" : "disabled"} />
                        <Cloud className="w-4 h-4 shrink-0" style={{ color: "var(--ink-2)" }} />
                        <div className="min-w-0">
                          <div className="font-medium truncate" style={{ color: "var(--ink)" }}>
                            {client.client_name}
                          </div>
                          <div className="text-[11px] truncate tabular" style={{ color: "var(--ink-3)" }}>
                            {client.status === "connected"
                              ? `Secure login active · ${client.active_tokens} session${client.active_tokens === 1 ? "" : "s"}${
                                  client.expires_at ? ` · valid until ${formatExpiry(client.expires_at)}` : ""
                                }`
                              : "Registered, waiting for sign in"}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className="text-[11.5px] capitalize"
                          style={{ color: client.status === "connected" ? "var(--ok)" : "var(--ink-3)" }}
                        >
                          {client.status}
                        </span>
                        {confirming && (
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeClient(null)}
                            className="text-[11px] btn-ghost px-1.5 py-0.5 rounded cursor-pointer"
                          >
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={revoking}
                          onClick={() => handleRevokeCloudClient(client.client_name)}
                          className={`text-[11px] px-2 py-0.5 rounded cursor-pointer disabled:opacity-50 ${
                            confirming ? "text-white font-medium" : "btn-ghost"
                          }`}
                          style={confirming ? { backgroundColor: "var(--err-solid)" } : undefined}
                        >
                          {revoking ? "Revoking…" : confirming ? "Confirm revoke" : "Revoke"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {overview?.remote_tunnel.public_url && (
              <div
                className="px-3.5 py-2 rounded-lg flex items-center justify-between gap-3 text-xs"
                style={{ backgroundColor: "var(--surface-subtle)" }}
              >
                <div className="min-w-0">
                  <div className="text-[10.5px]" style={{ color: "var(--ink-3)" }}>
                    {overview.remote_tunnel.cloud_mcp_active
                      ? "Cloud MCP endpoint (OAuth 2.1 + Bearer)"
                      : overview.remote_tunnel.tunnel_kind === "cloudflare_named"
                      ? "Cloudflare Named Tunnel MCP (permanent · host locked)"
                      : overview.remote_tunnel.tunnel_kind === "tailscale_funnel"
                      ? "Tailscale Funnel MCP (permanent · host locked)"
                      : "Local tunnel MCP endpoint"}
                  </div>
                  <div className="font-mono text-[11px] truncate select-text" style={{ color: "var(--ink-2)" }}>
                    {overview.remote_tunnel.public_url}
                  </div>
                </div>
                <button
                  onClick={() => copyText(overview.remote_tunnel.public_url!, "MCP URL")}
                  className="h-6 px-2 rounded btn-subtle text-[11px] shrink-0 cursor-pointer"
                >
                  Copy URL
                </button>
              </div>
            )}

            {overview?.remote_tunnel.mobile_app_url && (
              <div
                className="px-3.5 py-2 rounded-lg flex items-center justify-between gap-3 text-xs"
                style={{ backgroundColor: "var(--surface-subtle)" }}
              >
                <div className="min-w-0">
                  <div className="text-[10.5px]" style={{ color: "var(--ink-3)" }}>
                    iPhone /app companion URL
                  </div>
                  <div className="font-mono text-[11px] truncate select-text" style={{ color: "var(--ink-2)" }}>
                    {overview.remote_tunnel.mobile_app_url}
                  </div>
                </div>
                <button
                  onClick={() => copyText(overview.remote_tunnel.mobile_app_url!, "iPhone /app URL")}
                  className="h-6 px-2 rounded btn-subtle text-[11px] shrink-0 cursor-pointer"
                >
                  Copy URL
                </button>
              </div>
            )}

            {/* Direct Mac Tunnel 10-second setup (Cloudflare Named Tunnel + Tailscale Funnel) */}
            <div
              className="rounded-lg border px-3.5 py-3 space-y-2.5 text-xs"
              style={{ borderColor: "var(--hairline)", backgroundColor: "var(--surface-subtle)" }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--ok)" }} />
                  <span className="font-medium truncate" style={{ color: "var(--ink)" }}>
                    Direct Mac Tunnel
                  </span>
                  {tunnelStatus && tunnelStatus.provider !== "none" && (
                    <span
                      className="text-[10.5px] px-1.5 py-0.5 rounded"
                      style={{
                        backgroundColor: "var(--surface)",
                        color:
                          tunnelStatus.running && tunnelStatus.http_mcp_running
                            ? "var(--ok)"
                            : "var(--ink-3)",
                      }}
                    >
                      {tunnelStatus.provider === "cloudflare_named"
                        ? "Cloudflare Named"
                        : "Tailscale Funnel"}
                      {tunnelStatus.running && tunnelStatus.http_mcp_running ? "" : " (stopped)"}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {tunnelStatus && tunnelStatus.provider !== "none" && (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={handleDisconnectDirectTunnel}
                      className="h-6 px-2 rounded btn-ghost text-[11px] cursor-pointer disabled:opacity-50"
                    >
                      Disconnect
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowTunnelSetup((v) => !v)}
                    className="h-6 px-2.5 rounded btn-subtle text-[11px] cursor-pointer"
                  >
                    {showTunnelSetup
                      ? "Hide"
                      : tunnelStatus && tunnelStatus.provider !== "none"
                      ? "Configure"
                      : "Set up in 10s"}
                  </button>
                </div>
              </div>

              <div className="text-[11px] leading-relaxed" style={{ color: "var(--ink-3)" }}>
                Let Gemini, Muse, and iPhone write directly to this Mac with zero open ports, strict loopback isolation, OAuth 2.1 PKCE, and host header locking.
              </div>

              {showTunnelSetup && (
                <div className="pt-2 border-t space-y-3" style={{ borderColor: "var(--hairline)" }}>
                  <div className="flex gap-1 p-0.5 rounded-lg" style={{ backgroundColor: "var(--surface)" }}>
                    <button
                      type="button"
                      onClick={() => setTunnelTab("cloudflare")}
                      className={`flex-1 h-7 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                        tunnelTab === "cloudflare" ? "btn-primary" : "btn-ghost"
                      }`}
                    >
                      Cloudflare Named Tunnel
                    </button>
                    <button
                      type="button"
                      onClick={() => setTunnelTab("tailscale")}
                      className={`flex-1 h-7 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                        tunnelTab === "tailscale" ? "btn-primary" : "btn-ghost"
                      }`}
                    >
                      Tailscale Funnel (Free, no domain)
                    </button>
                  </div>

                  {tunnelTab === "cloudflare" ? (
                    <form onSubmit={handleSetupCloudflareTunnel} className="space-y-2">
                      <input
                        type="text"
                        value={cfHostname}
                        onChange={(e) => setCfHostname(e.target.value)}
                        placeholder="Hostname (e.g. mcp.yourdomain.com)"
                        className="w-full h-8 px-2.5 rounded-lg border font-mono text-[11.5px]"
                        style={{
                          backgroundColor: "var(--surface)",
                          borderColor: "var(--hairline-strong)",
                          color: "var(--ink)",
                        }}
                      />
                      <input
                        type="password"
                        value={cfToken}
                        onChange={(e) => setCfToken(e.target.value)}
                        placeholder="Cloudflare Tunnel Token (eyJ...)"
                        autoComplete="off"
                        className="w-full h-8 px-2.5 rounded-lg border font-mono text-[11.5px]"
                        style={{
                          backgroundColor: "var(--surface)",
                          borderColor: "var(--hairline-strong)",
                          color: "var(--ink)",
                        }}
                      />
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[10.5px]" style={{ color: "var(--ink-3)" }}>
                          {tunnelStatus?.cloudflared_installed
                            ? "Saved mode 0600 (--token-file, hidden from ps)"
                            : "Install cloudflared first: brew install cloudflared"}
                        </span>
                        <button
                          type="submit"
                          disabled={tunnelBusy || !tunnelStatus?.cloudflared_installed}
                          className="h-7 px-3 rounded-lg btn-primary text-[11px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          {tunnelBusy ? "Connecting…" : "Connect Tunnel"}
                        </button>
                      </div>
                      <details className="text-[11px] pt-1" style={{ color: "var(--ink-3)" }}>
                        <summary className="cursor-pointer">3-step Cloudflare Dashboard checklist</summary>
                        <ol className="list-decimal pl-4 mt-1.5 space-y-0.5">
                          <li>Open Cloudflare Zero Trust → Networks → Tunnels → Create a tunnel.</li>
                          <li>Add Public Hostname (e.g. mcp.yourdomain.com) → Service: http://127.0.0.1:7842.</li>
                          <li>Copy the Tunnel Token (eyJ…) and paste it above.</li>
                        </ol>
                      </details>
                    </form>
                  ) : (
                    <div className="space-y-2">
                      <div className="text-[11px]" style={{ color: "var(--ink-2)" }}>
                        {!tunnelStatus?.tailscale_installed ? (
                          <span>Install Tailscale for macOS (free plan) to get a permanent HTTPS URL with no domain needed.</span>
                        ) : !tunnelStatus.tailscale_running ? (
                          <span>
                            Tailscale is installed ({tunnelStatus.tailscale_dns_name || "ready"}) but currently stopped. Open Tailscale in your menu bar and click Connect, then enable below.
                          </span>
                        ) : (
                          <span>
                            Ready for permanent HTTPS at{" "}
                            <code className="font-mono">https://{tunnelStatus.tailscale_dns_name}/mcp</code>
                          </span>
                        )}
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={tunnelBusy || !tunnelStatus?.tailscale_installed}
                          onClick={handleSetupTailscaleFunnel}
                          className="h-7 px-3 rounded-lg btn-primary text-[11px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          {tunnelBusy ? "Enabling…" : "Enable Permanent Funnel"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {overview &&
              !overview.remote_tunnel.cloud_mcp_active &&
              !overview.remote_tunnel.http_mcp_running && (
              <details className="pt-1 text-xs">
                <summary className="cursor-pointer" style={{ color: "var(--ink-3)" }}>
                  How to start Remote HTTP MCP for Gemini Web or Mobile
                </summary>
                <div className="mt-2.5 flex items-center gap-2">
                  <pre
                    className="flex-1 px-3 py-2 rounded-lg font-mono text-[11px] overflow-x-auto select-text"
                    style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
                  >
                    {remoteStartCmd}
                  </pre>
                  <button
                    type="button"
                    onClick={() => copyText(remoteStartCmd, "Remote MCP command")}
                    className="h-8 px-2.5 rounded-lg btn-subtle shrink-0 cursor-pointer"
                  >
                    Copy
                  </button>
                </div>
              </details>
            )}
          </section>
        </div>
      </div>

      {/* Right Device Inspector */}
      {selectedDevice && (
        <aside
          className="glass-pane-detail w-[330px] shrink-0 border-l overflow-y-auto px-6 pt-8 pb-8 space-y-6 text-xs"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div>
            <h2 className="text-[15px] font-semibold" style={{ color: "var(--ink)" }}>
              {selectedDevice.display_name}
            </h2>
            <div className="text-[11.5px] font-mono mt-0.5 select-text" style={{ color: "var(--ink-3)" }}>
              {selectedDevice.hostname}
            </div>
          </div>

          <dl className="space-y-4">
            <div className="space-y-1">
              <dt className="font-medium" style={{ color: "var(--ink-2)" }}>
                Machine role
              </dt>
              {selectedDevice.is_this_device ? (
                <dd className="flex gap-1.5 pt-1">
                  {(
                    [
                      { id: "primary_historian", label: "Primary Host" },
                      { id: "secondary_node", label: "Companion Mac" },
                    ] as const
                  ).map((r) => {
                    const active = snapshot.config.machine_role === r.id;
                    return (
                      <button
                        key={r.id}
                        disabled={updatingRole}
                        onClick={() => handleSwitchRole(r.id)}
                        className="h-7 px-2.5 rounded-md text-xs font-medium cursor-pointer"
                        style={{
                          backgroundColor: active ? "var(--accent-soft)" : "var(--surface-subtle)",
                          color: active ? "var(--accent)" : "var(--ink-2)",
                        }}
                      >
                        {r.label}
                      </button>
                    );
                  })}
                </dd>
              ) : (
                <dd style={{ color: "var(--ink-3)" }}>
                  {selectedDevice.machine_role === "primary_historian"
                    ? "Primary Host (owns Git history)"
                    : "Companion Mac (peer synced)"}
                </dd>
              )}
            </div>

            <div className="space-y-1">
              <dt className="font-medium" style={{ color: "var(--ink-2)" }}>
                Platform &amp; sync
              </dt>
              <dd style={{ color: "var(--ink-3)" }}>
                {selectedDevice.os_arch}
                {selectedDevice.app_version ? ` · MemoryDeck ${selectedDevice.app_version}` : ""}
              </dd>
              <dd className="tabular" style={{ color: "var(--ink-3)" }}>
                Transport: <span className="capitalize">{selectedDevice.transport}</span> · Last seen{" "}
                {formatRelativeTime(selectedDevice.last_seen_at, nowTick)}
              </dd>
            </div>

            <div className="space-y-1.5">
              <dt className="font-medium tabular" style={{ color: "var(--ink-2)" }}>
                Connected agents ({selectedDevice.connected_agents.length})
              </dt>
              {selectedDevice.connected_agents.length > 0 ? (
                <dd className="flex flex-wrap gap-1.5">
                  {selectedDevice.connected_agents.map((name) => (
                    <span
                      key={name}
                      className="px-2 py-0.5 rounded-md text-[11px]"
                      style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
                    >
                      {name}
                    </span>
                  ))}
                </dd>
              ) : (
                <dd style={{ color: "var(--ink-3)" }}>Waiting for first heartbeat from this device</dd>
              )}
            </div>

            {selectedDevice.syncthing_device_id && (
              <div className="space-y-1">
                <dt className="font-medium" style={{ color: "var(--ink-2)" }}>
                  Syncthing Pairing ID
                </dt>
                <dd className="font-mono text-[10.5px] break-all select-text" style={{ color: "var(--ink-3)" }}>
                  {selectedDevice.syncthing_device_id}
                </dd>
              </div>
            )}
          </dl>

          {!selectedDevice.is_this_device && (
            <div className="pt-4 border-t flex items-center justify-between gap-2" style={{ borderColor: "var(--hairline)" }}>
              {confirmUnpairId === selectedDevice.device_id ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfirmUnpairId(null)}
                    className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={unpairing}
                    onClick={() => handleUnpairDevice(selectedDevice)}
                    className="h-7 px-3 rounded-md text-white font-medium cursor-pointer disabled:opacity-50"
                    style={{ backgroundColor: "var(--err-solid)" }}
                  >
                    {unpairing ? "Removing…" : "Confirm remove"}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => handleUnpairDevice(selectedDevice)}
                  className="h-7 px-2.5 rounded-md btn-ghost inline-flex items-center gap-1.5 cursor-pointer"
                  style={{ color: "var(--err)" }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Unpair &amp; remove Mac</span>
                </button>
              )}
            </div>
          )}
        </aside>
      )}

      {/* Link a Mac Modal */}
      {showPairModal && (
        <div
          data-modal="true"
          onClick={() => {
            if (!pairing) setShowPairModal(false);
          }}
          className="glass-modal-veil fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel glass-bevel w-full max-w-md rounded-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ borderColor: "var(--hairline)" }}>
              <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                Link another Mac
              </h3>
              <button
                type="button"
                aria-label="Close"
                disabled={pairing}
                onClick={() => setShowPairModal(false)}
                className="p-1 rounded btn-ghost cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handlePairSubmit} className="p-5 space-y-4 text-xs">
              {overview?.this_syncthing_id && (
                <div
                  className="p-3 rounded-lg space-y-1.5"
                  style={{ backgroundColor: "var(--surface-subtle)" }}
                >
                  <div className="font-medium" style={{ color: "var(--ink)" }}>
                    Step 1: Copy this Mac&apos;s Pairing ID for your other Mac
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 font-mono text-[10.5px] truncate select-text" style={{ color: "var(--ink-2)" }}>
                      {overview.this_syncthing_id}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText(overview.this_syncthing_id!, "Mac Pairing ID")}
                      className="h-6 px-2 rounded btn-subtle text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </button>
                  </div>
                </div>
              )}

              <p style={{ color: "var(--ink-2)" }}>
                <strong>Step 2:</strong> On your second Mac, open MemoryDeck, choose{" "}
                <strong>Link to an existing Mac</strong> (or open the Devices tab), and paste its Pairing ID below.
              </p>

              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                  Mac name
                </label>
                <input
                  value={peerNameInput}
                  onChange={(e) => setPeerNameInput(e.target.value)}
                  placeholder="MacBook Pro"
                  className="w-full h-8 px-2.5 rounded-md border"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                  Other Mac&apos;s Pairing ID
                </label>
                <input
                  autoFocus
                  value={peerIdInput}
                  onChange={(e) => setPeerIdInput(e.target.value)}
                  placeholder="XXXXXXX-XXXXXXX-XXXXXXX-..."
                  required
                  className="w-full h-8 px-2.5 rounded-md border font-mono"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
              </div>
              <div className="pt-2 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
                <button
                  type="button"
                  disabled={pairing}
                  onClick={() => setShowPairModal(false)}
                  className="h-8 px-3 rounded-md btn-subtle cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pairing}
                  className="h-8 px-4 rounded-md btn-primary font-medium cursor-pointer disabled:opacity-50"
                >
                  {pairing ? "Pairing…" : "Pair & Share Memory"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
