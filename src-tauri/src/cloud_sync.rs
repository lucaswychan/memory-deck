//! Cloud Run Streamable HTTP MCP Client, Secure Credential Store, and Two-Way Sync Engine.
//!
//! - Stores Cloud MCP URL & revocable `mdk_...` Bearer token strictly in `~/.memorydeck/cloud_mcp.json`
//!   (`chmod 0600`), outside `~/agent_memory/` so credentials are NEVER synced via Syncthing or Git.
//! - Uses macOS `/usr/bin/curl --config -` (passing `Authorization` over stdin rather than CLI argv)
//!   for native TLS 1.3 with zero extra Rust TLS crates and zero token exposure in `ps aux`.
//! - Performs idempotent 3-way reconciliation between local Markdown (`02_memory/`, `06_sources/`,
//!   `05_journals/`) and any remote MemoryDeck Streamable HTTP MCP server (`POST /mcp`).

use anyhow::{Context, Result};
use chrono::Local;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

use crate::backup::BackupSession;
use crate::config::{detect_hostname, state_dir};
use crate::mcp::index_vault_hybrid_if_changed;
use crate::mobile_vault::{atomic_write_text, canonical_content_hash};
use crate::vault::parse_frontmatter;

static CLOUD_SYNC_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static LAST_CLOUD_PULL_MS: AtomicU64 = AtomicU64::new(0);
static CLOUD_BACKOFF_UNTIL_SECS: AtomicU64 = AtomicU64::new(0);
static CLOUD_CONSECUTIVE_FAILS: AtomicU64 = AtomicU64::new(0);

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn now_unix_secs() -> u64 {
    now_unix_ms() / 1000
}

pub fn is_transient_quota_or_server_error(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    low.contains("http 429")
        || low.contains("http 500")
        || low.contains("http 502")
        || low.contains("http 503")
        || low.contains("http 504")
        || low.contains("quota")
        || low.contains("resource_exhausted")
}

pub fn is_cloud_sync_backed_off() -> bool {
    let until = CLOUD_BACKOFF_UNTIL_SECS.load(Ordering::Acquire);
    until > 0 && now_unix_secs() < until
}

fn record_cloud_sync_backoff(had_server_or_quota_error: bool) {
    if !had_server_or_quota_error {
        CLOUD_CONSECUTIVE_FAILS.store(0, Ordering::Release);
        CLOUD_BACKOFF_UNTIL_SECS.store(0, Ordering::Release);
        return;
    }
    let fails = CLOUD_CONSECUTIVE_FAILS.fetch_add(1, Ordering::AcqRel) + 1;
    let delay_secs: u64 = match fails {
        1 => 5 * 60,
        2 => 15 * 60,
        3 => 30 * 60,
        _ => 60 * 60,
    };
    CLOUD_BACKOFF_UNTIL_SECS.store(now_unix_secs().saturating_add(delay_secs), Ordering::Release);
}

pub struct CloudSyncGuard;

impl Drop for CloudSyncGuard {
    fn drop(&mut self) {
        CLOUD_SYNC_IN_FLIGHT.store(false, Ordering::Release);
    }
}

/// Acquire process-wide non-overlapping sync lock so manual, watcher, and timer syncs never collide.
pub fn try_acquire_sync_lock() -> Option<CloudSyncGuard> {
    if CLOUD_SYNC_IN_FLIGHT
        .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
        .is_ok()
    {
        Some(CloudSyncGuard)
    } else {
        None
    }
}

pub fn mark_cloud_pull_now() {
    LAST_CLOUD_PULL_MS.store(now_unix_ms(), Ordering::Release);
}

/// Returns true if Cloud Sync wrote local Markdown within the last `within_ms` milliseconds
/// (used by the file watcher to avoid echo-pushing files it just pulled from Cloud).
pub fn was_recent_cloud_pull(within_ms: u64) -> bool {
    let last = LAST_CLOUD_PULL_MS.load(Ordering::Acquire);
    if last == 0 {
        return false;
    }
    now_unix_ms().saturating_sub(last) <= within_ms
}

/// Non-blocking wrapper used by background timers and file watchers: skips cleanly if a sync is
/// already running OR if exponential backoff is active after an HTTP 429/5xx Cloud MCP error.
pub fn sync_cloud_if_idle(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
) -> Result<Option<CloudSyncReport>> {
    if is_cloud_sync_backed_off() {
        return Ok(None);
    }
    let Some(_guard) = try_acquire_sync_lock() else {
        return Ok(None);
    };
    match sync_cloud_bidirectional_unlocked(vault, index_dir, ollama_url, embed_model) {
        Ok(report) => {
            let had_err = report
                .errors
                .iter()
                .any(|e| is_transient_quota_or_server_error(e));
            record_cloud_sync_backoff(had_err);
            Ok(Some(report))
        }
        Err(err) => {
            if is_transient_quota_or_server_error(&err.to_string()) {
                record_cloud_sync_backoff(true);
            }
            Err(err)
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CloudMcpCredentials {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub last_synced_at: String,
    #[serde(default)]
    pub last_summary: String,
}

/// Safe frontend/CLI status DTO — NEVER exposes the raw Bearer token.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudMcpStatus {
    pub configured: bool,
    pub active_in_manifest: bool,
    pub url: String,
    pub has_token: bool,
    pub token_preview: String,
    pub last_synced_at: String,
    pub last_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudProbeReport {
    pub reachable: bool,
    pub latency_ms: u64,
    pub tools: Vec<String>,
    pub status_summary: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudSyncReport {
    pub pushed: usize,
    pub pulled: usize,
    pub unchanged: usize,
    pub conflicts: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
    pub summary: String,
    pub synced_at: String,
}

pub fn cloud_credentials_path() -> PathBuf {
    state_dir().join("cloud_mcp.json")
}

pub fn mask_token(token: &str) -> String {
    let t = token.trim();
    if t.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = t.chars().collect();
    if chars.len() <= 10 {
        return format!("{}…", chars.iter().take(4).collect::<String>());
    }
    let head: String = chars.iter().take(8).collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}…{tail}")
}

pub fn normalize_cloud_mcp_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        anyhow::bail!("Cloud MCP URL cannot be empty");
    }
    let parsed = url::Url::parse(trimmed).with_context(|| format!("Invalid URL '{trimmed}'"))?;
    match parsed.scheme() {
        "https" => {}
        "http" => {
            let host = parsed.host_str().unwrap_or("");
            if !matches!(host, "127.0.0.1" | "localhost" | "::1") {
                anyhow::bail!("Remote Cloud MCP URL must use https:// (got http://{host})");
            }
        }
        other => anyhow::bail!("Unsupported URL scheme '{other}' (expected https://)"),
    }
    if parsed.path() == "/" || parsed.path().is_empty() {
        Ok(format!("{trimmed}/mcp"))
    } else {
        Ok(trimmed.to_string())
    }
}

pub fn load_cloud_credentials() -> CloudMcpCredentials {
    fs::read_to_string(cloud_credentials_path())
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_cloud_credentials(creds: &CloudMcpCredentials) -> Result<()> {
    let path = cloud_credentials_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(creds)?;
    fs::write(&path, format!("{json}\n"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn is_cloud_configured() -> bool {
    let c = load_cloud_credentials();
    !c.url.trim().is_empty() && !c.token.trim().is_empty()
}

pub fn build_cloud_status(active_in_manifest: bool, manifest_url: Option<&str>) -> CloudMcpStatus {
    let c = load_cloud_credentials();
    let effective_url = if !c.url.trim().is_empty() {
        c.url.clone()
    } else {
        manifest_url.unwrap_or("").to_string()
    };
    let has_token = !c.token.trim().is_empty();
    CloudMcpStatus {
        configured: !effective_url.trim().is_empty() && has_token,
        active_in_manifest,
        url: effective_url,
        has_token,
        token_preview: mask_token(&c.token),
        last_synced_at: c.last_synced_at,
        last_summary: c.last_summary,
    }
}

fn curl_escape(val: &str) -> String {
    val.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace(['\r', '\n'], "")
}

#[derive(Debug)]
pub struct HttpPostResult {
    pub status: u16,
    pub body: String,
    pub session_id: Option<String>,
}

fn is_loopback_http_url(url_str: &str) -> bool {
    url::Url::parse(url_str)
        .map(|u| {
            u.scheme() == "http"
                && matches!(
                    u.host_str().unwrap_or(""),
                    "127.0.0.1" | "localhost" | "::1" | "[::1]"
                )
        })
        .unwrap_or(false)
}

fn create_private_exclusive_file(path: &Path, content: &[u8]) -> Result<()> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    if !content.is_empty() {
        f.write_all(content)?;
    }
    Ok(())
}

/// Low-level HTTPS JSON-RPC POST via `/usr/bin/curl --config -` so Bearer tokens never appear in `ps aux`.
pub fn post_cloud_mcp_raw(
    endpoint_url: &str,
    bearer_token: &str,
    payload_json: &str,
    session_id: Option<&str>,
    timeout_secs: u64,
) -> Result<HttpPostResult> {
    let norm_url = normalize_cloud_mcp_url(endpoint_url)?;
    if norm_url.chars().any(|c| c.is_control()) {
        anyhow::bail!("Cloud MCP URL contains illegal control characters");
    }
    let clean_token = bearer_token.trim();
    if clean_token.chars().any(|c| c.is_control()) {
        anyhow::bail!("Cloud MCP token contains illegal control characters");
    }
    let clean_sid = match session_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => {
            if s.len() > 256 || !s.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
                anyhow::bail!("Invalid Mcp-Session-Id header");
            }
            Some(s)
        }
        None => None,
    };

    let tmp_dir = state_dir().join("tmp");
    crate::config::ensure_private_dir(&tmp_dir)?;
    let nonce = format!(
        "mdk_{}_{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let hdr_file = tmp_dir.join(format!("{nonce}.hdr"));
    let body_file = tmp_dir.join(format!("{nonce}.req"));
    create_private_exclusive_file(&hdr_file, b"")?;
    if let Err(e) = create_private_exclusive_file(&body_file, payload_json.as_bytes()) {
        let _ = fs::remove_file(&hdr_file);
        return Err(e);
    }

    let proto_rule = if is_loopback_http_url(&norm_url) {
        "=http,https"
    } else {
        "=https"
    };

    let mut cfg_lines = vec![
        format!("url = \"{}\"", curl_escape(&norm_url)),
        "request = \"POST\"".to_string(),
        format!("proto = \"{proto_rule}\""),
        "proto-redir = \"=https\"".to_string(),
        "max-redirs = 0".to_string(),
        "header = \"Content-Type: application/json\"".to_string(),
        "header = \"Accept: application/json, text/event-stream\"".to_string(),
        format!("dump-header = \"{}\"", curl_escape(&hdr_file.to_string_lossy())),
        format!("data-binary = \"@{}\"", curl_escape(&body_file.to_string_lossy())),
        format!("max-time = {}", timeout_secs.clamp(5, 60)),
        "write-out = \"\\n__MDK_HTTP_STATUS__:%{http_code}\"".to_string(),
        "silent".to_string(),
        "show-error".to_string(),
    ];
    if !clean_token.is_empty() {
        cfg_lines.push(format!(
            "header = \"Authorization: Bearer {}\"",
            curl_escape(clean_token)
        ));
    }
    if let Some(sid) = clean_sid {
        cfg_lines.push(format!("header = \"Mcp-Session-Id: {}\"", curl_escape(sid)));
    }
    let cfg_str = format!("{}\n", cfg_lines.join("\n"));

    let mut child = Command::new("/usr/bin/curl")
        .arg("--config")
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("Failed to spawn /usr/bin/curl for Cloud MCP HTTPS request")?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(cfg_str.as_bytes());
    }
    let out = child.wait_with_output()?;
    let hdr_raw = fs::read_to_string(&hdr_file).unwrap_or_default();
    let _ = fs::remove_file(&hdr_file);
    let _ = fs::remove_file(&body_file);

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        anyhow::bail!("HTTPS request failed: {stderr}");
    }

    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let (body_part, status_code) = match stdout.rsplit_once("\n__MDK_HTTP_STATUS__:") {
        Some((b, s)) => (b.to_string(), s.trim().parse::<u16>().unwrap_or(0)),
        None => (stdout, 0),
    };

    let next_sid = hdr_raw.lines().rev().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        if k.trim().eq_ignore_ascii_case("mcp-session-id") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        None
    });

    Ok(HttpPostResult {
        status: status_code,
        body: body_part,
        session_id: next_sid,
    })
}

/// Extract a JSON-RPC object from either plain `application/json` or `text/event-stream` (`data: {...}`).
fn parse_mcp_http_body(raw: &str) -> Result<JsonValue> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(JsonValue::Null);
    }
    if let Ok(v) = serde_json::from_str::<JsonValue>(trimmed) {
        return Ok(v);
    }
    // Handle SSE response frames if server streams `data: {...}`
    let mut last_val = None;
    for line in trimmed.lines() {
        if let Some(rest) = line.trim().strip_prefix("data:") {
            let candidate = rest.trim();
            if !candidate.is_empty() && candidate != "[DONE]" {
                if let Ok(v) = serde_json::from_str::<JsonValue>(candidate) {
                    last_val = Some(v);
                }
            }
        }
    }
    last_val.ok_or_else(|| anyhow::anyhow!("Could not parse MCP response: {}", &trimmed[..trimmed.len().min(200)]))
}

pub struct CloudMcpClient {
    url: String,
    token: String,
    session_id: Option<String>,
    next_id: u64,
}

impl CloudMcpClient {
    pub fn new(url: String, token: String) -> Self {
        Self {
            url,
            token,
            session_id: None,
            next_id: 1,
        }
    }

    pub fn rpc(&mut self, method: &str, params: JsonValue) -> Result<JsonValue> {
        let id = self.next_id;
        self.next_id += 1;
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        let res = post_cloud_mcp_raw(
            &self.url,
            &self.token,
            &req.to_string(),
            self.session_id.as_deref(),
            25,
        )?;
        if let Some(sid) = res.session_id {
            self.session_id = Some(sid);
        }
        if res.status == 401 || res.status == 403 {
            anyhow::bail!(
                "Authentication rejected (HTTP {}). Check your Cloud MCP Personal Access Token (mdk_...).",
                res.status
            );
        }
        if res.status < 200 || res.status >= 300 {
            anyhow::bail!(
                "Cloud MCP returned HTTP {}: {}",
                res.status,
                res.body.trim().chars().take(240).collect::<String>()
            );
        }
        let parsed = parse_mcp_http_body(&res.body)?;
        if let Some(err) = parsed.get("error") {
            let msg = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("Unknown MCP error");
            anyhow::bail!("MCP error: {msg}");
        }
        Ok(parsed.get("result").cloned().unwrap_or(JsonValue::Null))
    }

    pub fn initialize(&mut self) -> Result<()> {
        let _ = self.rpc(
            "initialize",
            json!({
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "memorydeck-desktop", "version": "1.0.0" }
            }),
        )?;
        // Send notifications/initialized (fire-and-forget 202)
        let notif = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        let _ = post_cloud_mcp_raw(
            &self.url,
            &self.token,
            &notif.to_string(),
            self.session_id.as_deref(),
            10,
        );
        Ok(())
    }

    pub fn list_tools(&mut self) -> Result<Vec<String>> {
        let res = self.rpc("tools/list", json!({}))?;
        let tools = res
            .get("tools")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| t.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        Ok(tools)
    }

    pub fn call_tool_text(&mut self, name: &str, arguments: JsonValue) -> Result<String> {
        let res = self.rpc(
            "tools/call",
            json!({
                "name": name,
                "arguments": arguments
            }),
        )?;
        let is_err = res.get("isError").and_then(|b| b.as_bool()).unwrap_or(false);
        let text = res
            .get("content")
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|item| item.get("text"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        if is_err {
            anyhow::bail!("{text}");
        }
        Ok(text)
    }
}

pub fn probe_cloud_mcp(url: &str, token: &str) -> CloudProbeReport {
    let t0 = Instant::now();
    let norm_url = match normalize_cloud_mcp_url(url) {
        Ok(u) => u,
        Err(e) => {
            return CloudProbeReport {
                reachable: false,
                latency_ms: t0.elapsed().as_millis() as u64,
                tools: Vec::new(),
                status_summary: String::new(),
                message: e.to_string(),
            };
        }
    };
    if token.trim().is_empty() {
        return CloudProbeReport {
            reachable: false,
            latency_ms: t0.elapsed().as_millis() as u64,
            tools: Vec::new(),
            status_summary: String::new(),
            message: "No Cloud MCP token configured. Mint an mdk_... token in the Cloud MCP web hub first.".to_string(),
        };
    }

    let mut client = CloudMcpClient::new(norm_url.clone(), token.trim().to_string());
    if let Err(e) = client.initialize() {
        return CloudProbeReport {
            reachable: false,
            latency_ms: t0.elapsed().as_millis() as u64,
            tools: Vec::new(),
            status_summary: String::new(),
            message: format!("Cloud MCP handshake failed: {e}"),
        };
    }
    let tools = match client.list_tools() {
        Ok(t) => t,
        Err(e) => {
            return CloudProbeReport {
                reachable: false,
                latency_ms: t0.elapsed().as_millis() as u64,
                tools: Vec::new(),
                status_summary: String::new(),
                message: format!("Cloud MCP tools/list failed: {e}"),
            };
        }
    };
    let status_summary = client
        .call_tool_text("memorydeck_find", json!({ "mode": "status" }))
        .unwrap_or_default();

    CloudProbeReport {
        reachable: !tools.is_empty(),
        latency_ms: t0.elapsed().as_millis() as u64,
        tools: tools.clone(),
        status_summary: status_summary.clone(),
        message: if status_summary.is_empty() {
            format!("Cloud MCP online ({} tools)", tools.len())
        } else {
            format!("Cloud MCP online ({})", status_summary)
        },
    }
}

// ============================================================================
// TWO-WAY CLOUD <-> LOCAL MARKDOWN RECONCILIATION ENGINE
// ============================================================================

#[derive(Debug, Clone)]
struct LocalSyncNote {
    kind: String, // "decision" | "fact" | "lesson" | "source" | "journal"
    slug: String,
    title: String,
    body: String,
    tags: Vec<String>,
    confidence: String,
    evidence: String,
    supersedes: String,
    agent: String,
    body_hash: String,
}

#[derive(Debug, Clone)]
pub struct CloudListEntry {
    pub rel_path: String,
    pub kind: String,
    pub status: String,
    pub title: String,
    pub body_hash: Option<String>,
    pub updated_at_ms: Option<i64>,
}

#[derive(Debug, Clone)]
struct SyncStateRow {
    local_hash: String,
    cloud_hash: String,
}

fn open_cloud_sync_db(index_dir: &Path) -> Result<Connection> {
    fs::create_dir_all(index_dir)?;
    let conn = Connection::open(index_dir.join("memorydeck_fts5.db"))?;
    conn.busy_timeout(Duration::from_millis(2500))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS cloud_sync_state (
            rel_path TEXT PRIMARY KEY,
            local_hash TEXT NOT NULL,
            cloud_hash TEXT NOT NULL,
            last_synced_unix INTEGER NOT NULL DEFAULT 0
        );",
    )?;
    Ok(conn)
}

fn load_sync_state(conn: &Connection) -> HashMap<String, SyncStateRow> {
    let mut map = HashMap::new();
    if let Ok(mut stmt) =
        conn.prepare("SELECT rel_path, local_hash, cloud_hash FROM cloud_sync_state")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        }) {
            for (p, lh, ch) in rows.flatten() {
                map.insert(
                    p,
                    SyncStateRow {
                        local_hash: lh,
                        cloud_hash: ch,
                    },
                );
            }
        }
    }
    map
}

fn upsert_sync_state(conn: &Connection, rel_path: &str, local_hash: &str, cloud_hash: &str) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let _ = conn.execute(
        "INSERT INTO cloud_sync_state (rel_path, local_hash, cloud_hash, last_synced_unix)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(rel_path) DO UPDATE SET
           local_hash = excluded.local_hash,
           cloud_hash = excluded.cloud_hash,
           last_synced_unix = excluded.last_synced_unix",
        params![rel_path, local_hash, cloud_hash, now],
    );
}

pub fn normalize_note_body_for_sync(raw_body: &str, title: &str) -> String {
    let mut trimmed = raw_body.trim();
    let title_trimmed = title.trim();
    // Loop so normalization is strictly idempotent even if a remote client embeds duplicate `# Title`
    while !trimmed.is_empty() {
        if let Some(first_nl) = trimmed.find('\n') {
            let first_line = trimmed[..first_nl].trim();
            if let Some(h1) = first_line.strip_prefix("# ") {
                if h1.trim().eq_ignore_ascii_case(title_trimmed) {
                    trimmed = trimmed[first_nl + 1..].trim();
                    continue;
                }
            }
        } else if let Some(h1) = trimmed.strip_prefix("# ") {
            if h1.trim().eq_ignore_ascii_case(title_trimmed) {
                return String::new();
            }
        }
        break;
    }
    trimmed.to_string()
}

pub fn parse_cloud_list_output(raw: &str) -> Vec<CloudListEntry> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() || t == "0 notes" {
            continue;
        }
        // Format: `02_memory/facts/slug.md [fact|active|✓] Title -> superseded_by`
        let Some((path_part, rest)) = t.split_once(" [") else {
            continue;
        };
        let Some((meta_part, title_part)) = rest.split_once("] ") else {
            continue;
        };
        let meta_segs: Vec<&str> = meta_part.split('|').collect();
        let kind = meta_segs.first().copied().unwrap_or("fact").to_string();
        let status = meta_segs.get(1).copied().unwrap_or("active").to_string();
        let title = title_part
            .split(" -> ")
            .next()
            .unwrap_or(title_part)
            .trim()
            .to_string();
        out.push(CloudListEntry {
            rel_path: path_part.trim().to_string(),
            kind,
            status,
            title,
            body_hash: None,
            updated_at_ms: None,
        });
    }
    out
}

/// Parse compact JSON manifest returned by `memorydeck_find(mode="manifest")`.
/// Returns `None` if the remote server is an older revision that returned plain text instead.
pub fn parse_cloud_manifest_output(raw: &str) -> Option<Vec<CloudListEntry>> {
    let trimmed = raw.trim();
    if !trimmed.starts_with('[') {
        return None;
    }
    let items: Vec<JsonValue> = serde_json::from_str(trimmed).ok()?;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let rel_path = item
            .get("relPath")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if rel_path.is_empty() {
            continue;
        }
        let kind = item
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("fact")
            .to_string();
        let status = item
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("active")
            .to_string();
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let body_hash = item
            .get("bodyHash")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| s.len() == 64);
        let updated_at_ms = item.get("updatedAtMs").and_then(|v| v.as_i64());
        out.push(CloudListEntry {
            rel_path,
            kind,
            status,
            title,
            body_hash,
            updated_at_ms,
        });
    }
    Some(out)
}

fn classify_local_sync_path(rel_path: &str) -> Option<(String, String, String)> {
    if !rel_path.ends_with(".md")
        || rel_path.contains("/templates/")
        || rel_path.starts_with("templates/")
        || rel_path.contains(".sync-conflict-")
    {
        return None;
    }
    let fname = Path::new(rel_path).file_name()?.to_string_lossy();
    if fname.eq_ignore_ascii_case("readme.md") || fname.starts_with('.') {
        return None;
    }
    let stem = Path::new(rel_path)
        .file_stem()?
        .to_string_lossy()
        .to_string();

    if let Some(rest) = rel_path.strip_prefix("02_memory/decisions/") {
        if !rest.contains('/') {
            return Some(("decision".into(), stem, "memorydeck".into()));
        }
    } else if let Some(rest) = rel_path.strip_prefix("02_memory/facts/") {
        if !rest.contains('/') {
            return Some(("fact".into(), stem, "memorydeck".into()));
        }
    } else if let Some(rest) = rel_path.strip_prefix("02_memory/lessons/") {
        if !rest.contains('/') {
            return Some(("lesson".into(), stem, "memorydeck".into()));
        }
    } else if let Some(rest) = rel_path.strip_prefix("06_sources/") {
        if !rest.contains('/') {
            return Some(("source".into(), stem, "memorydeck".into()));
        }
    } else if let Some(rest) = rel_path.strip_prefix("05_journals/") {
        // 05_journals/<host>/<agent>/<YYYY_MM_DD_slug>.md
        let parts: Vec<&str> = rest.split('/').collect();
        let agent = if parts.len() >= 2 {
            parts[1].to_string()
        } else {
            "agent".to_string()
        };
        return Some(("journal".into(), stem, agent));
    }
    None
}

fn scan_local_sync_notes(vault: &Path) -> BTreeMap<String, LocalSyncNote> {
    let mut notes = BTreeMap::new();
    for root_name in ["02_memory", "06_sources", "05_journals"] {
        let dir = vault.join(root_name);
        if !dir.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&dir).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let Ok(rel_os) = path.strip_prefix(vault) else {
                continue;
            };
            let rel = rel_os.to_string_lossy().replace('\\', "/");
            let Some((kind, slug, default_agent)) = classify_local_sync_path(&rel) else {
                continue;
            };
            let Ok(raw) = fs::read_to_string(path) else {
                continue;
            };
            let (fm_opt, body_raw) = parse_frontmatter(&raw);
            let mut title = slug.clone();
            let mut tags: Vec<String> = Vec::new();
            let mut confidence = String::new();
            let mut evidence = String::new();
            let mut supersedes = String::new();
            let mut agent = default_agent;

            if let Some(fm) = fm_opt {
                if let Some(t) = fm.get("title").and_then(|v| v.as_str()) {
                    if !t.trim().is_empty() {
                        title = t.trim().to_string();
                    }
                }
                if let Some(c) = fm.get("confidence").and_then(|v| v.as_str()) {
                    let lc = c.trim().to_ascii_lowercase();
                    if lc == "confirmed" || lc == "hypothesis" {
                        confidence = lc;
                    }
                }
                if let Some(e) = fm.get("evidence").and_then(|v| v.as_str()) {
                    evidence = e.trim().to_string();
                }
                if let Some(sup) = fm.get("supersedes").and_then(|v| v.as_str()) {
                    supersedes = sup.trim().to_string();
                }
                if let Some(a) = fm
                    .get("updated_by")
                    .or_else(|| fm.get("agent"))
                    .and_then(|v| v.as_str())
                {
                    if !a.trim().is_empty() {
                        agent = a.trim().to_string();
                    }
                }
                if let Some(seq) = fm.get("tags").and_then(|v| v.as_sequence()) {
                    for item in seq {
                        if let Some(s) = item.as_str() {
                            let clean = s.trim().to_string();
                            if !clean.is_empty() {
                                tags.push(clean);
                            }
                        }
                    }
                }
            } else if let Some(h1) = body_raw
                .lines()
                .find_map(|l| l.trim().strip_prefix("# ").map(|h| h.trim().to_string()))
            {
                if !h1.is_empty() {
                    title = h1;
                }
            }

            let norm_body = normalize_note_body_for_sync(&body_raw, &title);
            let body_hash = canonical_content_hash(&norm_body);
            notes.insert(
                rel,
                LocalSyncNote {
                    kind,
                    slug,
                    title,
                    body: norm_body,
                    tags,
                    confidence,
                    evidence,
                    supersedes,
                    agent,
                    body_hash,
                },
            );
        }
    }
    notes
}

/// Normalize Markdown returned by Cloud MCP (`kind:` -> `type:`, add `id`, `updated_at`, `machine`)
/// so local MemoryDeck Desktop, Obsidian, and iPhone `/app` render pulled cloud notes seamlessly.
pub fn format_pulled_cloud_markdown(rel_path: &str, raw_cloud_md: &str) -> (String, String) {
    let (fm_opt, body_raw) = parse_frontmatter(raw_cloud_md);
    let stem = Path::new(rel_path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "note".to_string());

    let mut title = stem.clone();
    let mut note_type = if rel_path.starts_with("06_sources/") {
        "source"
    } else if rel_path.starts_with("02_memory/decisions/") {
        "decision"
    } else if rel_path.starts_with("02_memory/lessons/") {
        "lesson"
    } else if rel_path.starts_with("05_journals/") {
        "journal"
    } else {
        "fact"
    }
    .to_string();
    let mut status = "active".to_string();
    let mut confidence = String::new();
    let mut evidence = String::new();
    let mut supersedes = String::new();
    let mut superseded_by = String::new();
    let mut agent = "cloud-mcp".to_string();
    let mut tags: Vec<String> = Vec::new();

    if let Some(fm) = fm_opt {
        if let Some(v) = fm.get("title").and_then(|v| v.as_str()) {
            if !v.trim().is_empty() {
                title = v.trim().to_string();
            }
        }
        if let Some(v) = fm
            .get("type")
            .or_else(|| fm.get("kind"))
            .and_then(|v| v.as_str())
        {
            if !v.trim().is_empty() {
                note_type = v.trim().to_string();
            }
        }
        if let Some(v) = fm.get("status").and_then(|v| v.as_str()) {
            if !v.trim().is_empty() {
                status = v.trim().to_string();
            }
        }
        if let Some(v) = fm.get("confidence").and_then(|v| v.as_str()) {
            let lc = v.trim().to_ascii_lowercase();
            if lc == "confirmed" || lc == "hypothesis" {
                confidence = lc;
            }
        }
        if let Some(v) = fm.get("evidence").and_then(|v| v.as_str()) {
            evidence = v.trim().to_string();
        }
        if let Some(v) = fm.get("supersedes").and_then(|v| v.as_str()) {
            supersedes = v.trim().to_string();
        }
        if let Some(v) = fm.get("superseded_by").and_then(|v| v.as_str()) {
            superseded_by = v.trim().to_string();
        }
        if let Some(v) = fm
            .get("agent")
            .or_else(|| fm.get("updated_by"))
            .and_then(|v| v.as_str())
        {
            if !v.trim().is_empty() {
                agent = v.trim().to_string();
            }
        }
        if let Some(seq) = fm.get("tags").and_then(|v| v.as_sequence()) {
            for item in seq {
                if let Some(s) = item.as_str() {
                    let clean = s.trim().to_string();
                    if !clean.is_empty() {
                        tags.push(clean);
                    }
                }
            }
        }
    }

    let norm_body = normalize_note_body_for_sync(&body_raw, &title);
    let body_hash = canonical_content_hash(&norm_body);
    let now = Local::now().to_rfc3339();
    let machine = detect_hostname();

    let mut lines = vec![
        "---".to_string(),
        format!("id: {}", serde_json::to_string(&stem).unwrap_or_default()),
        format!("title: {}", serde_json::to_string(&title).unwrap_or_default()),
        format!("type: {}", serde_json::to_string(&note_type).unwrap_or_default()),
        format!("status: {}", serde_json::to_string(&status).unwrap_or_default()),
        format!(
            "superseded_by: {}",
            serde_json::to_string(&superseded_by).unwrap_or_default()
        ),
    ];
    if !supersedes.is_empty() {
        lines.push(format!(
            "supersedes: {}",
            serde_json::to_string(&supersedes).unwrap_or_default()
        ));
    }
    if !confidence.is_empty() {
        lines.push(format!(
            "confidence: {}",
            serde_json::to_string(&confidence).unwrap_or_default()
        ));
    }
    if !evidence.is_empty() {
        lines.push(format!(
            "evidence: {}",
            serde_json::to_string(&evidence).unwrap_or_default()
        ));
    }
    lines.push(format!("updated_at: {}", serde_json::to_string(&now).unwrap_or_default()));
    lines.push(format!(
        "updated_by: {}",
        serde_json::to_string(&agent).unwrap_or_default()
    ));
    lines.push(format!(
        "machine: {}",
        serde_json::to_string(&machine).unwrap_or_default()
    ));
    if !tags.is_empty() {
        lines.push("tags:".to_string());
        for t in &tags {
            lines.push(format!("  - {}", serde_json::to_string(t).unwrap_or_default()));
        }
    }
    lines.push("---".to_string());
    lines.push(String::new());
    lines.push(format!("# {title}"));
    lines.push(String::new());
    lines.push(norm_body);
    lines.push(String::new());

    (lines.join("\n"), body_hash)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncDirection {
    NoOp,
    PushLocal,
    PullCloud,
    Conflict,
}

/// Pure 3-way reconciliation decision function (property-testable with zero I/O).
pub fn decide_three_way_action(
    local_hash: Option<&str>,
    cloud_hash: Option<&str>,
    prev_local_hash: Option<&str>,
    prev_cloud_hash: Option<&str>,
) -> SyncDirection {
    match (local_hash, cloud_hash) {
        (Some(_), None) => SyncDirection::PushLocal,
        (None, Some(_)) => SyncDirection::PullCloud,
        (None, None) => SyncDirection::NoOp,
        (Some(lh), Some(ch)) => {
            if lh == ch {
                return SyncDirection::NoOp;
            }
            match (prev_local_hash, prev_cloud_hash) {
                (Some(plh), Some(pch)) => {
                    let local_changed = lh != plh;
                    let cloud_changed = ch != pch;
                    match (local_changed, cloud_changed) {
                        (false, false) => SyncDirection::NoOp,
                        (true, false) => SyncDirection::PushLocal,
                        (false, true) => SyncDirection::PullCloud,
                        (true, true) => SyncDirection::Conflict,
                    }
                }
                _ => SyncDirection::Conflict,
            }
        }
    }
}

fn validate_safe_cloud_rel_path(vault: &Path, rel_path: &str) -> Result<PathBuf> {
    let clean = rel_path.trim().trim_start_matches("./");
    if clean.is_empty()
        || !clean.ends_with(".md")
        || clean.contains("..")
        || clean.contains('\\')
        || clean.contains('\0')
        || clean.starts_with("02_memory/templates/")
        || clean.contains("/templates/")
    {
        anyhow::bail!("Rejected unsafe cloud path '{rel_path}'");
    }
    for seg in clean.split('/') {
        if seg.is_empty() || seg.starts_with('.') {
            anyhow::bail!("Rejected hidden or empty path segment in '{rel_path}'");
        }
    }
    let allowed = clean.starts_with("02_memory/")
        || clean.starts_with("06_sources/")
        || clean.starts_with("05_journals/");
    if !allowed {
        anyhow::bail!("Cloud path '{clean}' outside synced folders");
    }
    crate::vault::safe_vault_join(vault, clean)
}

fn push_note_to_cloud(client: &mut CloudMcpClient, note: &LocalSyncNote) -> Result<()> {
    let mut args = json!({
        "kind": note.kind,
        "slug": note.slug,
        "title": note.title,
        "body": if note.body.trim().is_empty() { format!("# {}", note.title) } else { note.body.clone() },
        "agent": note.agent,
        "tags": note.tags,
    });
    if let Some(obj) = args.as_object_mut() {
        if !note.confidence.is_empty() {
            obj.insert("confidence".into(), json!(note.confidence));
        }
        if !note.evidence.is_empty() {
            obj.insert("evidence".into(), json!(note.evidence));
        }
        if !note.supersedes.is_empty() {
            obj.insert("supersedes".into(), json!(note.supersedes));
        }
    }
    let _ = client.call_tool_text("memorydeck_write", args)?;
    Ok(())
}

pub fn is_truncated_cloud_read(raw: &str) -> bool {
    raw.contains("\n... [truncated at ") && raw.trim_end().ends_with("chars]")
}

pub fn normalize_sync_key(rel_path: &str) -> String {
    rel_path.trim().replace('\\', "/").to_ascii_lowercase()
}

pub fn journal_stems_match(local_slug: &str, cloud_stem: &str) -> bool {
    let l = local_slug.trim().to_ascii_lowercase();
    let c = cloud_stem.trim().to_ascii_lowercase();
    !l.is_empty() && (c == l || c.ends_with(&format!("_{l}")) || l.ends_with(&format!("_{c}")))
}

/// Run idempotent two-way sync between local `~/agent_memory` Markdown and remote Cloud Run MCP.
pub fn sync_cloud_bidirectional(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
) -> Result<CloudSyncReport> {
    let Some(_guard) = try_acquire_sync_lock() else {
        let synced_at = Local::now().to_rfc3339();
        return Ok(CloudSyncReport {
            pushed: 0,
            pulled: 0,
            unchanged: 0,
            conflicts: 0,
            skipped: 0,
            errors: Vec::new(),
            summary: "sync already in progress".to_string(),
            synced_at,
        });
    };
    let res = sync_cloud_bidirectional_unlocked(vault, index_dir, ollama_url, embed_model);
    match &res {
        Ok(rep) => {
            let had_err = rep
                .errors
                .iter()
                .any(|e| is_transient_quota_or_server_error(e));
            record_cloud_sync_backoff(had_err);
        }
        Err(e) => {
            if is_transient_quota_or_server_error(&e.to_string()) {
                record_cloud_sync_backoff(true);
            }
        }
    }
    res
}

fn sync_cloud_bidirectional_unlocked(
    vault: &Path,
    index_dir: &Path,
    ollama_url: Option<&str>,
    embed_model: Option<&str>,
) -> Result<CloudSyncReport> {
    let mut creds = load_cloud_credentials();
    let url = normalize_cloud_mcp_url(&creds.url)?;
    if creds.token.trim().is_empty() {
        anyhow::bail!("No Cloud MCP Bearer token saved in ~/.memorydeck/cloud_mcp.json");
    }

    let mut client = CloudMcpClient::new(url, creds.token.clone());
    client.initialize()?;

    // Prefer compact JSON manifest (includes SHA-256 bodyHash so unchanged notes require ZERO reads);
    // gracefully fall back to plain-text `mode="list"` when connected to an older Cloud MCP server.
    let cloud_entries = match client.call_tool_text("memorydeck_find", json!({ "mode": "manifest" })) {
        Ok(raw) => match parse_cloud_manifest_output(&raw) {
            Some(parsed) => parsed,
            None => {
                let list_raw =
                    client.call_tool_text("memorydeck_find", json!({ "mode": "list" }))?;
                parse_cloud_list_output(&list_raw)
            }
        },
        Err(err) => {
            if is_transient_quota_or_server_error(&err.to_string()) {
                return Err(err);
            }
            let list_raw = client.call_tool_text("memorydeck_find", json!({ "mode": "list" }))?;
            parse_cloud_list_output(&list_raw)
        }
    };
    // Index case-insensitively because Cloud MCP lowercases slugs (e.g. ADR-000 -> adr-000)
    let cloud_by_key: HashMap<String, CloudListEntry> = cloud_entries
        .into_iter()
        .map(|e| (normalize_sync_key(&e.rel_path), e))
        .collect();

    let local_notes = scan_local_sync_notes(vault);
    let local_keys: HashSet<String> = local_notes.keys().map(|k| normalize_sync_key(k)).collect();
    let local_journal_slugs: Vec<String> = local_notes
        .values()
        .filter(|n| n.kind == "journal")
        .map(|n| n.slug.clone())
        .collect();

    let conn = open_cloud_sync_db(index_dir)?;
    let prev_state = load_sync_state(&conn);
    let mut backup = BackupSession::new("cloud_sync");

    let mut pushed = 0usize;
    let mut pulled = 0usize;
    let mut unchanged = 0usize;
    let mut conflicts = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();
    let mut handled_cloud_keys = HashSet::new();

    // Index cloud journals with their lowercase key + stem so cross-host journals never duplicate
    let cloud_journals: Vec<(String, String)> = cloud_by_key
        .iter()
        .filter(|(_, e)| e.rel_path.starts_with("05_journals/"))
        .filter_map(|(k, e)| {
            Path::new(&e.rel_path)
                .file_stem()
                .map(|s| (k.clone(), s.to_string_lossy().to_string()))
        })
        .collect();

    let mut aborted_by_quota = false;

    // 1. Reconcile all local notes (push new/local-edited, pull cloud-edited, preserve conflicts)
    for (rel_path, local) in &local_notes {
        if aborted_by_quota {
            break;
        }
        let key = normalize_sync_key(rel_path);

        if local.kind == "journal" {
            let matching_cloud_keys: Vec<String> = cloud_journals
                .iter()
                .filter(|(ck, cstem)| ck == &key || journal_stems_match(&local.slug, cstem))
                .map(|(ck, _)| ck.clone())
                .collect();

            if !matching_cloud_keys.is_empty() {
                unchanged += 1;
                for ck in matching_cloud_keys {
                    handled_cloud_keys.insert(ck);
                }
                continue;
            }
            if local.body.trim().is_empty() {
                skipped += 1;
                continue;
            }
            match push_note_to_cloud(&mut client, local) {
                Ok(()) => {
                    pushed += 1;
                    upsert_sync_state(&conn, &key, &local.body_hash, &local.body_hash);
                }
                Err(e) => {
                    let msg = format!("Push {rel_path}: {e}");
                    if is_transient_quota_or_server_error(&msg) {
                        aborted_by_quota = true;
                    }
                    errors.push(msg);
                }
            }
            continue;
        }

        if let Some(cloud_entry) = cloud_by_key.get(&key) {
            handled_cloud_keys.insert(key.clone());
            let prev = prev_state.get(&key).or_else(|| prev_state.get(rel_path));

            // O(0)-read fast path when Cloud MCP manifest supplied the canonical SHA-256 bodyHash
            if let Some(ref manifest_cloud_hash) = cloud_entry.body_hash {
                let fast_decision = decide_three_way_action(
                    Some(&local.body_hash),
                    Some(manifest_cloud_hash.as_str()),
                    prev.map(|p| p.local_hash.as_str()),
                    prev.map(|p| p.cloud_hash.as_str()),
                );
                match fast_decision {
                    SyncDirection::NoOp => {
                        unchanged += 1;
                        upsert_sync_state(&conn, &key, &local.body_hash, manifest_cloud_hash);
                        continue;
                    }
                    SyncDirection::PushLocal => {
                        match push_note_to_cloud(&mut client, local) {
                            Ok(()) => {
                                pushed += 1;
                                upsert_sync_state(&conn, &key, &local.body_hash, &local.body_hash);
                            }
                            Err(e) => {
                                let msg = format!("Push {rel_path}: {e}");
                                if is_transient_quota_or_server_error(&msg) {
                                    aborted_by_quota = true;
                                }
                                errors.push(msg);
                            }
                        }
                        continue;
                    }
                    SyncDirection::PullCloud | SyncDirection::Conflict => {
                        // Fall through to read the changed cloud note
                    }
                }
            }

            let cloud_raw = match client.call_tool_text(
                "memorydeck_read",
                json!({ "path": &cloud_entry.rel_path, "max_chars": 12000 }),
            ) {
                Ok(r) => r,
                Err(e) => {
                    let msg = format!("Read cloud {}: {e}", cloud_entry.rel_path);
                    if is_transient_quota_or_server_error(&msg) {
                        aborted_by_quota = true;
                    }
                    errors.push(msg);
                    continue;
                }
            };
            // Never overwrite or false-conflict a long local note against a truncated 12k cloud read
            if is_truncated_cloud_read(&cloud_raw) {
                unchanged += 1;
                continue;
            }
            let (formatted_local_md, cloud_hash) = format_pulled_cloud_markdown(rel_path, &cloud_raw);
            let decision = decide_three_way_action(
                Some(&local.body_hash),
                Some(&cloud_hash),
                prev.map(|p| p.local_hash.as_str()),
                prev.map(|p| p.cloud_hash.as_str()),
            );

            match decision {
                SyncDirection::NoOp => {
                    unchanged += 1;
                    upsert_sync_state(&conn, &key, &local.body_hash, &cloud_hash);
                }
                SyncDirection::PushLocal => match push_note_to_cloud(&mut client, local) {
                    Ok(()) => {
                        pushed += 1;
                        upsert_sync_state(&conn, &key, &local.body_hash, &local.body_hash);
                    }
                    Err(e) => {
                        let msg = format!("Push {rel_path}: {e}");
                        if is_transient_quota_or_server_error(&msg) {
                            aborted_by_quota = true;
                        }
                        errors.push(msg);
                    }
                },
                SyncDirection::PullCloud => match validate_safe_cloud_rel_path(vault, rel_path) {
                    Ok(target) => {
                        let _ = backup.backup_target(&target);
                        if let Err(e) = atomic_write_text(&target, &formatted_local_md) {
                            errors.push(format!("Pull write {rel_path}: {e}"));
                        } else {
                            pulled += 1;
                            upsert_sync_state(&conn, &key, &cloud_hash, &cloud_hash);
                        }
                    }
                    Err(e) => errors.push(e.to_string()),
                },
                SyncDirection::Conflict => {
                    // Never clobber either side: save sibling conflict copy locally for review
                    let stamp = Local::now().format("%Y%m%d-%H%M%S");
                    let conflict_rel = rel_path.replace(
                        ".md",
                        &format!(".sync-conflict-{stamp}-cloud.md"),
                    );
                    if let Ok(conflict_target) = validate_safe_cloud_rel_path(vault, &conflict_rel) {
                        if let Err(e) = atomic_write_text(&conflict_target, &formatted_local_md) {
                            errors.push(format!("Write conflict copy for {rel_path}: {e}"));
                        } else {
                            conflicts += 1;
                        }
                    }
                }
            }
        } else {
            // Local-only note -> push to Cloud MCP
            if local.body.trim().is_empty() {
                skipped += 1;
                continue;
            }
            match push_note_to_cloud(&mut client, local) {
                Ok(()) => {
                    pushed += 1;
                    upsert_sync_state(&conn, &key, &local.body_hash, &local.body_hash);
                }
                Err(e) => errors.push(format!("Push {rel_path}: {e}")),
            }
        }
    }

    // 2. Pull cloud-only notes down into local ~/agent_memory/ Markdown
    for (cloud_key, entry) in &cloud_by_key {
        if aborted_by_quota {
            break;
        }
        let rel_path = &entry.rel_path;
        if handled_cloud_keys.contains(cloud_key) || local_keys.contains(cloud_key) {
            continue;
        }
        // Extra guard: never pull a cloud journal that already matches a local journal stem
        if rel_path.starts_with("05_journals/") {
            let cstem = Path::new(rel_path)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            if local_journal_slugs
                .iter()
                .any(|ls| journal_stems_match(ls, &cstem))
            {
                continue;
            }
        }
        let target = match validate_safe_cloud_rel_path(vault, rel_path) {
            Ok(p) => p,
            Err(_) => {
                skipped += 1;
                continue;
            }
        };
        let cloud_raw = match client.call_tool_text(
            "memorydeck_read",
            json!({ "path": rel_path, "max_chars": 12000 }),
        ) {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("Read cloud-only {rel_path}: {e}");
                if is_transient_quota_or_server_error(&msg) {
                    aborted_by_quota = true;
                }
                errors.push(msg);
                continue;
            }
        };
        let (formatted_md, cloud_hash) = format_pulled_cloud_markdown(rel_path, &cloud_raw);
        if let Err(e) = atomic_write_text(&target, &formatted_md) {
            errors.push(format!("Pull write {rel_path}: {e}"));
        } else {
            pulled += 1;
            upsert_sync_state(&conn, cloud_key, &cloud_hash, &cloud_hash);
        }
    }

    if pulled > 0 || conflicts > 0 {
        mark_cloud_pull_now();
        let _ = index_vault_hybrid_if_changed(vault, index_dir, ollama_url, embed_model);
    }

    let synced_at = Local::now().to_rfc3339();
    let mut parts = Vec::new();
    if pushed > 0 {
        parts.push(format!("pushed {pushed}"));
    }
    if pulled > 0 {
        parts.push(format!("pulled {pulled}"));
    }
    if conflicts > 0 {
        parts.push(format!("{conflicts} conflict copy"));
    }
    if parts.is_empty() {
        parts.push(format!("up to date ({unchanged} notes)"));
    }
    let summary = parts.join(", ");

    creds.last_synced_at = synced_at.clone();
    creds.last_summary = summary.clone();
    let _ = save_cloud_credentials(&creds);

    Ok(CloudSyncReport {
        pushed,
        pulled,
        unchanged,
        conflicts,
        skipped,
        errors,
        summary,
        synced_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_three_way_sync_decision_invariants() {
        // Local-only -> Push; Cloud-only -> Pull
        assert_eq!(
            decide_three_way_action(Some("h1"), None, None, None),
            SyncDirection::PushLocal
        );
        assert_eq!(
            decide_three_way_action(None, Some("h1"), None, None),
            SyncDirection::PullCloud
        );
        // Identical content -> NoOp regardless of prior state
        assert_eq!(
            decide_three_way_action(Some("h1"), Some("h1"), None, None),
            SyncDirection::NoOp
        );
        // Only local changed -> Push
        assert_eq!(
            decide_three_way_action(Some("h2"), Some("h1"), Some("h1"), Some("h1")),
            SyncDirection::PushLocal
        );
        // Only cloud changed -> Pull
        assert_eq!(
            decide_three_way_action(Some("h1"), Some("h2"), Some("h1"), Some("h1")),
            SyncDirection::PullCloud
        );
        // Both sides diverged -> Conflict (never silent clobber!)
        assert_eq!(
            decide_three_way_action(Some("h2"), Some("h3"), Some("h1"), Some("h1")),
            SyncDirection::Conflict
        );
        // First-time sync with pre-existing differing content on both sides -> Conflict
        assert_eq!(
            decide_three_way_action(Some("h1"), Some("h2"), None, None),
            SyncDirection::Conflict
        );
    }

    #[test]
    fn test_parse_cloud_list_and_markdown_roundtrip() {
        let raw = "02_memory/facts/rust-stack.md [fact|active|✓] Rust Stack\n06_sources/attention.md [source|active] Attention Paper\n";
        let entries = parse_cloud_list_output(raw);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].rel_path, "02_memory/facts/rust-stack.md");
        assert_eq!(entries[0].kind, "fact");
        assert_eq!(entries[1].rel_path, "06_sources/attention.md");

        let cloud_md = "---\ntitle: \"Rust Stack\"\nkind: fact\nstatus: active\nconfidence: confirmed\nagent: codex\ntags: [\"rust\", \"mcp\"]\nevidence: \"cargo test\"\n---\n\n# Rust Stack\n\nUses rusqlite FTS5.\n";
        let (formatted, hash1) = format_pulled_cloud_markdown("02_memory/facts/rust-stack.md", cloud_md);
        assert!(formatted.contains("type: \"fact\""));
        assert!(formatted.contains("confidence: \"confirmed\""));
        assert!(formatted.contains("Uses rusqlite FTS5."));

        // Re-parsing the formatted local Markdown must produce the EXACT same normalized body hash (idempotent!)
        let (_, body2) = parse_frontmatter(&formatted);
        let norm2 = normalize_note_body_for_sync(&body2, "Rust Stack");
        assert_eq!(canonical_content_hash(&norm2), hash1);
    }

    #[test]
    fn test_normalize_cloud_url_and_token_masking() {
        assert_eq!(
            normalize_cloud_mcp_url("https://example.run.app").unwrap(),
            "https://example.run.app/mcp"
        );
        assert_eq!(
            normalize_cloud_mcp_url("https://example.run.app/mcp/").unwrap(),
            "https://example.run.app/mcp"
        );
        assert!(normalize_cloud_mcp_url("http://insecure.example.com/mcp").is_err());
        assert!(normalize_cloud_mcp_url("http://127.0.0.1:7842/mcp").is_ok());

        let masked = mask_token("tok_example_12345678909999");
        assert_eq!(masked, "tok_exam…9999");
        assert!(!masked.contains("1234567890"));

        // Case-insensitive ADR matching & cross-host journal dedup + truncation guard
        assert_eq!(
            normalize_sync_key("02_memory/decisions/ADR-001-memorydeck-architecture.md"),
            normalize_sync_key("02_memory/decisions/adr-001-memorydeck-architecture.md")
        );
        assert!(journal_stems_match(
            "2026_12_24_ingest_nber_w34054",
            "2026_12_28_2026_12_24_ingest_nber_w34054"
        ));
        assert!(!journal_stems_match("2026_12_24_a", "2026_12_24_b"));
        assert!(is_truncated_cloud_read("abc\n... [truncated at 12000 chars]"));
        assert!(!is_truncated_cloud_read("abc\nnormal note body"));
    }

    #[test]
    fn test_sync_lock_and_recent_pull_echo_suppression() {
        let g1 = try_acquire_sync_lock();
        assert!(g1.is_some());
        // Second acquisition must fail while first guard is alive
        assert!(try_acquire_sync_lock().is_none());
        drop(g1);
        // After drop, acquisition succeeds again
        let g2 = try_acquire_sync_lock();
        assert!(g2.is_some());
        drop(g2);

        mark_cloud_pull_now();
        assert!(was_recent_cloud_pull(5_000));
    }

    #[test]
    fn test_parse_cloud_manifest_and_quota_error_detection() {
        let sample_hash = canonical_content_hash("Uses rusqlite FTS5.");
        let manifest_json = serde_json::to_string(&json!([
            {
                "relPath": "02_memory/facts/rust-stack.md",
                "kind": "fact",
                "status": "active",
                "title": "Rust Stack",
                "updatedAtMs": 1798600000000_i64,
                "bodyHash": sample_hash
            }
        ]))
        .unwrap();
        let parsed = parse_cloud_manifest_output(&manifest_json).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].rel_path, "02_memory/facts/rust-stack.md");
        assert_eq!(parsed[0].body_hash.as_deref(), Some(sample_hash.as_str()));
        assert_eq!(parsed[0].updated_at_ms, Some(1798600000000));

        // Legacy plain-text list returns None so caller falls back cleanly
        assert!(parse_cloud_manifest_output("02_memory/facts/a.md [fact|active] A").is_none());

        assert!(is_transient_quota_or_server_error("Cloud MCP returned HTTP 500"));
        assert!(is_transient_quota_or_server_error("Cloud MCP returned HTTP 429: Quota exceeded"));
        assert!(!is_transient_quota_or_server_error("Note not found"));
    }
}
