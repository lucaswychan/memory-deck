import { invoke } from "@tauri-apps/api/core";
import type {
  IosApplyBundleReport,
  IosDirtyNote,
  IosSyncConfig,
  MobileBundle,
  MobileDeleteOutcome,
  MobileNotePayload,
  MobileSaveOutcome,
  MobileSaveRequest,
  MobileSearchResponse,
  MobileSnapshot,
  MobileSyncSummary,
} from "./mobileTypes";

export class MobileAuthError extends Error {
  status: number;
  retryAfterSecs?: number;
  constructor(message: string, status: number, retryAfterSecs?: number) {
    super(message);
    this.status = status;
    this.retryAfterSecs = retryAfterSecs;
  }
}

export function isNativeTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.startsWith("https://")) {
    return trimmed;
  }
  if (trimmed.startsWith("http://")) {
    try {
      const u = new URL(trimmed);
      if (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]") {
        return trimmed;
      }
    } catch {
      // fall through
    }
    throw new Error("Use https:// for remote Mac tunnels (http:// is only allowed for localhost).");
  }
  return `https://${trimmed}`;
}

async function fetchJson<T>(
  url: string,
  init?: RequestInit
): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.status === 401) {
    throw new MobileAuthError("Session locked. Enter your MemoryDeck passcode.", 401);
  }
  if (res.status === 429) {
    const obj = (data as { retry_after_secs?: number } | null) ?? {};
    const hdr = Number(res.headers.get("Retry-After") || "30");
    const retry = obj.retry_after_secs ?? (Number.isFinite(hdr) ? hdr : 30);
    throw new MobileAuthError(`Too many attempts. Try again in ${retry}s.`, 429, retry);
  }
  if (!res.ok && res.status !== 409) {
    const errMsg =
      (data as { error?: string; message?: string } | null)?.error ??
      (data as { message?: string } | null)?.message ??
      `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return { status: res.status, data: data as T };
}

export interface MobileTransport {
  readonly mode: "native_ios" | "web_remote";
  checkAuth(): Promise<{ authenticated: boolean; hostname?: string }>;
  login(passcode: string, deviceName?: string): Promise<{ hostname: string }>;
  logout(): Promise<void>;
  getSnapshot(forceRefresh?: boolean): Promise<MobileSnapshot>;
  search(query: string, limit?: number, folder?: string): Promise<MobileSearchResponse>;
  readNote(relPath: string): Promise<MobileNotePayload>;
  saveNote(req: MobileSaveRequest): Promise<MobileSaveOutcome>;
  deleteNote(relPath: string): Promise<MobileDeleteOutcome>;
  getSyncConfig(): Promise<IosSyncConfig | null>;
  linkMac(serverUrl: string, passcode: string): Promise<MobileSyncSummary>;
  unlinkMac(): Promise<void>;
  syncNow(): Promise<MobileSyncSummary>;
}

/**
 * Web Remote Transport (`/app` served directly by `memorydeck-mcp --http`).
 * Authenticates via HttpOnly SameSite=Strict Secure cookie; never stores secrets in localStorage.
 */
class WebRemoteTransport implements MobileTransport {
  readonly mode = "web_remote" as const;

  async checkAuth(): Promise<{ authenticated: boolean; hostname?: string }> {
    const res = await fetch("/api/mobile/auth", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (res.status === 401) {
      return { authenticated: false };
    }
    if (!res.ok) {
      return { authenticated: false };
    }
    const data = (await res.json()) as { authenticated?: boolean; hostname?: string };
    return { authenticated: Boolean(data.authenticated), hostname: data.hostname };
  }

  async login(passcode: string, deviceName = "iPhone Safari"): Promise<{ hostname: string }> {
    const { data } = await fetchJson<{ authenticated: boolean; hostname?: string }>(
      "/api/mobile/auth",
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode, device_name: deviceName }),
      }
    );
    if (!data.authenticated) {
      throw new MobileAuthError("Invalid passcode", 401);
    }
    return { hostname: data.hostname || "Mac" };
  }

  async logout(): Promise<void> {
    await fetch("/api/mobile/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
  }

  async getSnapshot(forceRefresh = false): Promise<MobileSnapshot> {
    const suffix = forceRefresh ? `?refresh=1&_t=${Date.now()}` : `?_t=${Date.now()}`;
    const { data } = await fetchJson<MobileSnapshot>(`/api/mobile/snapshot${suffix}`, {
      credentials: "same-origin",
    });
    return data;
  }

  async search(query: string, limit = 15, folder?: string): Promise<MobileSearchResponse> {
    const params = new URLSearchParams({ q: query, k: String(limit) });
    if (folder) params.set("folder", folder);
    const { data } = await fetchJson<MobileSearchResponse>(`/api/mobile/search?${params.toString()}`, {
      credentials: "same-origin",
    });
    return data;
  }

  async readNote(relPath: string): Promise<MobileNotePayload> {
    const params = new URLSearchParams({ path: relPath, _t: String(Date.now()) });
    const { data } = await fetchJson<MobileNotePayload>(`/api/mobile/note?${params.toString()}`, {
      credentials: "same-origin",
    });
    return data;
  }

  async saveNote(req: MobileSaveRequest): Promise<MobileSaveOutcome> {
    const { data } = await fetchJson<MobileSaveOutcome>("/api/mobile/note", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...req,
        on_conflict: req.on_conflict ?? "reject",
      }),
    });
    return data;
  }

  async deleteNote(relPath: string): Promise<MobileDeleteOutcome> {
    const { data } = await fetchJson<MobileDeleteOutcome>("/api/mobile/delete", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rel_path: relPath }),
    });
    return data;
  }

  async getSyncConfig(): Promise<IosSyncConfig | null> {
    return null;
  }

  async linkMac(): Promise<MobileSyncSummary> {
    throw new Error("Already connected live to your Mac mini.");
  }

  async unlinkMac(): Promise<void> {
    await this.logout();
  }

  async syncNow(): Promise<MobileSyncSummary> {
    const snap = await this.getSnapshot();
    return {
      pushed: 0,
      conflicts_created: 0,
      pulled: 0,
      removed: 0,
      total_indexed: snap.notes.length,
      index_ms: 0,
    };
  }
}

/**
 * Native Tauri v2 iOS Transport:
 * - Reads/searches/writes on-device offline SQLite FTS5 vault via Rust IPC (<5ms).
 * - Syncs bidirectionally with Mac mini over HTTPS using WKWebView's native Apple TLS 1.3 `fetch()`.
 */
class NativeIosTransport implements MobileTransport {
  readonly mode = "native_ios" as const;

  async checkAuth(): Promise<{ authenticated: boolean; hostname?: string }> {
    return { authenticated: true };
  }

  async login(): Promise<{ hostname: string }> {
    return { hostname: "Local iPhone Memory" };
  }

  async logout(): Promise<void> {
    // Offline vault stays accessible on-device; unlinking clears remote Bearer token
    await this.unlinkMac();
  }

  async getSnapshot(): Promise<MobileSnapshot> {
    return invoke<MobileSnapshot>("mobile_get_snapshot_cmd");
  }

  async search(query: string, limit = 15, folder?: string): Promise<MobileSearchResponse> {
    return invoke<MobileSearchResponse>("mobile_search_cmd", {
      query,
      limit,
      folder: folder ?? null,
      status: null,
    });
  }

  async readNote(relPath: string): Promise<MobileNotePayload> {
    return invoke<MobileNotePayload>("mobile_read_note_cmd", { relPath });
  }

  async saveNote(req: MobileSaveRequest): Promise<MobileSaveOutcome> {
    return invoke<MobileSaveOutcome>("mobile_save_note_cmd", { req });
  }

  async deleteNote(relPath: string): Promise<MobileDeleteOutcome> {
    const cfg = await this.getSyncConfig();
    if (cfg?.server_url && cfg.bearer_token) {
      let res: Response;
      try {
        res = await fetch(`${cfg.server_url}/api/mobile/delete`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.bearer_token}`,
          },
          body: JSON.stringify({ rel_path: relPath }),
        });
      } catch {
        throw new Error("Connect to your Mac to delete synced notes.");
      }
      if (res.status === 401) {
        throw new MobileAuthError("Mac session expired. Relink in Sync tab.", 401);
      }
      if (!res.ok && res.status !== 404) {
        let msg = `Delete failed (${res.status})`;
        try {
          const j = (await res.json()) as { error?: string };
          if (j.error) msg = j.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
    }
    return invoke<MobileDeleteOutcome>("mobile_delete_note_cmd", { relPath });
  }

  async getSyncConfig(): Promise<IosSyncConfig | null> {
    return invoke<IosSyncConfig>("mobile_get_sync_config_cmd");
  }

  async linkMac(serverUrl: string, passcode: string): Promise<MobileSyncSummary> {
    const cleanUrl = normalizeServerUrl(serverUrl);
    if (!cleanUrl) {
      throw new Error("Enter your Mac mini HTTPS tunnel URL first.");
    }
    const { data } = await fetchJson<{
      authenticated: boolean;
      token?: string;
      hostname?: string;
    }>(`${cleanUrl}/api/mobile/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: passcode.trim(), device_name: "MemoryDeck iOS" }),
    });
    if (!data.authenticated || !data.token) {
      throw new MobileAuthError("Mac rejected passcode.", 401);
    }

    const cfg: IosSyncConfig = {
      server_url: cleanUrl,
      bearer_token: data.token,
      linked_mac_name: data.hostname || "Mac",
      last_sync_server_time: 0,
      last_sync_at: "",
    };
    await invoke("mobile_save_sync_config_cmd", { config: cfg });
    return this.syncNow();
  }

  async unlinkMac(): Promise<void> {
    const existing = await this.getSyncConfig();
    if (existing?.server_url && existing.bearer_token) {
      try {
        await fetch(`${existing.server_url}/api/mobile/logout`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${existing.bearer_token}`,
          },
          body: JSON.stringify({}),
        });
      } catch {
        // Best-effort remote revoke even if offline
      }
    }
    await invoke("mobile_save_sync_config_cmd", {
      config: {
        server_url: "",
        bearer_token: "",
        linked_mac_name: "",
        last_sync_server_time: 0,
        last_sync_at: "",
      },
    });
  }

  async syncNow(): Promise<MobileSyncSummary> {
    const cfg = await this.getSyncConfig();
    if (!cfg || !cfg.server_url || !cfg.bearer_token) {
      throw new Error("Link your Mac mini first to sync.");
    }
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.bearer_token}`,
    };

    // 1. Push dirty offline mobile notes safely with preserve_both conflict protection
    const dirtyNotes = await invoke<IosDirtyNote[]>("mobile_list_dirty_notes_cmd");
    let pushed = 0;
    let conflictsCreated = 0;
    for (const note of dirtyNotes) {
      const { data: outcome } = await fetchJson<MobileSaveOutcome>(
        `${cfg.server_url}/api/mobile/note`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            mode: "put",
            rel_path: note.rel_path,
            content: note.content,
            // Send "" (never null!) for newly created offline captures so existing Mac files are never clobbered
            expected_hash: note.base_hash ?? "",
            on_conflict: "preserve_both",
          }),
        }
      );
      if (outcome.ok) {
        pushed += 1;
        if (outcome.conflict) conflictsCreated += 1;
        await invoke("mobile_mark_pushed_cmd", {
          relPath: note.rel_path,
          pushedLocalHash: note.local_hash,
          serverHash: outcome.content_hash,
        });
      }
    }

    // 2. Pull incremental Mac bundle (5s overlap prevents second-boundary misses)
    const since = cfg.last_sync_server_time > 5 ? cfg.last_sync_server_time - 5 : 0;
    const { data: bundle } = await fetchJson<MobileBundle>(
      `${cfg.server_url}/api/mobile/bundle?since=${since}`,
      {
        headers: { Authorization: `Bearer ${cfg.bearer_token}` },
      }
    );

    // 2b. Catch Syncthing peer files & conflict winners whose mtime < since_unix by checking manifest hashes
    const bundledPaths = bundle.files.map((f) => f.rel_path);
    const missingPaths = await invoke<string[]>("mobile_find_missing_manifest_paths_cmd", {
      manifest: bundle.manifest,
      bundledPaths,
    });
    for (const mp of missingPaths) {
      try {
        const { data: fetched } = await fetchJson<MobileNotePayload>(
          `${cfg.server_url}/api/mobile/note?path=${encodeURIComponent(mp)}`,
          { headers: { Authorization: `Bearer ${cfg.bearer_token}` } }
        );
        bundle.files.push({
          rel_path: fetched.rel_path,
          content: fetched.content,
          content_hash: fetched.content_hash,
          mtime_unix: fetched.mtime_unix,
        });
      } catch {
        // Skip individually unreadable files without aborting sync
      }
    }

    // 3. Apply bundle into local Documents/vault & reindex SQLite FTS5
    const rep = await invoke<IosApplyBundleReport>("mobile_apply_bundle_cmd", { bundle });
    return {
      pushed,
      conflicts_created: conflictsCreated,
      pulled: rep.files_written,
      removed: rep.files_removed,
      total_indexed: rep.total_indexed,
      index_ms: rep.index_ms,
    };
  }
}

let cachedTransport: MobileTransport | null = null;
export function getMobileTransport(): MobileTransport {
  if (!cachedTransport) {
    cachedTransport = isNativeTauriRuntime()
      ? new NativeIosTransport()
      : new WebRemoteTransport();
  }
  return cachedTransport;
}
