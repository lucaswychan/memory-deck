//! Multi-Device Registry & 1-Click Cross-Device Sync Engine
//! - Per-device presence files in `04_progress/devices/<device_id>.json` (gitignored, peer-synced via Syncthing)
//! - Live Syncthing REST peer telemetry, 1-click install/start, automatic vault folder share, pairing & unpairing
//! - Security-hardened optional Git remote pull/push sync with strict URL validation and timeouts
//! - Connected Cloud App / Remote OAuth client visibility & revocation without exposing secrets

use anyhow::{Context, Result};
use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::adapter::auto_discover_and_sync_all;
use crate::config::{expand_path, home_dir, resolve_binary_abs, save_config, state_dir, AppConfig, MachineRole};
use crate::local_http;
use crate::manifest::{load_manifest, AgentsManifest};
use crate::mcp::index_vault_hybrid_if_changed;
use crate::oauth::random_hex;
use crate::sync_git::{
    is_loopback_url, query_syncthing_status_for_vault, read_syncthing_api_key,
    read_syncthing_config_xml, run_git_commit_if_dirty, run_git_snapshot, SyncthingFolderStatus,
};
use crate::vault::{ensure_vault_ignore_rules, prepare_companion_vault_dir};
use url::Url;

const VAULT_SYNCTHING_FOLDER_ID: &str = "memorydeck-memory";
const HEARTBEAT_TTL_SECS: i64 = 600; // 10 minutes
const GIT_CMD_TIMEOUT_SECS: u64 = 30;
const HTTP_FAST_TIMEOUT: Duration = Duration::from_millis(900);
const HTTP_STD_TIMEOUT: Duration = Duration::from_secs(4);

fn trycloudflare_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"https://[a-z0-9-]+\.trycloudflare\.com").unwrap())
}

fn xml_device_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"<device\s+[^>]*id="([^"]+)""#).unwrap())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceHeartbeatFile {
    pub device_id: String,
    pub hostname: String,
    pub display_name: String,
    pub machine_role: MachineRole,
    pub os_arch: String,
    pub app_version: String,
    pub syncthing_device_id: Option<String>,
    pub connected_agents: Vec<String>,
    pub vault_note_count: usize,
    pub last_seen_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkedDevice {
    pub device_id: String,
    pub hostname: String,
    pub display_name: String,
    pub machine_role: MachineRole,
    pub os_arch: String,
    pub app_version: String,
    pub is_this_device: bool,
    pub status: String, // "online" | "syncing" | "idle" | "offline"
    pub syncthing_device_id: Option<String>,
    pub syncthing_connected: bool,
    pub sync_completion_pct: Option<u8>,
    pub connected_agents: Vec<String>,
    pub vault_note_count: usize,
    pub last_seen_at: String,
    pub transport: String, // "syncthing" | "git" | "local"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudClientConnection {
    pub client_name: String,
    pub status: String, // "connected" | "registered"
    pub active_tokens: usize,
    pub scope: String,
    pub expires_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteTunnelInfo {
    pub http_mcp_running: bool,
    pub port: u16,
    pub tunnel_running: bool,
    pub public_url: Option<String>,
    pub oauth_enabled: bool,
    #[serde(default)]
    pub cloud_mcp_active: bool,
    #[serde(default)]
    pub cloud_mcp_url: Option<String>,
    #[serde(default)]
    pub mobile_app_url: Option<String>,
    #[serde(default)]
    pub tunnel_kind: String,
    #[serde(default)]
    pub allowed_host: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DevicesOverview {
    pub this_device_id: String,
    pub this_syncthing_id: Option<String>,
    pub syncthing_installed: bool,
    pub syncthing_running: bool,
    pub syncthing_version: Option<String>,
    pub vault_folder_shared: bool,
    pub git_remote_url: Option<String>,
    pub devices: Vec<LinkedDevice>,
    pub cloud_clients: Vec<CloudClientConnection>,
    pub remote_tunnel: RemoteTunnelInfo,
    #[serde(default)]
    pub direct_tunnel: Option<crate::tunnel::DirectTunnelStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncAllDevicesReport {
    pub synced_local_agents: usize,
    pub indexed_notes: usize,
    pub syncthing_triggered: bool,
    pub syncthing_peers_online: usize,
    pub git_result: String,
    pub timestamp: String,
    pub summary: String,
    pub has_errors: bool,
    pub errors: Vec<String>,
}

fn sanitize_device_id(hostname: &str) -> String {
    let base = hostname.trim().trim_end_matches(".local");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "mac-local".to_string()
    } else {
        cleaned
    }
}

fn persistent_machine_suffix() -> String {
    let path = state_dir().join("machine_id");
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 4 && trimmed.chars().all(|c| c.is_ascii_alphanumeric()) {
            return trimmed[..6.min(trimmed.len())].to_lowercase();
        }
    }
    let id = random_hex(3);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&path, format!("{id}\n"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    id
}

fn local_device_id(hostname: &str) -> String {
    let base = sanitize_device_id(hostname);
    let suffix = persistent_machine_suffix();
    format!("{base}-{suffix}")
}

fn friendly_mac_name(hostname: &str) -> String {
    hostname
        .trim_end_matches(".local")
        .replace('-', " ")
        .trim()
        .to_string()
}

fn devices_dir(vault_path: &Path) -> PathBuf {
    vault_path.join("04_progress").join("devices")
}

fn find_vault_syncthing_folder<'a>(
    folders: &'a [SyncthingFolderStatus],
    vault_path: &Path,
) -> Option<&'a SyncthingFolderStatus> {
    if let Some(f) = folders.iter().find(|f| f.id == VAULT_SYNCTHING_FOLDER_ID) {
        return Some(f);
    }
    let vault_canon = fs::canonicalize(vault_path).unwrap_or_else(|_| vault_path.to_path_buf());
    folders.iter().find(|f| {
        if f.path.trim().is_empty() {
            return false;
        }
        let expanded = expand_path(&f.path, None);
        let f_canon = fs::canonicalize(&expanded).unwrap_or(expanded);
        f_canon == vault_canon
    })
}

/// Normalize & strictly validate a Syncthing Device ID (56 Base32 chars formatted as 8x7 groups).
pub fn normalize_syncthing_device_id(raw: &str) -> Result<String> {
    let compact: String = raw
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| *c != '-' && !c.is_whitespace())
        .collect();
    if compact.len() != 56 {
        anyhow::bail!(
            "Invalid Syncthing Pairing ID length ({} chars; expected 56 Base32 characters like XXXXXXX-XXXXXXX-...).",
            compact.len()
        );
    }
    if !compact
        .chars()
        .all(|c| matches!(c, 'A'..='Z' | '2'..='7'))
    {
        anyhow::bail!("Invalid Syncthing Pairing ID characters (must be A-Z and 2-7).");
    }
    let groups: Vec<&str> = (0..8).map(|i| &compact[i * 7..(i + 1) * 7]).collect();
    Ok(groups.join("-"))
}

/// Validate a Git remote URL strictly to prevent `ext::` RCE, `file://` exfiltration, and CLI flag injection.
pub fn validate_git_remote_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.starts_with('-') {
        anyhow::bail!("Invalid Git remote URL: cannot start with '-'.");
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control())
    {
        anyhow::bail!("Invalid Git remote URL: cannot contain spaces or control characters.");
    }
    let lower = trimmed.to_lowercase();
    if lower.starts_with("ext::") || lower.starts_with("file:") || lower.starts_with("fd::") {
        anyhow::bail!("Unsafe Git protocol rejected. Use https://, ssh://, or git@host:path.");
    }

    if lower.starts_with("https://") || lower.starts_with("ssh://") {
        let parsed = Url::parse(trimmed)
            .map_err(|_| anyhow::anyhow!("Invalid Git remote URL syntax."))?;
        if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
            anyhow::bail!("Git remote URL must include a valid host.");
        }
        if parsed.path().len() <= 1 {
            anyhow::bail!("Git remote URL must include a repository path.");
        }
        return Ok(trimmed.to_string());
    }

    // SCP-like SSH syntax: git@github.com:org/repo.git
    static SCP_RE: OnceLock<Regex> = OnceLock::new();
    let scp_re = SCP_RE.get_or_init(|| {
        Regex::new(r"^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$").unwrap()
    });
    if scp_re.is_match(trimmed) && !trimmed.contains("..") {
        return Ok(trimmed.to_string());
    }

    anyhow::bail!(
        "Unsupported Git remote URL. Use https://github.com/user/repo.git, ssh://..., or git@github.com:user/repo.git."
    )
}

/// Redact embedded credentials (`https://user:token@host/repo`) before surfacing a Git remote to the UI.
pub fn redact_git_remote_url(url: &str) -> String {
    if let Ok(mut parsed) = Url::parse(url) {
        if !parsed.username().is_empty() || parsed.password().is_some() {
            let _ = parsed.set_username("***");
            let _ = parsed.set_password(None);
            return parsed.to_string();
        }
    }
    url.to_string()
}

/// Run a child command with a hard wall-clock timeout so stuck SSH/network calls never hang a worker thread.
fn run_command_with_timeout(mut cmd: Command, timeout: Duration) -> Result<std::process::Output> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().context("Failed to spawn command")?;
    let start = Instant::now();
    loop {
        if let Some(_status) = child.try_wait()? {
            return child.wait_with_output().map_err(Into::into);
        }
        if start.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("Command timed out after {}s", timeout.as_secs());
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

/// Write this Mac's per-device presence manifest cleanly inside `04_progress/devices/<device_id>.json`.
/// When `force == false`, skips disk mutation if structural fields are unchanged and timestamp is < 10m old
/// to eliminate filesystem watcher churn and unnecessary disk writes.
pub fn write_this_device_heartbeat_if_needed(
    cfg: &AppConfig,
    manifest: &AgentsManifest,
    vault_note_count: usize,
    syncthing_device_id: Option<String>,
    force: bool,
) -> Result<DeviceHeartbeatFile> {
    let vault = PathBuf::from(&cfg.vault_path);
    ensure_vault_ignore_rules(&vault);
    let dir = devices_dir(&vault);
    fs::create_dir_all(&dir)?;

    let device_id = local_device_id(&cfg.hostname);
    let target = dir.join(format!("{device_id}.json"));
    let connected_agents: Vec<String> = manifest
        .agents
        .iter()
        .filter(|a| a.enabled)
        .map(|a| a.display_name.clone())
        .collect();
    let display_name = friendly_mac_name(&cfg.hostname);
    let os_arch = format!("{} {}", std::env::consts::OS, std::env::consts::ARCH);
    let app_version = env!("CARGO_PKG_VERSION").to_string();

    if !force {
        if let Ok(raw) = fs::read_to_string(&target) {
            if let Ok(existing) = serde_json::from_str::<DeviceHeartbeatFile>(&raw) {
                let fresh = chrono::DateTime::parse_from_rfc3339(&existing.last_seen_at)
                    .map(|dt| (Local::now().timestamp() - dt.timestamp()).abs() < HEARTBEAT_TTL_SECS)
                    .unwrap_or(false);
                if fresh
                    && existing.hostname == cfg.hostname
                    && existing.display_name == display_name
                    && existing.machine_role == cfg.machine_role
                    && existing.syncthing_device_id == syncthing_device_id
                    && existing.connected_agents == connected_agents
                    && existing.app_version == app_version
                {
                    return Ok(existing);
                }
            }
        }
    }

    // Remove legacy unsuffixed heartbeat file for this exact Mac if it exists from an older build
    let legacy_id = sanitize_device_id(&cfg.hostname);
    if legacy_id != device_id {
        let legacy_path = dir.join(format!("{legacy_id}.json"));
        if let Ok(raw) = fs::read_to_string(&legacy_path) {
            if let Ok(old_hb) = serde_json::from_str::<DeviceHeartbeatFile>(&raw) {
                if old_hb.hostname == cfg.hostname {
                    let _ = fs::remove_file(&legacy_path);
                }
            }
        }
    }

    let hb = DeviceHeartbeatFile {
        device_id: device_id.clone(),
        hostname: cfg.hostname.clone(),
        display_name,
        machine_role: cfg.machine_role.clone(),
        os_arch,
        app_version,
        syncthing_device_id,
        connected_agents,
        vault_note_count,
        last_seen_at: Local::now().to_rfc3339(),
    };

    let tmp = dir.join(format!(".{device_id}.json.tmp"));
    fs::write(&tmp, serde_json::to_string_pretty(&hb)?)?;
    fs::rename(&tmp, &target)?;
    Ok(hb)
}

pub fn read_vault_git_remote(vault_path: &Path) -> Option<String> {
    if !vault_path.join(".git").exists() {
        return None;
    }
    let git = resolve_binary_abs("git")
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/usr/bin/git".to_string());
    let out = Command::new(&git)
        .current_dir(vault_path)
        .args(["remote", "get-url", "origin"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let url = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if url.is_empty() {
        None
    } else {
        Some(url)
    }
}

/// Fast local count for the Sidebar Devices badge (zero network calls; merges heartbeats, Syncthing config.xml peers, and connected cloud apps).
pub fn count_linked_devices_fast(vault_path: &Path) -> usize {
    let dir = devices_dir(vault_path);
    let mut mac_count = 0usize;
    let mut seen_st_ids: HashSet<String> = HashSet::new();

    if let Ok(rd) = fs::read_dir(&dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&p) {
                if let Ok(hb) = serde_json::from_str::<DeviceHeartbeatFile>(&raw) {
                    mac_count += 1;
                    if let Some(sid) = hb.syncthing_device_id {
                        seen_st_ids.insert(sid);
                    }
                }
            }
        }
    }

    // Count paired Syncthing peers from local config.xml even before their first heartbeat arrives
    if let Some(xml) = read_syncthing_config_xml() {
        let ids: Vec<String> = xml_device_id_re()
            .captures_iter(&xml)
            .map(|c| c[1].trim().to_string())
            .filter(|id| !id.is_empty())
            .collect();
        // config.xml always lists this Mac's own device entry too; if > 1 unique ID exists, extra ones are peers
        let unique_xml_ids: HashSet<String> = ids.into_iter().collect();
        let extra_peers = unique_xml_ids
            .iter()
            .filter(|id| !seen_st_ids.contains(*id))
            .count();
        // If our own Syncthing ID wasn't in heartbeats yet, subtract 1 for self
        let self_unseen = if mac_count > 0 && seen_st_ids.is_empty() && !unique_xml_ids.is_empty() {
            1
        } else {
            0
        };
        mac_count = mac_count.max(1) + extra_peers.saturating_sub(self_unseen);
    } else {
        mac_count = mac_count.max(1);
    }

    let cloud_count = read_cloud_clients_from_path(&home_dir().join(".memorydeck/oauth_tokens.json"))
        .into_iter()
        .filter(|c| c.status == "connected")
        .count();
    mac_count + cloud_count
}

#[derive(Debug, Default)]
struct SyncthingPeerLive {
    name: String,
    connected: bool,
    completion_pct: Option<u8>,
}

fn query_syncthing_peers(
    api_url: &str,
    my_id: Option<&str>,
    vault_folder_id: Option<&str>,
) -> HashMap<String, SyncthingPeerLive> {
    let mut map = HashMap::new();
    if !is_loopback_url(api_url) {
        return map;
    }
    let Some(api_key) = read_syncthing_api_key() else {
        return map;
    };
    let headers = [("X-API-Key", api_key.as_str())];
    let base = api_url.trim_end_matches('/');

    // 1. Configured peer devices
    if let Ok(resp) = local_http::get_json(
        &format!("{base}/rest/config/devices"),
        &headers,
        HTTP_FAST_TIMEOUT,
        true,
    ) {
        if let Ok(arr) = resp.json::<Vec<Value>>() {
            for dev in arr {
                let id = dev
                    .get("deviceID")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if id.is_empty() || my_id.map(|m| m == id).unwrap_or(false) {
                    continue;
                }
                let name = dev
                    .get("name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Paired Mac")
                    .to_string();
                map.insert(
                    id,
                    SyncthingPeerLive {
                        name,
                        connected: false,
                        completion_pct: None,
                    },
                );
            }
        }
    }

    if map.is_empty() {
        return map;
    }

    // 2. Live connection states
    if let Ok(resp) = local_http::get_json(
        &format!("{base}/rest/system/connections"),
        &headers,
        HTTP_FAST_TIMEOUT,
        true,
    ) {
        if let Ok(val) = resp.json::<Value>() {
            if let Some(conns) = val.get("connections").and_then(|c| c.as_object()) {
                for (id, info) in conns {
                    if let Some(peer) = map.get_mut(id) {
                        peer.connected = info
                            .get("connected")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                    }
                }
            }
        }
    }

    // 3. Per-peer vault completion % ONLY for connected peers (skip offline peers to stay fast)
    if let Some(fid) = vault_folder_id {
        for (id, peer) in map.iter_mut() {
            if !peer.connected {
                continue;
            }
            if let Ok(resp) = local_http::get_json(
                &format!(
                    "{base}/rest/db/completion?folder={}&device={}",
                    urlencoding::encode(fid),
                    urlencoding::encode(id)
                ),
                &headers,
                HTTP_FAST_TIMEOUT,
                true,
            ) {
                if let Ok(v) = resp.json::<Value>() {
                    if let Some(pct) = v.get("completion").and_then(|n| n.as_f64()) {
                        peer.completion_pct = Some(pct.clamp(0.0, 100.0).round() as u8);
                    }
                }
            }
        }
    }

    map
}

fn friendly_oauth_client_name(raw_name: &str) -> String {
    if raw_name.eq_ignore_ascii_case("google") {
        "Google Gemini".to_string()
    } else if raw_name.trim().is_empty() {
        "Remote MCP Client".to_string()
    } else {
        raw_name.trim().to_string()
    }
}

pub fn read_cloud_clients_from_path(oauth_path: &Path) -> Vec<CloudClientConnection> {
    let Ok(raw) = fs::read_to_string(oauth_path) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let clients_obj = val.get("clients").and_then(|v| v.as_object());
    let tokens_obj = val.get("tokens").and_then(|v| v.as_object());

    let mut name_by_cid: HashMap<String, String> = HashMap::new();
    let mut grouped: BTreeMap<String, CloudClientConnection> = BTreeMap::new();

    if let Some(clients) = clients_obj {
        for (cid, info) in clients {
            let raw_name = info
                .get("client_name")
                .and_then(|v| v.as_str())
                .unwrap_or("Remote MCP Client");
            let friendly = friendly_oauth_client_name(raw_name);
            name_by_cid.insert(cid.clone(), friendly.clone());
            grouped.entry(friendly.clone()).or_insert(CloudClientConnection {
                client_name: friendly,
                status: "registered".to_string(),
                active_tokens: 0,
                scope: String::new(),
                expires_at: None,
            });
        }
    }

    if let Some(tokens) = tokens_obj {
        for (_tok_key, tinfo) in tokens {
            let exp = tinfo.get("expires_at").and_then(|v| v.as_u64()).unwrap_or(0);
            if exp <= now {
                continue;
            }
            let cid = tinfo
                .get("client_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let provider = name_by_cid
                .get(cid)
                .cloned()
                .unwrap_or_else(|| "Remote OAuth App".to_string());
            let scope = tinfo
                .get("scope")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            let entry = grouped.entry(provider.clone()).or_insert(CloudClientConnection {
                client_name: provider,
                status: "connected".to_string(),
                active_tokens: 0,
                scope: scope.clone(),
                expires_at: None,
            });
            entry.status = "connected".to_string();
            entry.active_tokens += 1;
            if !scope.is_empty() {
                entry.scope = scope;
            }
            entry.expires_at = Some(entry.expires_at.map(|e| e.max(exp)).unwrap_or(exp));
        }
    }

    let mut out: Vec<CloudClientConnection> = grouped.into_values().collect();
    out.sort_by(|a, b| {
        b.active_tokens
            .cmp(&a.active_tokens)
            .then_with(|| a.client_name.cmp(&b.client_name))
    });
    out
}

/// Read only the trailing `max_bytes` of a file to keep memory usage O(1) on long-running tunnel logs.
fn read_tail_string(path: &Path, max_bytes: u64) -> Option<String> {
    let mut f = fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let start = len.saturating_sub(max_bytes);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::with_capacity((len - start) as usize);
    f.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).to_string())
}

pub fn probe_remote_tunnel_with_direct() -> (RemoteTunnelInfo, crate::tunnel::DirectTunnelStatus) {
    let mut http_mcp_running = false;
    let mut oauth_enabled = false;
    if let Ok(resp) = local_http::get_json(
        "http://127.0.0.1:7842/health",
        &[],
        Duration::from_millis(350),
        true,
    ) {
        if resp.is_success() {
            http_mcp_running = true;
            if let Ok(v) = resp.json::<Value>() {
                oauth_enabled = v.get("oauth").and_then(|b| b.as_bool()).unwrap_or(false);
            }
        }
    }

    // 1. Prefer configured permanent Direct Mac Tunnel (Cloudflare Named Tunnel or Tailscale Funnel)
    let direct = crate::tunnel::probe_direct_tunnel_status();
    if direct.provider != "none" && direct.hostname.is_some() {
        let info = RemoteTunnelInfo {
            http_mcp_running,
            port: 7842,
            tunnel_running: direct.running,
            public_url: direct.mcp_url.clone(),
            oauth_enabled,
            cloud_mcp_active: false,
            cloud_mcp_url: None,
            mobile_app_url: direct.mobile_app_url.clone(),
            tunnel_kind: direct.provider.clone(),
            allowed_host: if direct.host_locked {
                direct.hostname.clone()
            } else {
                None
            },
        };
        return (info, direct);
    }

    // 2. Fallback: Match ONLY a cloudflared quick tunnel targeting MemoryDeck's 7842 HTTP MCP server
    let tunnel_running = Command::new("/usr/bin/pgrep")
        .args(["-f", "cloudflared.*7842"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);

    let tunnel_base = if tunnel_running {
        let log_path = home_dir().join(".memorydeck/logs/cloudflared.err.log");
        read_tail_string(&log_path, 16_384).and_then(|txt| {
            trycloudflare_re()
                .find_iter(&txt)
                .last()
                .map(|m| m.as_str().to_string())
        })
    } else {
        None
    };
    let public_url = tunnel_base.as_ref().map(|b| format!("{b}/mcp"));
    let mobile_app_url = tunnel_base.as_ref().map(|b| format!("{b}/app"));

    let info = RemoteTunnelInfo {
        http_mcp_running,
        port: 7842,
        tunnel_running,
        public_url,
        oauth_enabled,
        cloud_mcp_active: false,
        cloud_mcp_url: None,
        mobile_app_url,
        tunnel_kind: if tunnel_running {
            "cloudflare_quick".to_string()
        } else {
            "none".to_string()
        },
        allowed_host: None,
    };
    (info, direct)
}

pub fn probe_remote_tunnel() -> RemoteTunnelInfo {
    probe_remote_tunnel_with_direct().0
}

/// Overlay active Cloud Run MCP URL from manifest / local credentials onto `RemoteTunnelInfo`
/// so the Devices tab always displays the active Cloud MCP endpoint instead of legacy tunnel `/mcp`.
fn apply_active_cloud_mcp_to_tunnel(
    mut info: RemoteTunnelInfo,
    manifest: &AgentsManifest,
) -> RemoteTunnelInfo {
    if manifest.mcp_server.engine == "remote-http" {
        let raw_cloud = manifest
            .mcp_server
            .remote_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                let c = crate::cloud_sync::load_cloud_credentials();
                let u = c.url.trim().to_string();
                if u.is_empty() { None } else { Some(u) }
            });
        if let Some(raw) = raw_cloud {
            let norm = crate::cloud_sync::normalize_cloud_mcp_url(&raw).unwrap_or(raw);
            info.cloud_mcp_active = true;
            info.cloud_mcp_url = Some(norm.clone());
            info.public_url = Some(norm);
            info.oauth_enabled = true;
        }
    }
    info
}

/// Build the unified Devices overview (this Mac + synced peer Macs + connected cloud apps).
/// Probes Syncthing, Git remote, Remote HTTP tunnel, and OAuth state in parallel.
pub fn get_devices_overview(
    cfg: &AppConfig,
    manifest: &AgentsManifest,
    vault_note_count: usize,
) -> DevicesOverview {
    let vault = PathBuf::from(&cfg.vault_path);
    let syncthing_url = cfg.syncthing_url.clone();
    let oauth_path = home_dir().join(".memorydeck/oauth_tokens.json");

    let (st, raw_git_remote, (remote_tunnel, direct_tunnel), cloud_clients) = std::thread::scope(|s| {
        let h_st = s.spawn(|| query_syncthing_status_for_vault(&syncthing_url, Some(&vault)));
        let h_git = s.spawn(|| read_vault_git_remote(&vault));
        let h_tun = s.spawn(probe_remote_tunnel_with_direct);
        let h_oauth = s.spawn(|| read_cloud_clients_from_path(&oauth_path));
        (
            h_st.join().unwrap_or_else(|_| query_syncthing_status_for_vault(&syncthing_url, Some(&vault))),
            h_git.join().unwrap_or(None),
            h_tun.join().unwrap_or_else(|_| {
                (
                    RemoteTunnelInfo {
                        http_mcp_running: false,
                        port: 7842,
                        tunnel_running: false,
                        public_url: None,
                        oauth_enabled: false,
                        cloud_mcp_active: false,
                        cloud_mcp_url: None,
                        mobile_app_url: None,
                        tunnel_kind: "none".to_string(),
                        allowed_host: None,
                    },
                    crate::tunnel::probe_direct_tunnel_status(),
                )
            }),
            h_oauth.join().unwrap_or_default(),
        )
    });
    let remote_tunnel = apply_active_cloud_mcp_to_tunnel(remote_tunnel, manifest);

    let git_remote_url = raw_git_remote.map(|u| redact_git_remote_url(&u));
    let vault_folder = find_vault_syncthing_folder(&st.folders, &vault);
    let vault_folder_shared = vault_folder.is_some();

    let this_device_id = local_device_id(&cfg.hostname);
    // Pure read-only unless missing / structural change / stale > 10 min
    if vault.join("registry/agents.manifest.yaml").is_file() {
        let _ = write_this_device_heartbeat_if_needed(
            cfg,
            manifest,
            vault_note_count,
            st.device_id.clone(),
            false,
        );
    }

    let live_peers = if st.running {
        query_syncthing_peers(
            &cfg.syncthing_url,
            st.device_id.as_deref(),
            vault_folder.map(|f| f.id.as_str()),
        )
    } else {
        HashMap::new()
    };

    let has_paired_peers = !live_peers.is_empty();
    let mut devices: Vec<LinkedDevice> = Vec::new();
    let mut seen_st_ids: HashSet<String> = HashSet::new();
    let mut seen_names_lower: HashSet<String> = HashSet::new();
    if let Some(ref my_st) = st.device_id {
        seen_st_ids.insert(my_st.clone());
    }

    // 1. Read every Mac presence file from `04_progress/devices/*.json`
    let dir = devices_dir(&vault);
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&p) else {
                continue;
            };
            let Ok(hb) = serde_json::from_str::<DeviceHeartbeatFile>(&raw) else {
                continue;
            };
            let is_this = hb.device_id == this_device_id;
            seen_names_lower.insert(hb.display_name.to_lowercase());
            seen_names_lower.insert(hb.hostname.trim_end_matches(".local").to_lowercase());

            // Match live Syncthing peer by ID first, or fallback by name when heartbeat lacks Syncthing ID
            let matched_peer: Option<(&String, &SyncthingPeerLive)> = if let Some(ref sid) = hb.syncthing_device_id {
                seen_st_ids.insert(sid.clone());
                live_peers.get_key_value(sid)
            } else if !is_this {
                let d_low = hb.display_name.to_lowercase();
                let h_low = hb.hostname.trim_end_matches(".local").to_lowercase();
                live_peers.iter().find(|(_, p)| {
                    let pn = p.name.to_lowercase();
                    pn == d_low || pn == h_low
                })
            } else {
                None
            };
            if let Some((sid, _)) = matched_peer {
                seen_st_ids.insert(sid.clone());
            }

            let resolved_st_id = hb
                .syncthing_device_id
                .clone()
                .or_else(|| matched_peer.map(|(sid, _)| sid.clone()));
            let syncthing_connected = if is_this {
                st.running
            } else {
                matched_peer.map(|(_, p)| p.connected).unwrap_or(false)
            };

            let completion = if is_this {
                if has_paired_peers {
                    vault_folder.map(|f| {
                        if f.need_bytes == 0 {
                            100
                        } else if f.global_bytes > 0 {
                            let done = f.global_bytes.saturating_sub(f.need_bytes);
                            ((done.saturating_mul(100)) / f.global_bytes).min(99) as u8
                        } else {
                            0
                        }
                    })
                } else {
                    None
                }
            } else {
                matched_peer.and_then(|(_, p)| p.completion_pct)
            };

            let transport = if resolved_st_id.is_some() && (st.running || matched_peer.is_some()) {
                "syncthing"
            } else if git_remote_url.is_some() {
                "git"
            } else {
                "local"
            };

            let recently_seen_24h = chrono::DateTime::parse_from_rfc3339(&hb.last_seen_at)
                .map(|dt| (Local::now().timestamp() - dt.timestamp()).abs() < 86_400)
                .unwrap_or(false);

            let status = if is_this {
                if vault_folder.map(|f| f.state == "syncing").unwrap_or(false) {
                    "syncing"
                } else {
                    "online"
                }
            } else if syncthing_connected {
                if completion.map(|c| c < 100).unwrap_or(false) {
                    "syncing"
                } else {
                    "online"
                }
            } else if transport == "git" && recently_seen_24h {
                "idle"
            } else {
                "offline"
            };

            devices.push(LinkedDevice {
                device_id: hb.device_id,
                hostname: hb.hostname,
                display_name: hb.display_name,
                machine_role: hb.machine_role,
                os_arch: hb.os_arch,
                app_version: hb.app_version,
                is_this_device: is_this,
                status: status.to_string(),
                syncthing_device_id: resolved_st_id,
                syncthing_connected,
                sync_completion_pct: completion,
                connected_agents: hb.connected_agents,
                vault_note_count: hb.vault_note_count,
                last_seen_at: hb.last_seen_at,
                transport: transport.to_string(),
            });
        }
    }

    // 2. Include paired Syncthing peers that haven't written a MemoryDeck heartbeat file yet
    for (st_id, peer) in &live_peers {
        if seen_st_ids.contains(st_id) {
            continue;
        }
        devices.push(LinkedDevice {
            device_id: st_id.clone(),
            hostname: peer.name.clone(),
            display_name: peer.name.clone(),
            machine_role: MachineRole::SecondaryNode,
            os_arch: "Syncthing peer".to_string(),
            app_version: String::new(),
            is_this_device: false,
            status: if peer.connected {
                if peer.completion_pct.map(|c| c < 100).unwrap_or(false) {
                    "syncing".to_string()
                } else {
                    "online".to_string()
                }
            } else {
                "offline".to_string()
            },
            syncthing_device_id: Some(st_id.clone()),
            syncthing_connected: peer.connected,
            sync_completion_pct: peer.completion_pct,
            connected_agents: vec![],
            vault_note_count: 0,
            last_seen_at: String::new(),
            transport: "syncthing".to_string(),
        });
    }

    // Sort: this Mac first, then online/syncing peers, then idle, then offline alphabetically
    let rank = |st: &str| match st {
        "online" | "syncing" => 0,
        "idle" => 1,
        _ => 2,
    };
    devices.sort_by(|a, b| {
        b.is_this_device
            .cmp(&a.is_this_device)
            .then_with(|| rank(&a.status).cmp(&rank(&b.status)))
            .then_with(|| a.display_name.cmp(&b.display_name))
    });

    DevicesOverview {
        this_device_id,
        this_syncthing_id: st.device_id,
        syncthing_installed: st.installed,
        syncthing_running: st.running,
        syncthing_version: st.version,
        vault_folder_shared,
        git_remote_url,
        devices,
        cloud_clients,
        remote_tunnel,
        direct_tunnel: Some(direct_tunnel),
    }
}

/// 1-Click "Sync all devices": auto-discovers & heals local agents, refreshes index,
/// stamps heartbeat, triggers Syncthing scan across paired Macs, and snapshots/pushes Git if configured.
pub fn sync_all_devices(cfg: &AppConfig, manifest: &AgentsManifest) -> Result<SyncAllDevicesReport> {
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);
    ensure_vault_ignore_rules(&vault);

    let mut errors: Vec<String> = Vec::new();

    // 1. Auto-discover any newly installed agents & heal/sync all local agents on this Mac
    let local_report = auto_discover_and_sync_all(&vault, Some(&repo))?;
    if local_report.errors > 0 {
        for log in local_report.logs.iter().filter(|l| l.status == "error") {
            errors.push(format!("{}: {}", log.agent_id, log.message));
        }
    }
    let active_manifest = load_manifest(&vault).unwrap_or_else(|_| manifest.clone());

    // 2. Keep local FTS5 + Ollama vector index up to date
    let index_dir = expand_path(&active_manifest.mcp_server.index_dir, Some(&vault));
    let idx_stats = index_vault_hybrid_if_changed(
        &vault,
        &index_dir,
        Some(&active_manifest.mcp_server.ollama_url),
        Some(&active_manifest.mcp_server.embedding_model),
    )
    .ok();
    let indexed_notes = idx_stats.map(|s| s.total_notes).unwrap_or(0);

    // 3. Query Syncthing and stamp fresh heartbeat (gitignored, peer-synced via Syncthing)
    let st = query_syncthing_status_for_vault(&cfg.syncthing_url, Some(&vault));
    let _ = write_this_device_heartbeat_if_needed(
        cfg,
        &active_manifest,
        indexed_notes,
        st.device_id.clone(),
        true,
    );

    let mut syncthing_triggered = false;
    let mut syncthing_peers_online = 0usize;

    if st.running && is_loopback_url(&cfg.syncthing_url) {
        if let Some(api_key) = read_syncthing_api_key() {
            let headers = [("X-API-Key", api_key.as_str())];
            let base = cfg.syncthing_url.trim_end_matches('/');
            let existing_fid = find_vault_syncthing_folder(&st.folders, &vault).map(|f| f.id.clone());

            let active_fid = if let Some(fid) = existing_fid {
                Some(fid)
            } else {
                match ensure_syncthing_vault_folder(base, &api_key, &vault, st.device_id.as_deref()) {
                    Ok(()) => Some(VAULT_SYNCTHING_FOLDER_ID.to_string()),
                    Err(e) => {
                        errors.push(format!("Syncthing folder setup failed: {e}"));
                        None
                    }
                }
            };

            if let Some(fid) = active_fid {
                match local_http::post_json(
                    &format!("{base}/rest/db/scan?folder={}", urlencoding::encode(&fid)),
                    &headers,
                    None,
                    HTTP_STD_TIMEOUT,
                    true,
                ) {
                    Ok(resp) if resp.is_success() => {
                        syncthing_triggered = true;
                    }
                    Ok(resp) => {
                        errors.push(format!("Syncthing scan returned HTTP {}", resp.status));
                    }
                    Err(e) => {
                        errors.push(format!("Syncthing scan failed: {e}"));
                    }
                }
                let peers = query_syncthing_peers(base, st.device_id.as_deref(), Some(&fid));
                syncthing_peers_online = peers.values().filter(|p| p.connected).count();
            }
        }
    }

    // 3b. Two-way Cloud MCP <-> Local Markdown sync if Cloud MCP is configured
    let mut cloud_sync_summary: Option<String> = None;
    if crate::cloud_sync::is_cloud_configured() {
        match crate::cloud_sync::sync_cloud_bidirectional(
            &vault,
            &index_dir,
            Some(&active_manifest.mcp_server.ollama_url),
            Some(&active_manifest.mcp_server.embedding_model),
        ) {
            Ok(rep) => {
                if !rep.errors.is_empty() {
                    for err in &rep.errors {
                        errors.push(format!("Cloud sync: {err}"));
                    }
                }
                cloud_sync_summary = Some(rep.summary);
            }
            Err(e) => {
                errors.push(format!("Cloud MCP sync failed: {e}"));
            }
        }
    }

    // 4. Git snapshot + optional remote pull/push
    let git_remote = read_vault_git_remote(&vault);
    let mut git_remote_ok = false;
    let git_result = if cfg.machine_role == MachineRole::PrimaryHistorian {
        let snap = match run_git_snapshot(cfg, "memorydeck", Some("multi-device sync")) {
            Ok(msg) => msg,
            Err(e) => {
                errors.push(format!("Git snapshot failed: {e}"));
                format!("snapshot failed: {e}")
            }
        };
        if git_remote.is_some() {
            match sync_vault_git_remote(&vault) {
                Ok(msg) => {
                    git_remote_ok = true;
                    format!("{snap}; {msg}")
                }
                Err(e) => {
                    errors.push(format!("Git remote sync failed: {e}"));
                    format!("{snap}; remote sync failed: {e}")
                }
            }
        } else {
            snap
        }
    } else if git_remote.is_some() {
        // Companion Mac using Git remote without Syncthing: commit local changes first so nothing is lost
        let prefix = if !st.running {
            match run_git_commit_if_dirty(&vault, "memorydeck", Some("companion device sync")) {
                Ok(msg) => format!("{msg}; "),
                Err(e) => {
                    errors.push(format!("Companion Git commit failed: {e}"));
                    String::new()
                }
            }
        } else {
            String::new()
        };
        match sync_vault_git_remote(&vault) {
            Ok(msg) => {
                git_remote_ok = true;
                format!("{prefix}{msg}")
            }
            Err(e) => {
                errors.push(format!("Git remote sync failed: {e}"));
                format!("{prefix}remote sync failed: {e}")
            }
        }
    } else {
        "Companion Mac (Markdown synced via Syncthing)".to_string()
    };

    let mut parts = vec![format!("Synced {} local agent(s)", local_report.synced_agents)];
    if local_report.errors > 0 {
        parts.push(format!("{} agent error(s)", local_report.errors));
    }
    if syncthing_triggered {
        parts.push(format!(
            "triggered Syncthing ({} peer(s) online)",
            syncthing_peers_online
        ));
    }
    if let Some(cs) = cloud_sync_summary {
        parts.push(format!("Cloud MCP ({cs})"));
    }
    if git_remote.is_some() {
        if git_remote_ok {
            parts.push("synced Git remote".to_string());
        } else {
            parts.push("Git remote sync failed".to_string());
        }
    } else if !syncthing_triggered && errors.is_empty() {
        parts.push("enable Peer Sync or Git remote to sync other Macs".to_string());
    }

    let has_errors = !errors.is_empty();
    Ok(SyncAllDevicesReport {
        synced_local_agents: local_report.synced_agents,
        indexed_notes,
        syncthing_triggered,
        syncthing_peers_online,
        git_result,
        timestamp: Local::now().to_rfc3339(),
        summary: parts.join(", "),
        has_errors,
        errors,
    })
}

fn sync_vault_git_remote(vault: &Path) -> Result<String> {
    let git = resolve_binary_abs("git")
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/usr/bin/git".to_string());

    let branch_out = Command::new(&git)
        .current_dir(vault)
        .args(["branch", "--show-current"])
        .output()?;
    let branch = String::from_utf8_lossy(&branch_out.stdout)
        .trim()
        .to_string();
    if branch.is_empty() {
        anyhow::bail!("Memory folder is in a detached HEAD state or has no commits yet. Commit on a named branch first.");
    }

    let make_git_cmd = |args: &[&str]| {
        let mut c = Command::new(&git);
        c.current_dir(vault)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ASKPASS", "/usr/bin/true")
            .env(
                "GIT_SSH_COMMAND",
                "ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new",
            )
            .args([
                "-c",
                "protocol.allow=never",
                "-c",
                "protocol.https.allow=always",
                "-c",
                "protocol.ssh.allow=always",
            ])
            .args(args);
        c
    };

    let pull = run_command_with_timeout(
        make_git_cmd(&["pull", "--rebase", "--autostash", "origin", &branch]),
        Duration::from_secs(GIT_CMD_TIMEOUT_SECS),
    )?;
    if !pull.status.success() {
        let stderr = String::from_utf8_lossy(&pull.stderr);
        if !stderr.contains("couldn't find remote ref") {
            anyhow::bail!("git pull failed: {}", stderr.trim());
        }
    }

    let push = run_command_with_timeout(
        make_git_cmd(&["push", "-u", "origin", &branch]),
        Duration::from_secs(GIT_CMD_TIMEOUT_SECS),
    )?;
    if !push.status.success() {
        anyhow::bail!(
            "git push failed: {}",
            String::from_utf8_lossy(&push.stderr).trim()
        );
    }

    Ok(format!("synced origin/{branch}"))
}

/// Safely register `memorydeck-vault` in Syncthing ONLY if it does not already exist (never clobbers paired peers).
fn ensure_syncthing_vault_folder(
    base: &str,
    api_key: &str,
    vault_path: &Path,
    my_device_id: Option<&str>,
) -> Result<()> {
    // Always write .stignore BEFORE registering folder so .git/ and *.db never sync
    ensure_vault_ignore_rules(vault_path);

    let headers = [("X-API-Key", api_key)];
    let folder_url = format!("{base}/rest/config/folders/{VAULT_SYNCTHING_FOLDER_ID}");
    if let Ok(existing) = local_http::get_json(&folder_url, &headers, HTTP_STD_TIMEOUT, true) {
        if existing.is_success() {
            return Ok(());
        }
    }

    let mut devices = Vec::new();
    if let Some(id) = my_device_id {
        devices.push(json!({ "deviceID": id }));
    }
    let body = json!({
        "id": VAULT_SYNCTHING_FOLDER_ID,
        "label": "MemoryDeck Notes",
        "path": vault_path.to_string_lossy().to_string(),
        "type": "sendreceive",
        "devices": devices,
        "rescanIntervalS": 60,
        "fsWatcherEnabled": true,
        "fsWatcherDelayS": 5
    });
    let resp = local_http::post_json(
        &format!("{base}/rest/config/folders"),
        &headers,
        Some(&body),
        HTTP_STD_TIMEOUT,
        true,
    )
    .context("Failed to register memory folder in Syncthing")?;
    if !resp.is_success() {
        anyhow::bail!("Syncthing returned HTTP {}", resp.status);
    }
    Ok(())
}

/// 1-Click install (if needed), start Syncthing service (supports Syncthing.app or Homebrew), and register `~/agent_memory`.
pub fn enable_peer_sync(cfg: &AppConfig) -> Result<String> {
    if !is_loopback_url(&cfg.syncthing_url) {
        anyhow::bail!("Syncthing API URL must be a local loopback address.");
    }
    let vault = PathBuf::from(&cfg.vault_path);
    ensure_vault_ignore_rules(&vault);

    // Fast path: already running with valid API key
    let mut status = query_syncthing_status_for_vault(&cfg.syncthing_url, Some(&vault));
    if !(status.running && status.device_id.is_some() && read_syncthing_api_key().is_some()) {
        let app_bundle = Path::new("/Applications/Syncthing.app");
        let st_bin = resolve_binary_abs("syncthing");
        let brew = resolve_binary_abs("brew");

        if app_bundle.exists() {
            let out = Command::new("/usr/bin/open")
                .args(["-g", "-a", "/Applications/Syncthing.app"])
                .output()
                .context("Failed to launch Syncthing.app")?;
            if !out.status.success() {
                anyhow::bail!(
                    "Could not open Syncthing.app: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                );
            }
        } else if let Some(bin) = st_bin {
            if let Some(brew_bin) = brew {
                let start_out = Command::new(&brew_bin)
                    .args(["services", "start", "syncthing"])
                    .output();
                if !start_out.map(|o| o.status.success()).unwrap_or(false) {
                    let _ = Command::new(&bin)
                        .args(["serve", "--no-browser"])
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn();
                }
            } else {
                Command::new(&bin)
                    .args(["serve", "--no-browser"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .context("Failed to start syncthing binary")?;
            }
        } else {
            let brew_bin = brew.ok_or_else(|| {
                anyhow::anyhow!(
                    "Homebrew not found. Install Syncthing.app (https://syncthing.net) or Homebrew first."
                )
            })?;
            let out = Command::new(&brew_bin)
                .env("HOMEBREW_NO_AUTO_UPDATE", "1")
                .env("HOMEBREW_NO_INSTALL_CLEANUP", "1")
                .args(["install", "syncthing"])
                .output()
                .context("Failed to run brew install syncthing")?;
            if !out.status.success() {
                anyhow::bail!(
                    "brew install syncthing failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                );
            }
            let start_out = Command::new(&brew_bin)
                .args(["services", "start", "syncthing"])
                .output()
                .context("Failed to start Syncthing service")?;
            if !start_out.status.success() {
                anyhow::bail!(
                    "brew services start syncthing failed: {}",
                    String::from_utf8_lossy(&start_out.stderr).trim()
                );
            }
        }

        // Wait up to 15s for Syncthing REST API + Device ID + readable API key
        for _ in 0..30 {
            status = query_syncthing_status_for_vault(&cfg.syncthing_url, Some(&vault));
            if status.running && status.device_id.is_some() && read_syncthing_api_key().is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    let device_id = status.device_id.clone().ok_or_else(|| {
        anyhow::anyhow!("Syncthing started, but its local REST API or Device ID is not ready yet. Click Refresh in a moment.")
    })?;
    let api_key = read_syncthing_api_key().ok_or_else(|| {
        anyhow::anyhow!("Syncthing is running, but MemoryDeck could not read its API key from config.xml.")
    })?;

    if find_vault_syncthing_folder(&status.folders, &vault).is_none() {
        let base = cfg.syncthing_url.trim_end_matches('/');
        ensure_syncthing_vault_folder(base, &api_key, &vault, Some(&device_id))?;
    }

    Ok(format!(
        "Peer sync active. Ready to pair Macs (Pairing ID: {device_id})"
    ))
}

/// Prepare a brand-new Companion Mac with zero terminal commands and zero conflicting bootstrap files.
/// Sets machine_role = secondary_node, creates `~/agent_memory` with only `.stignore`, enables Peer Sync,
/// and returns this Mac's Pairing ID.
pub fn prepare_companion_mac(cfg: &mut AppConfig) -> Result<String> {
    cfg.machine_role = MachineRole::SecondaryNode;
    cfg.auto_snapshot_enabled = false;
    save_config(cfg)?;

    let vault = PathBuf::from(&cfg.vault_path);
    prepare_companion_vault_dir(&vault)?;

    enable_peer_sync(cfg)?;
    let status = query_syncthing_status_for_vault(&cfg.syncthing_url, Some(&vault));
    status
        .device_id
        .ok_or_else(|| anyhow::anyhow!("Peer Sync enabled, but Pairing ID was not returned yet."))
}

/// Pair another Mac directly by its Syncthing Device ID and share `memorydeck-vault` with it automatically.
pub fn pair_syncthing_device(
    cfg: &AppConfig,
    peer_device_id: &str,
    peer_name: &str,
) -> Result<String> {
    if !is_loopback_url(&cfg.syncthing_url) {
        anyhow::bail!("Syncthing API URL must be a local loopback address.");
    }
    let clean_id = normalize_syncthing_device_id(peer_device_id)?;
    let clean_name = if peer_name.trim().is_empty() {
        "Linked Mac".to_string()
    } else {
        peer_name.trim().to_string()
    };

    let vault = PathBuf::from(&cfg.vault_path);
    let st = query_syncthing_status_for_vault(&cfg.syncthing_url, Some(&vault));
    if !st.running {
        anyhow::bail!("Enable Peer Sync first before pairing another Mac.");
    }
    if st.device_id.as_deref() == Some(clean_id.as_str()) {
        anyhow::bail!("That is this Mac's own Pairing ID. Paste the Pairing ID from your other Mac.");
    }
    let api_key = read_syncthing_api_key()
        .ok_or_else(|| anyhow::anyhow!("Could not locate Syncthing API key in config.xml"))?;
    let headers = [("X-API-Key", api_key.as_str())];
    let base = cfg.syncthing_url.trim_end_matches('/');

    // 1. Fetch & merge existing peer device config so custom Tailscale/LAN addresses are preserved
    let dev_url = format!("{base}/rest/config/devices/{}", urlencoding::encode(&clean_id));
    let mut dev_body: Value = match local_http::get_json(&dev_url, &headers, HTTP_STD_TIMEOUT, true) {
        Ok(r) if r.is_success() => r.json().unwrap_or_else(|_| json!({})),
        _ => json!({ "addresses": ["dynamic"] }),
    };
    if let Some(obj) = dev_body.as_object_mut() {
        obj.insert("deviceID".into(), json!(clean_id));
        obj.insert("name".into(), json!(clean_name));
        obj.insert("autoAcceptFolders".into(), json!(true));
        obj.insert("introducer".into(), json!(true));
        if !obj.contains_key("addresses") {
            obj.insert("addresses".into(), json!(["dynamic"]));
        }
    }

    let dev_resp = local_http::put_json(&dev_url, &headers, &dev_body, HTTP_STD_TIMEOUT, true)
        .context("Failed to register peer device in Syncthing")?;
    if !dev_resp.is_success() {
        anyhow::bail!("Syncthing rejected Pairing ID (HTTP {})", dev_resp.status);
    }

    // 2. Ensure vault folder exists safely and attach peer
    let fid = find_vault_syncthing_folder(&st.folders, &vault)
        .map(|f| f.id.clone())
        .unwrap_or_else(|| VAULT_SYNCTHING_FOLDER_ID.to_string());

    let folder_url = format!("{base}/rest/config/folders/{}", urlencoding::encode(&fid));
    let mut folder_cfg: Value = match local_http::get_json(&folder_url, &headers, HTTP_STD_TIMEOUT, true) {
        Ok(r) if r.is_success() => r.json()?,
        _ => {
            ensure_syncthing_vault_folder(base, &api_key, &vault, st.device_id.as_deref())?;
            local_http::get_json(&folder_url, &headers, HTTP_STD_TIMEOUT, true)?.json()?
        }
    };

    if let Some(arr) = folder_cfg.get_mut("devices").and_then(|v| v.as_array_mut()) {
        let exists = arr
            .iter()
            .any(|d| d.get("deviceID").and_then(|v| v.as_str()) == Some(clean_id.as_str()));
        if !exists {
            arr.push(json!({ "deviceID": clean_id }));
        }
    }
    let put_f = local_http::put_json(&folder_url, &headers, &folder_cfg, HTTP_STD_TIMEOUT, true)?;
    if !put_f.is_success() {
        anyhow::bail!("Could not attach peer to shared memory folder (HTTP {})", put_f.status);
    }

    Ok(format!(
        "Paired {clean_name} and shared ~/agent_memory. Paste this Mac's Pairing ID on {clean_name} to complete two-way sync."
    ))
}

/// Unpair a remote Mac from Syncthing and remove its presence file from `04_progress/devices/`.
pub fn unpair_device(
    cfg: &AppConfig,
    device_id: &str,
    syncthing_device_id: Option<&str>,
) -> Result<String> {
    let this_id = local_device_id(&cfg.hostname);
    if device_id == this_id {
        anyhow::bail!("Cannot remove this Mac from its own device list.");
    }

    let vault = PathBuf::from(&cfg.vault_path);

    // 1. Remove from Syncthing folder & device registry if paired
    if let Some(st_id) = syncthing_device_id.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if is_loopback_url(&cfg.syncthing_url) {
            if let Some(api_key) = read_syncthing_api_key() {
                let headers = [("X-API-Key", api_key.as_str())];
                let base = cfg.syncthing_url.trim_end_matches('/');
                let st = query_syncthing_status_for_vault(&cfg.syncthing_url, Some(&vault));
                if let Some(folder) = find_vault_syncthing_folder(&st.folders, &vault) {
                    let folder_url = format!(
                        "{base}/rest/config/folders/{}",
                        urlencoding::encode(&folder.id)
                    );
                    if let Ok(r) = local_http::get_json(&folder_url, &headers, HTTP_STD_TIMEOUT, true) {
                        if r.is_success() {
                            if let Ok(mut fcfg) = r.json::<Value>() {
                                if let Some(arr) =
                                    fcfg.get_mut("devices").and_then(|v| v.as_array_mut())
                                {
                                    arr.retain(|d| {
                                        d.get("deviceID").and_then(|v| v.as_str()) != Some(st_id)
                                    });
                                }
                                let _ = local_http::put_json(
                                    &folder_url,
                                    &headers,
                                    &fcfg,
                                    HTTP_STD_TIMEOUT,
                                    true,
                                );
                            }
                        }
                    }
                }
                let _ = local_http::delete(
                    &format!("{base}/rest/config/devices/{}", urlencoding::encode(st_id)),
                    &headers,
                    HTTP_STD_TIMEOUT,
                    true,
                );
            }
        }
    }

    // 2. Delete presence JSON cleanly (strict single-segment filename check)
    let safe_id = device_id.trim();
    if !safe_id.is_empty()
        && !safe_id.contains('/')
        && !safe_id.contains('\\')
        && !safe_id.contains("..")
    {
        let hb_path = devices_dir(&vault).join(format!("{safe_id}.json"));
        if hb_path.is_file() {
            let _ = fs::remove_file(&hb_path);
        }
    }

    Ok(format!("Unpaired device '{device_id}'"))
}

/// Revoke all OAuth clients and active tokens matching a friendly cloud client name in `~/.memorydeck/oauth_tokens.json`.
pub fn revoke_cloud_client_at_path(oauth_path: &Path, client_name: &str) -> Result<String> {
    let raw = fs::read_to_string(oauth_path)
        .context("No cloud OAuth credentials found on this Mac.")?;
    let mut val: Value = serde_json::from_str(&raw).context("Invalid oauth_tokens.json format.")?;
    let target = client_name.trim();

    let mut revoked_cids: HashSet<String> = HashSet::new();
    let mut known_cids: HashSet<String> = HashSet::new();

    if let Some(clients) = val.get_mut("clients").and_then(|v| v.as_object_mut()) {
        for (cid, info) in clients.iter() {
            known_cids.insert(cid.clone());
            let raw_name = info
                .get("client_name")
                .and_then(|v| v.as_str())
                .unwrap_or("Remote MCP Client");
            if friendly_oauth_client_name(raw_name).eq_ignore_ascii_case(target) {
                revoked_cids.insert(cid.clone());
            }
        }
        clients.retain(|cid, _| !revoked_cids.contains(cid));
    }

    let mut removed_tokens = 0usize;
    if let Some(tokens) = val.get_mut("tokens").and_then(|v| v.as_object_mut()) {
        let before = tokens.len();
        tokens.retain(|_, tinfo| {
            let cid = tinfo
                .get("client_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if revoked_cids.contains(cid) {
                return false;
            }
            if target.eq_ignore_ascii_case("Remote OAuth App") && !known_cids.contains(cid) {
                return false;
            }
            true
        });
        removed_tokens = before.saturating_sub(tokens.len());
    }

    let tmp = oauth_path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(&val)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, oauth_path)?;

    Ok(format!(
        "Revoked {target} ({} client(s), {removed_tokens} token(s) removed)",
        revoked_cids.len()
    ))
}

pub fn revoke_cloud_client(client_name: &str) -> Result<String> {
    revoke_cloud_client_at_path(&home_dir().join(".memorydeck/oauth_tokens.json"), client_name)
}

/// Set or clear a private Git remote (`origin`) on `~/agent_memory` with strict URL validation.
pub fn set_vault_git_remote(cfg: &AppConfig, remote_url: &str) -> Result<String> {
    let vault = PathBuf::from(&cfg.vault_path);
    let validated = validate_git_remote_url(remote_url)?;
    let git = resolve_binary_abs("git")
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "/usr/bin/git".to_string());

    if !vault.join(".git").exists() {
        Command::new(&git)
            .current_dir(&vault)
            .args(["init", "-b", "main"])
            .status()?;
    }

    let has_origin = read_vault_git_remote(&vault).is_some();

    if validated.is_empty() {
        if has_origin {
            Command::new(&git)
                .current_dir(&vault)
                .args(["remote", "remove", "origin"])
                .status()?;
        }
        return Ok("Disconnected memory Git remote".to_string());
    }

    let args = if has_origin {
        ["remote", "set-url", "--", "origin", &validated]
    } else {
        ["remote", "add", "--", "origin", &validated]
    };
    let out = Command::new(&git).current_dir(&vault).args(args).output()?;
    if !out.status.success() {
        anyhow::bail!(
            "Could not set Git remote: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(format!(
        "Configured memory Git remote: {}",
        redact_git_remote_url(&validated)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::default_open_source_manifest;
    use tempfile::tempdir;

    #[test]
    fn test_device_heartbeat_debounce_and_multi_device_presence_merge() {
        let dir = tempdir().unwrap();
        let vault = dir.path().join("vault");
        fs::create_dir_all(vault.join("registry")).unwrap();
        fs::write(vault.join("registry/agents.manifest.yaml"), "version: 1\n").unwrap();

        let cfg = AppConfig {
            vault_path: vault.to_string_lossy().to_string(),
            repo_path: dir.path().to_string_lossy().to_string(),
            machine_role: MachineRole::PrimaryHistorian,
            hostname: "Mac-mini-Pro.local".to_string(),
            auto_snapshot_enabled: false,
            auto_snapshot_interval_minutes: 30,
            auto_dream_enabled: false,
            auto_dream_hour: 3,
            auto_dream_minute: 30,
            dream_agent: String::new(),
            dream_agent_models: BTreeMap::new(),
            syncthing_url: "http://127.0.0.1:1".to_string(),
            pinned_paths: Vec::new(),
            chat_app_profiles: BTreeMap::new(),
            keybindings: BTreeMap::new(),
            glass_style: "clear".to_string(),
            glass_transparency: 78,
            dark_mode: None,
        };
        let manifest = default_open_source_manifest();

        // First write creates file + ensures .gitignore excludes 04_progress/devices/
        let hb1 = write_this_device_heartbeat_if_needed(&cfg, &manifest, 24, None, false).unwrap();
        assert!(hb1.device_id.starts_with("Mac-mini-Pro-"));
        let gi = fs::read_to_string(vault.join(".gitignore")).unwrap();
        assert!(gi.contains("04_progress/devices/"));

        // Verify Cloud MCP overrides legacy tunnel MCP URL on Devices overview
        let mut cloud_manifest = default_open_source_manifest();
        cloud_manifest.mcp_server.engine = "remote-http".to_string();
        cloud_manifest.mcp_server.remote_url =
            Some("https://cloud-mcp.example.run.app/mcp".to_string());
        let legacy_tunnel = RemoteTunnelInfo {
            http_mcp_running: true,
            port: 7842,
            tunnel_running: true,
            public_url: Some("https://old-tunnel.trycloudflare.com/mcp".to_string()),
            oauth_enabled: true,
            cloud_mcp_active: false,
            cloud_mcp_url: None,
            mobile_app_url: Some("https://old-tunnel.trycloudflare.com/app".to_string()),
            tunnel_kind: "cloudflare_quick".to_string(),
            allowed_host: None,
        };
        let resolved = apply_active_cloud_mcp_to_tunnel(legacy_tunnel, &cloud_manifest);
        assert!(resolved.cloud_mcp_active);
        assert_eq!(
            resolved.public_url.as_deref(),
            Some("https://cloud-mcp.example.run.app/mcp")
        );
        assert_eq!(
            resolved.mobile_app_url.as_deref(),
            Some("https://old-tunnel.trycloudflare.com/app")
        );

        // Second non-forced call within 10 minutes must NOT mutate timestamp (zero watcher loop)
        std::thread::sleep(Duration::from_millis(15));
        let hb2 = write_this_device_heartbeat_if_needed(&cfg, &manifest, 24, None, false).unwrap();
        assert_eq!(hb1.last_seen_at, hb2.last_seen_at);

        let peer_hb = DeviceHeartbeatFile {
            device_id: "MacBook-Air-99aa11".to_string(),
            hostname: "MacBook-Air.local".to_string(),
            display_name: "MacBook Air".to_string(),
            machine_role: MachineRole::SecondaryNode,
            os_arch: "macos aarch64".to_string(),
            app_version: "1.0.0".to_string(),
            syncthing_device_id: None,
            connected_agents: vec!["Claude Code".into(), "OpenAI Codex".into()],
            vault_note_count: 24,
            last_seen_at: Local::now().to_rfc3339(),
        };
        fs::write(
            devices_dir(&vault).join("MacBook-Air-99aa11.json"),
            serde_json::to_string_pretty(&peer_hb).unwrap(),
        )
        .unwrap();

        let ov = get_devices_overview(&cfg, &manifest, 24);
        assert_eq!(ov.devices.len(), 2);
        assert!(ov.devices[0].is_this_device);
        assert!(ov.devices[0].sync_completion_pct.is_none()); // 0 paired Syncthing peers -> no fake 100%
        assert_eq!(ov.devices[1].device_id, "MacBook-Air-99aa11");
        assert_eq!(ov.devices[1].machine_role, MachineRole::SecondaryNode);

        // Unpair removes peer heartbeat cleanly
        unpair_device(&cfg, "MacBook-Air-99aa11", None).unwrap();
        assert!(!devices_dir(&vault).join("MacBook-Air-99aa11.json").exists());
        // Refusing to unpair self
        assert!(unpair_device(&cfg, &hb1.device_id, None).is_err());
    }

    #[test]
    fn test_git_remote_validation_and_redaction() {
        assert!(validate_git_remote_url("https://github.com/user/private-vault.git").is_ok());
        assert!(validate_git_remote_url("git@github.com:user/private-vault.git").is_ok());
        assert!(validate_git_remote_url("ssh://git@example.com:2222/vault.git").is_ok());
        assert!(validate_git_remote_url("").is_ok());

        // Reject RCE, flag injection, file exfiltration, and whitespace
        assert!(validate_git_remote_url("ext::sh -c id").is_err());
        assert!(validate_git_remote_url("file:///etc/passwd").is_err());
        assert!(validate_git_remote_url("--upload-pack=evil").is_err());
        assert!(validate_git_remote_url("https://github.com/user/repo.git --extra").is_err());

        assert_eq!(
            redact_git_remote_url("https://user:ghp_secret123@github.com/user/vault.git"),
            "https://***@github.com/user/vault.git"
        );
        assert_eq!(
            redact_git_remote_url("git@github.com:user/vault.git"),
            "git@github.com:user/vault.git"
        );
    }

    #[test]
    fn test_syncthing_device_id_normalization() {
        let valid = "abcdef2-34567ab-cdef234-567abcd-ef23456-7abcdef-234567a-bcdef23";
        let norm = normalize_syncthing_device_id(valid).unwrap();
        assert_eq!(
            norm,
            "ABCDEF2-34567AB-CDEF234-567ABCD-EF23456-7ABCDEF-234567A-BCDEF23"
        );
        // Reject invalid length or non-Base32 digits (0, 1, 8, 9)
        assert!(normalize_syncthing_device_id("TOO-SHORT").is_err());
        assert!(normalize_syncthing_device_id(
            "0000000-1111111-8888888-9999999-AAAAAAA-BBBBBBB-CCCCCCC-DDDDDDD"
        )
        .is_err());
    }

    #[test]
    fn test_cloud_client_grouping_and_revocation_never_leaks_secrets() {
        let dir = tempdir().unwrap();
        let oauth_file = dir.path().join("oauth_tokens.json");
        let future_exp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 3600;
        let sample = json!({
            "clients": {
                "c1": { "client_name": "Google", "client_secret": "SUPER_SECRET_1" },
                "c2": { "client_name": "Google", "client_secret": "SUPER_SECRET_2" },
                "c3": { "client_name": "OtherApp", "client_secret": "SUPER_SECRET_3" }
            },
            "tokens": {
                "md_at_secret_token": {
                    "access_token": "md_at_secret_token",
                    "client_id": "c1",
                    "scope": "memory:read memory:write",
                    "expires_at": future_exp
                },
                "md_at_other_token": {
                    "access_token": "md_at_other_token",
                    "client_id": "c3",
                    "scope": "memory:read",
                    "expires_at": future_exp
                }
            }
        });
        fs::write(&oauth_file, sample.to_string()).unwrap();

        let list = read_cloud_clients_from_path(&oauth_file);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].client_name, "Google Gemini");
        assert_eq!(list[0].status, "connected");
        assert_eq!(list[0].active_tokens, 1);
        let serialized = serde_json::to_string(&list).unwrap();
        assert!(!serialized.contains("SUPER_SECRET"));
        assert!(!serialized.contains("md_at_secret_token"));

        // Revoking Google Gemini removes c1, c2, and md_at_secret_token while preserving OtherApp
        revoke_cloud_client_at_path(&oauth_file, "Google Gemini").unwrap();
        let after = read_cloud_clients_from_path(&oauth_file);
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].client_name, "OtherApp");
    }
}
