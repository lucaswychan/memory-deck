//! Secure 10-second Direct Mac Tunnel manager (Cloudflare Named Tunnel + Tailscale Funnel).
//!
//! Security invariants:
//! - `memorydeck-mcp --http` binds strictly to `127.0.0.1:7842` (zero open inbound ports).
//! - Cloudflare Tunnel Token is persisted ONLY in `~/.memorydeck/cloudflared_token` (0600)
//!   and passed via `--token-file` (never in LaunchAgent argv / `ps aux` / logs / frontend JSON).
//! - Runs strictly as a non-root macOS user LaunchAgent with `--post-quantum` and `--no-autoupdate`.
//! - Host header allowlist (`~/.memorydeck/tunnel.json`) locks remote requests strictly to the
//!   configured public hostname (blocking Host header injection & DNS rebinding).

use anyhow::{Context, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use crate::config::{
    default_index_dir, ensure_private_dir, home_dir, resolve_binary_abs, set_private_file_mode,
    state_dir,
};
use crate::local_http;
use crate::mobile_vault::atomic_write_text;
use crate::oauth::base64_decode;

pub const HTTP_MCP_LABEL: &str = "dev.memorydeck.http-mcp";
pub const CF_NAMED_TUNNEL_LABEL: &str = "dev.memorydeck.cloudflare-named-tunnel";
pub const HTTP_MCP_PORT: u16 = 7842;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct DirectTunnelConfig {
    /// `"none"` | `"cloudflare_named"` | `"tailscale_funnel"`
    #[serde(default)]
    pub provider: String,
    /// Validated public domain hostname, e.g. `"mcp.example.com"` or `"mac.tailnet.ts.net"`
    #[serde(default)]
    pub hostname: String,
    /// `"token"` | `"credentials"` | `"funnel"`
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub tunnel_name: String,
    #[serde(default)]
    pub configured_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectTunnelStatus {
    pub provider: String,
    pub hostname: Option<String>,
    pub mcp_url: Option<String>,
    pub mobile_app_url: Option<String>,
    pub running: bool,
    pub http_mcp_running: bool,
    pub host_locked: bool,
    pub live_verified: bool,
    pub cloudflared_installed: bool,
    pub tailscale_installed: bool,
    pub tailscale_running: bool,
    pub tailscale_dns_name: Option<String>,
    pub security_posture: Vec<String>,
    pub message: Option<String>,
}

pub fn tunnel_config_path() -> PathBuf {
    state_dir().join("tunnel.json")
}

pub fn cloudflared_token_path() -> PathBuf {
    state_dir().join("cloudflared_token")
}

pub fn cloudflared_yaml_path() -> PathBuf {
    state_dir().join("cloudflared.yml")
}

fn launch_agents_dir() -> PathBuf {
    home_dir().join("Library/LaunchAgents")
}

pub fn load_tunnel_config() -> DirectTunnelConfig {
    let path = tunnel_config_path();
    fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<DirectTunnelConfig>(&raw).ok())
        .filter(|cfg| !cfg.provider.is_empty())
        .unwrap_or_else(|| DirectTunnelConfig {
            provider: "none".to_string(),
            ..Default::default()
        })
}

pub fn save_tunnel_config(cfg: &DirectTunnelConfig) -> Result<()> {
    let path = tunnel_config_path();
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let body = serde_json::to_string_pretty(cfg)?;
    atomic_write_text(&path, &body)?;
    set_private_file_mode(&path);
    Ok(())
}

/// Returns the configured allowed public hostnames for `memorydeck-mcp --http` Host-header locking.
pub fn load_allowed_hosts() -> Vec<String> {
    let cfg = load_tunnel_config();
    if matches!(cfg.provider.as_str(), "cloudflare_named" | "tailscale_funnel") {
        if let Ok(h) = validate_public_hostname(&cfg.hostname) {
            return vec![h];
        }
    }
    Vec::new()
}

/// Strictly validate a public DNS hostname (RFC 1123).
/// Accepts optional `https://` prefix or trailing `/mcp` convenience suffix and strips them cleanly,
/// rejecting paths, ports, credentials, IP literals, loopback/local TLDs, and control/shell chars.
pub fn validate_public_hostname(raw: &str) -> Result<String> {
    let mut s = raw.trim().to_ascii_lowercase();
    if let Some(rest) = s.strip_prefix("https://") {
        s = rest.to_string();
    } else if s.starts_with("http://") {
        anyhow::bail!("Direct tunnels require HTTPS; enter only the hostname (e.g. mcp.example.com)");
    }
    if let Some(stripped) = s.strip_suffix("/mcp") {
        s = stripped.to_string();
    }
    while s.ends_with('/') || s.ends_with('.') {
        s.pop();
    }
    if s.is_empty() || s.len() > 253 {
        anyhow::bail!("Invalid hostname length");
    }
    if s.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || matches!(
                c,
                '/' | '\\' | ':' | '@' | '?' | '#' | '&' | ';' | '$' | '`' | '"' | '\'' | '<' | '>' | '|' | '*'
            )
    }) {
        anyhow::bail!("Hostname contains disallowed characters");
    }
    if s.parse::<IpAddr>().is_ok() {
        anyhow::bail!("Enter a DNS hostname rather than an IP address");
    }
    if !s.contains('.') {
        anyhow::bail!("Hostname must be a full domain (e.g. mcp.example.com)");
    }
    if s == "localhost"
        || s.ends_with(".localhost")
        || s.ends_with(".local")
        || s.ends_with(".internal")
        || s.ends_with(".trycloudflare.com")
    {
        anyhow::bail!("Use a permanent public domain (not localhost, .local, or temporary trycloudflare.com)");
    }
    for label in s.split('.') {
        if label.is_empty() || label.len() > 63 {
            anyhow::bail!("Invalid DNS label in hostname");
        }
        if label.starts_with('-') || label.ends_with('-') {
            anyhow::bail!("DNS labels cannot start or end with a hyphen");
        }
        if !label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            anyhow::bail!("DNS labels may only contain letters, digits, and hyphens");
        }
    }
    Ok(s)
}

/// Validate a Cloudflare Remotely Managed Tunnel Token (`eyJ...` base64 JSON containing `{a, t, s}`).
/// Never includes the token value in any error string.
pub fn validate_cloudflare_tunnel_token(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.len() < 32 || trimmed.len() > 2048 {
        anyhow::bail!("Cloudflare Tunnel Token has an invalid length");
    }
    if trimmed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || !c.is_ascii())
    {
        anyhow::bail!("Cloudflare Tunnel Token contains invalid whitespace or non-ASCII characters");
    }
    let decoded = base64_decode(trimmed)
        .ok_or_else(|| anyhow::anyhow!("Cloudflare Tunnel Token is not valid base64"))?;
    let parsed: Value = serde_json::from_str(&decoded)
        .map_err(|_| anyhow::anyhow!("Cloudflare Tunnel Token payload is not valid JSON"))?;
    let has_a = parsed
        .get("a")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_t = parsed
        .get("t")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_s = parsed
        .get("s")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if !has_a || !has_t || !has_s {
        anyhow::bail!(
            "Cloudflare Tunnel Token is missing required tunnel credentials (copy the token from Cloudflare Zero Trust → Tunnels)"
        );
    }
    Ok(trimmed.to_string())
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn build_cloudflare_token_plist(
    cloudflared_bin: &Path,
    token_file: &Path,
    log_dir: &Path,
) -> String {
    let bin = xml_escape(&cloudflared_bin.to_string_lossy());
    let tok = xml_escape(&token_file.to_string_lossy());
    let out_log = xml_escape(&log_dir.join("cloudflared-named.out.log").to_string_lossy());
    let err_log = xml_escape(&log_dir.join("cloudflared-named.err.log").to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{CF_NAMED_TUNNEL_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{bin}</string>
    <string>tunnel</string>
    <string>--no-autoupdate</string>
    <string>--post-quantum</string>
    <string>--grace-period</string>
    <string>2s</string>
    <string>run</string>
    <string>--token-file</string>
    <string>{tok}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>{out_log}</string>
  <key>StandardErrorPath</key>
  <string>{err_log}</string>
</dict>
</plist>
"#
    )
}

pub fn build_cloudflare_config_yaml(tunnel_id: &str, creds_file: &Path, hostname: &str) -> String {
    let quoted_creds =
        serde_json::to_string(&creds_file.to_string_lossy().to_string()).unwrap_or_default();
    format!(
        "tunnel: {tunnel_id}\ncredentials-file: {quoted_creds}\ningress:\n  - hostname: {hostname}\n    service: http://127.0.0.1:{HTTP_MCP_PORT}\n    originRequest:\n      keepAliveConnections: 32\n      keepAliveTimeout: 90s\n      noHappyEyeballs: true\n  - service: http_status:404\n"
    )
}

pub fn build_cloudflare_config_plist(
    cloudflared_bin: &Path,
    config_yaml: &Path,
    log_dir: &Path,
) -> String {
    let bin = xml_escape(&cloudflared_bin.to_string_lossy());
    let cfg = xml_escape(&config_yaml.to_string_lossy());
    let out_log = xml_escape(&log_dir.join("cloudflared-named.out.log").to_string_lossy());
    let err_log = xml_escape(&log_dir.join("cloudflared-named.err.log").to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{CF_NAMED_TUNNEL_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{bin}</string>
    <string>tunnel</string>
    <string>--no-autoupdate</string>
    <string>--post-quantum</string>
    <string>--grace-period</string>
    <string>2s</string>
    <string>--config</string>
    <string>{cfg}</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>{out_log}</string>
  <key>StandardErrorPath</key>
  <string>{err_log}</string>
</dict>
</plist>
"#
    )
}

pub fn build_http_mcp_plist(
    mcp_bin: &Path,
    vault_path: &Path,
    index_dir: &Path,
    allowed_host: Option<&str>,
    log_dir: &Path,
) -> String {
    let bin = xml_escape(&mcp_bin.to_string_lossy());
    let vault = xml_escape(&vault_path.to_string_lossy());
    let idx = xml_escape(&index_dir.to_string_lossy());
    let out_log = xml_escape(&log_dir.join("http-mcp.out.log").to_string_lossy());
    let err_log = xml_escape(&log_dir.join("http-mcp.err.log").to_string_lossy());
    let host_args = match allowed_host.map(str::trim).filter(|s| !s.is_empty()) {
        Some(h) => format!(
            "\n    <string>--allowed-host</string>\n    <string>{}</string>",
            xml_escape(h)
        ),
        None => String::new(),
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{HTTP_MCP_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{bin}</string>
    <string>--http</string>
    <string>--port</string>
    <string>{HTTP_MCP_PORT}</string>
    <string>--dir</string>
    <string>{vault}</string>
    <string>--index-dir</string>
    <string>{idx}</string>{host_args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>{out_log}</string>
  <key>StandardErrorPath</key>
  <string>{err_log}</string>
</dict>
</plist>
"#
    )
}

pub fn resolve_cloudflared_bin() -> Option<PathBuf> {
    resolve_binary_abs("cloudflared").map(PathBuf::from)
}

pub fn resolve_tailscale_bin() -> Option<PathBuf> {
    if let Some(p) = resolve_binary_abs("tailscale") {
        return Some(PathBuf::from(p));
    }
    let app_bin = PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    if app_bin.is_file() {
        return Some(app_bin);
    }
    None
}

fn current_uid() -> String {
    Command::new("/usr/bin/id")
        .arg("-u")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "501".to_string())
}

fn reload_launch_agent(label: &str, plist_path: &Path) -> Result<()> {
    let uid = current_uid();
    let domain = format!("gui/{uid}");
    let target = format!("{domain}/{label}");
    let _ = Command::new("/bin/launchctl")
        .args(["bootout", &target])
        .output();

    // Retry bootstrap briefly while previous process finishes graceful shutdown
    let mut last_err = String::new();
    for attempt in 0..4 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(250));
        }
        let out = Command::new("/bin/launchctl")
            .args(["bootstrap", &domain, &plist_path.to_string_lossy()])
            .output()
            .context("Failed to execute launchctl bootstrap")?;
        if out.status.success() {
            return Ok(());
        }
        let kick = Command::new("/bin/launchctl")
            .args(["kickstart", "-k", &target])
            .output();
        if let Ok(k) = kick {
            if k.status.success() {
                return Ok(());
            }
            last_err = format!(
                "{} / {}",
                String::from_utf8_lossy(&out.stderr).trim(),
                String::from_utf8_lossy(&k.stderr).trim()
            );
        } else {
            last_err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        }
    }
    anyhow::bail!("Failed to start macOS LaunchAgent {label}: {last_err}")
}

fn stop_launch_agent(label: &str, plist_path: &Path) {
    let uid = current_uid();
    let target = format!("gui/{uid}/{label}");
    let _ = Command::new("/bin/launchctl")
        .args(["bootout", &target])
        .output();
    let _ = fs::remove_file(plist_path);
}

fn is_legacy_quick_tunnel_running() -> bool {
    Command::new("/usr/bin/pgrep")
        .args(["-f", "cloudflared.*--url.*7842"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Stop ALL permanent direct tunnel daemons (both Cloudflare Named and Tailscale Funnel)
/// so switching providers or disconnecting can NEVER leave an orphaned public tunnel open.
fn stop_all_direct_tunnel_daemons(prev: &DirectTunnelConfig) {
    let cf_plist = launch_agents_dir().join(format!("{CF_NAMED_TUNNEL_LABEL}.plist"));
    if prev.provider == "cloudflare_named" || cf_plist.exists() || is_cf_named_tunnel_running() {
        stop_launch_agent(CF_NAMED_TUNNEL_LABEL, &cf_plist);
    }
    let _ = fs::remove_file(cloudflared_token_path());
    let _ = fs::remove_file(cloudflared_yaml_path());

    let ts = probe_tailscale();
    if prev.provider == "tailscale_funnel" || ts.funnel_active_7842 {
        if let Some(ts_bin) = resolve_tailscale_bin() {
            let _ = Command::new(&ts_bin)
                .args(["funnel", "--https=443", "off"])
                .output();
        }
    }
}

fn resolve_http_mcp_binary() -> PathBuf {
    crate::mcp::resolve_builtin_mcp_binary(None)
        .unwrap_or_else(|| PathBuf::from("/Applications/MemoryDeck.app/Contents/MacOS/memorydeck-mcp"))
}

/// Ensure `~/.memorydeck/http_mcp_token` (0600) exists and `dev.memorydeck.http-mcp` LaunchAgent is live.
pub fn ensure_http_mcp_running(vault_path: &Path, allowed_host: Option<&str>) -> Result<()> {
    let st_dir = state_dir();
    ensure_private_dir(&st_dir)?;
    let log_dir = st_dir.join("logs");
    ensure_private_dir(&log_dir)?;

    let token_path = st_dir.join("http_mcp_token");
    if !token_path.is_file()
        || fs::read_to_string(&token_path)
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
    {
        let generated = crate::oauth::random_hex(24);
        atomic_write_text(&token_path, &format!("{generated}\n"))?;
    }
    set_private_file_mode(&token_path);

    let plist_dir = launch_agents_dir();
    fs::create_dir_all(&plist_dir)?;
    let plist_path = plist_dir.join(format!("{HTTP_MCP_LABEL}.plist"));
    let plist_xml = build_http_mcp_plist(
        &resolve_http_mcp_binary(),
        vault_path,
        &default_index_dir(),
        allowed_host,
        &log_dir,
    );
    atomic_write_text(&plist_path, &plist_xml)?;
    set_private_file_mode(&plist_path);
    reload_launch_agent(HTTP_MCP_LABEL, &plist_path)?;
    Ok(())
}

/// Probe `https://<hostname>/health` via macOS `/usr/bin/curl` (strictly HTTPS only).
pub fn verify_public_https_health(hostname: &str, attempts: usize) -> bool {
    let Ok(clean) = validate_public_hostname(hostname) else {
        return false;
    };
    let url = format!("https://{clean}/health");
    for i in 0..attempts.max(1) {
        if i > 0 {
            std::thread::sleep(Duration::from_millis(1200));
        }
        let ok = Command::new("/usr/bin/curl")
            .args(["--proto", "=https", "-fsS", "-m", "4", &url])
            .output()
            .map(|o| {
                o.status.success() && {
                    let s = String::from_utf8_lossy(&o.stdout);
                    s.contains("\"ok\"")
                }
            })
            .unwrap_or(false);
        if ok {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone, Default)]
pub struct TailscaleProbe {
    pub installed: bool,
    pub running: bool,
    pub dns_name: Option<String>,
    pub funnel_active_7842: bool,
}

pub fn probe_tailscale() -> TailscaleProbe {
    let Some(bin) = resolve_tailscale_bin() else {
        return TailscaleProbe::default();
    };
    let mut out = TailscaleProbe {
        installed: true,
        ..Default::default()
    };
    if let Ok(res) = Command::new(&bin).args(["status", "--json"]).output() {
        if let Ok(v) = serde_json::from_slice::<Value>(&res.stdout) {
            let state = v
                .get("BackendState")
                .and_then(|s| s.as_str())
                .unwrap_or("");
            out.running = state == "Running";
            if let Some(raw_dns) = v
                .get("Self")
                .and_then(|s| s.get("DNSName"))
                .and_then(|s| s.as_str())
            {
                let trimmed = raw_dns.trim().trim_end_matches('.').to_ascii_lowercase();
                if !trimmed.is_empty() {
                    out.dns_name = Some(trimmed);
                }
            }
        }
    }
    if out.running {
        if let Ok(res) = Command::new(&bin).args(["funnel", "status", "--json"]).output() {
            if let Ok(v) = serde_json::from_slice::<Value>(&res.stdout) {
                let funnel_enabled_443 = v
                    .get("AllowFunnel")
                    .and_then(|m| m.as_object())
                    .map(|obj| {
                        obj.iter()
                            .any(|(hostport, enabled)| hostport.ends_with(":443") && enabled.as_bool() == Some(true))
                    })
                    .unwrap_or(false);
                let proxies_7842 = v
                    .get("Web")
                    .and_then(|m| m.as_object())
                    .map(|obj| {
                        obj.iter().any(|(hostport, cfg)| {
                            hostport.ends_with(":443")
                                && cfg
                                    .get("Handlers")
                                    .and_then(|h| h.as_object())
                                    .map(|hs| {
                                        hs.values().any(|h| {
                                            h.get("Proxy")
                                                .and_then(|p| p.as_str())
                                                .map(|p| {
                                                    p.contains("127.0.0.1:7842")
                                                        || p.contains("localhost:7842")
                                                })
                                                .unwrap_or(false)
                                        })
                                    })
                                    .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false);
                out.funnel_active_7842 = funnel_enabled_443 && proxies_7842;
            }
        }
    }
    out
}

fn is_cf_named_tunnel_running() -> bool {
    Command::new("/usr/bin/pgrep")
        .args(["-f", "cloudflared.*(cloudflared_token|cloudflared\\.yml)"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn probe_direct_tunnel_status() -> DirectTunnelStatus {
    let cfg = load_tunnel_config();
    let ts = probe_tailscale();
    let cf_installed = resolve_cloudflared_bin().is_some();

    let http_mcp_running = local_http::get_json(
        &format!("http://127.0.0.1:{HTTP_MCP_PORT}/health"),
        &[],
        Duration::from_millis(300),
        true,
    )
    .map(|r| r.is_success())
    .unwrap_or(false);

    let (provider, hostname, running, host_locked) = match cfg.provider.as_str() {
        "cloudflare_named" if !cfg.hostname.is_empty() => (
            "cloudflare_named".to_string(),
            Some(cfg.hostname.clone()),
            is_cf_named_tunnel_running(),
            true,
        ),
        "tailscale_funnel" if !cfg.hostname.is_empty() => (
            "tailscale_funnel".to_string(),
            Some(cfg.hostname.clone()),
            ts.funnel_active_7842,
            true,
        ),
        _ => {
            if ts.funnel_active_7842 {
                (
                    "tailscale_funnel".to_string(),
                    ts.dns_name.clone(),
                    true,
                    false,
                )
            } else {
                ("none".to_string(), None, false, false)
            }
        }
    };

    let mcp_url = hostname.as_ref().map(|h| format!("https://{h}/mcp"));
    let mobile_app_url = hostname.as_ref().map(|h| format!("https://{h}/app"));

    let mut security_posture = vec![
        "Loopback 127.0.0.1 only (zero open inbound ports)".to_string(),
        "OAuth 2.1 PKCE S256 + Bearer header only".to_string(),
        "Markdown jail inside ~/agent_memory (zero shell access)".to_string(),
    ];
    if host_locked {
        security_posture.push("Strict Host header allowlist locked".to_string());
    }
    if provider == "cloudflare_named" {
        security_posture.push("Post-quantum edge TLS + 0600 token file (hidden from ps)".to_string());
    } else if provider == "tailscale_funnel" {
        security_posture.push("Automatic Let's Encrypt TLS via Tailscale Funnel".to_string());
    }

    DirectTunnelStatus {
        provider,
        hostname,
        mcp_url,
        mobile_app_url,
        running,
        http_mcp_running,
        host_locked,
        live_verified: running && http_mcp_running,
        cloudflared_installed: cf_installed,
        tailscale_installed: ts.installed,
        tailscale_running: ts.running,
        tailscale_dns_name: ts.dns_name,
        security_posture,
        message: None,
    }
}

/// 10-second Cloudflare Named Tunnel setup using a Remotely Managed Tunnel Token (`eyJ...`).
/// Zero root privileges, token kept strictly in `0600` file (`--token-file`), Host locked to hostname.
pub fn setup_cloudflare_named_tunnel(
    vault_path: &Path,
    raw_hostname: &str,
    raw_token: &str,
) -> Result<DirectTunnelStatus> {
    let cf_bin = resolve_cloudflared_bin().ok_or_else(|| {
        anyhow::anyhow!("cloudflared is not installed. Run `brew install cloudflared` first.")
    })?;
    let hostname = validate_public_hostname(raw_hostname)?;
    let token = validate_cloudflare_tunnel_token(raw_token)?;

    let prev = load_tunnel_config();
    stop_all_direct_tunnel_daemons(&prev);

    let st_dir = state_dir();
    ensure_private_dir(&st_dir)?;
    let log_dir = st_dir.join("logs");
    ensure_private_dir(&log_dir)?;

    let token_path = cloudflared_token_path();
    atomic_write_text(&token_path, &token)?;
    set_private_file_mode(&token_path);

    let cfg = DirectTunnelConfig {
        provider: "cloudflare_named".to_string(),
        hostname: hostname.clone(),
        mode: "token".to_string(),
        tunnel_name: format!("memorydeck-{hostname}"),
        configured_at: Local::now().to_rfc3339(),
    };
    save_tunnel_config(&cfg)?;

    ensure_http_mcp_running(vault_path, Some(&hostname))?;

    let plist_dir = launch_agents_dir();
    fs::create_dir_all(&plist_dir)?;
    let plist_path = plist_dir.join(format!("{CF_NAMED_TUNNEL_LABEL}.plist"));
    let plist_xml = build_cloudflare_token_plist(&cf_bin, &token_path, &log_dir);
    atomic_write_text(&plist_path, &plist_xml)?;
    set_private_file_mode(&plist_path);
    reload_launch_agent(CF_NAMED_TUNNEL_LABEL, &plist_path)?;

    let live_verified = verify_public_https_health(&hostname, 5);
    let mut status = probe_direct_tunnel_status();
    status.live_verified = live_verified;
    status.message = Some(if live_verified {
        format!("Cloudflare Named Tunnel live at https://{hostname}/mcp")
    } else {
        format!(
            "Tunnel started! Make sure Cloudflare Zero Trust → Tunnels → Public Hostname maps {hostname} to http://127.0.0.1:{HTTP_MCP_PORT}."
        )
    });
    Ok(status)
}

/// Guided Cloudflare Named Tunnel CLI setup (`cloudflared tunnel login` → create → DNS → ingress YAML).
pub fn setup_cloudflare_guided_cli(vault_path: &Path, raw_hostname: &str) -> Result<DirectTunnelStatus> {
    let cf_bin = resolve_cloudflared_bin().ok_or_else(|| {
        anyhow::anyhow!("cloudflared is not installed. Run `brew install cloudflared` first.")
    })?;
    let hostname = validate_public_hostname(raw_hostname)?;

    let cert_path = home_dir().join(".cloudflared/cert.pem");
    if !cert_path.is_file() {
        let login = Command::new(&cf_bin)
            .args(["tunnel", "login"])
            .status()
            .context("Failed to launch cloudflared tunnel login")?;
        if !login.success() || !cert_path.is_file() {
            anyhow::bail!("Cloudflare login did not complete.");
        }
    }

    let tunnel_name = format!(
        "memorydeck-{}",
        hostname
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .take(32)
            .collect::<String>()
            .trim_matches('-')
    );

    let create_out = Command::new(&cf_bin)
        .args(["tunnel", "create", &tunnel_name])
        .output()
        .context("Failed to run cloudflared tunnel create")?;
    let list_out = Command::new(&cf_bin)
        .args(["tunnel", "list", "--output", "json"])
        .output()
        .context("Failed to list Cloudflare tunnels")?;
    let tunnels: Value = serde_json::from_slice(&list_out.stdout).unwrap_or(Value::Null);
    let tunnel_id = tunnels
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .find(|t| {
                    let is_deleted = t
                        .get("deleted_at")
                        .and_then(|d| d.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    !is_deleted
                        && t.get("name").and_then(|n| n.as_str()) == Some(tunnel_name.as_str())
                })
                .and_then(|t| t.get("id").and_then(|i| i.as_str()))
                .filter(|id| {
                    !id.is_empty()
                        && id.len() <= 64
                        && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                })
                .map(|s| s.to_string())
        })
        .ok_or_else(|| {
            anyhow::anyhow!(
                "Could not locate created Cloudflare tunnel '{}': {}",
                tunnel_name,
                String::from_utf8_lossy(&create_out.stderr).trim()
            )
        })?;

    let prev = load_tunnel_config();
    stop_all_direct_tunnel_daemons(&prev);

    let dns_out = Command::new(&cf_bin)
        .args(["tunnel", "route", "dns", "--overwrite-dns", &tunnel_id, &hostname])
        .output()
        .context("Failed to create DNS CNAME route")?;
    if !dns_out.status.success() {
        anyhow::bail!(
            "Failed to route DNS for {hostname}: {}",
            String::from_utf8_lossy(&dns_out.stderr).trim()
        );
    }

    let creds_file = home_dir().join(format!(".cloudflared/{tunnel_id}.json"));
    if !creds_file.is_file() {
        anyhow::bail!("Expected Cloudflare tunnel credentials at {}", creds_file.display());
    }
    set_private_file_mode(&creds_file);

    let st_dir = state_dir();
    ensure_private_dir(&st_dir)?;
    let log_dir = st_dir.join("logs");
    ensure_private_dir(&log_dir)?;

    let yaml_path = cloudflared_yaml_path();
    let yaml_body = build_cloudflare_config_yaml(&tunnel_id, &creds_file, &hostname);
    atomic_write_text(&yaml_path, &yaml_body)?;
    set_private_file_mode(&yaml_path);

    let cfg = DirectTunnelConfig {
        provider: "cloudflare_named".to_string(),
        hostname: hostname.clone(),
        mode: "credentials".to_string(),
        tunnel_name,
        configured_at: Local::now().to_rfc3339(),
    };
    save_tunnel_config(&cfg)?;

    ensure_http_mcp_running(vault_path, Some(&hostname))?;

    let plist_dir = launch_agents_dir();
    fs::create_dir_all(&plist_dir)?;
    let plist_path = plist_dir.join(format!("{CF_NAMED_TUNNEL_LABEL}.plist"));
    let plist_xml = build_cloudflare_config_plist(&cf_bin, &yaml_path, &log_dir);
    atomic_write_text(&plist_path, &plist_xml)?;
    set_private_file_mode(&plist_path);
    reload_launch_agent(CF_NAMED_TUNNEL_LABEL, &plist_path)?;

    let live_verified = verify_public_https_health(&hostname, 5);
    let mut status = probe_direct_tunnel_status();
    status.live_verified = live_verified;
    status.message = Some(if live_verified {
        format!("Cloudflare Named Tunnel live at https://{hostname}/mcp")
    } else {
        format!("Tunnel created and DNS routed for {hostname}; DNS may take up to 30 seconds to propagate.")
    });
    Ok(status)
}

/// 10-second free domainless permanent HTTPS tunnel via Tailscale Funnel (`https://<mac>.<tailnet>.ts.net`).
pub fn setup_tailscale_funnel(vault_path: &Path) -> Result<DirectTunnelStatus> {
    let ts_bin = resolve_tailscale_bin().ok_or_else(|| {
        anyhow::anyhow!("Tailscale is not installed. Install Tailscale for macOS first (free plan works).")
    })?;
    let probe = probe_tailscale();
    if !probe.running {
        anyhow::bail!(
            "Tailscale is installed but not connected. Open Tailscale in your macOS menu bar, click Connect, then try again."
        );
    }
    let raw_dns = probe.dns_name.ok_or_else(|| {
        anyhow::anyhow!("Could not read Tailscale MagicDNS hostname from `tailscale status --json`.")
    })?;
    let hostname = validate_public_hostname(&raw_dns)?;
    let prev = load_tunnel_config();
    stop_all_direct_tunnel_daemons(&prev);

    let cfg = DirectTunnelConfig {
        provider: "tailscale_funnel".to_string(),
        hostname: hostname.clone(),
        mode: "funnel".to_string(),
        tunnel_name: "tailscale-funnel".to_string(),
        configured_at: Local::now().to_rfc3339(),
    };
    save_tunnel_config(&cfg)?;
    ensure_http_mcp_running(vault_path, Some(&hostname))?;

    let out = Command::new(&ts_bin)
        .args(["funnel", "--bg", &HTTP_MCP_PORT.to_string()])
        .output()
        .context("Failed to execute `tailscale funnel --bg 7842`")?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        anyhow::bail!(
            "Tailscale Funnel setup failed: {} {}",
            stderr.trim(),
            stdout.trim()
        );
    }

    let live_verified = verify_public_https_health(&hostname, 5);
    let mut status = probe_direct_tunnel_status();
    status.live_verified = live_verified;
    status.message = Some(if live_verified {
        format!("Tailscale Funnel live at https://{hostname}/mcp")
    } else {
        format!(
            "Tailscale Funnel enabled for https://{hostname}/mcp (if this is your first Funnel, approve the Tailscale admin console link once)."
        )
    });
    Ok(status)
}

/// Cleanly disconnect ALL permanent Direct Tunnel daemons (stopping http-mcp too unless a Quick Tunnel is active).
pub fn disconnect_direct_tunnel(vault_path: &Path) -> Result<DirectTunnelStatus> {
    let prev = load_tunnel_config();
    stop_all_direct_tunnel_daemons(&prev);

    let cleared = DirectTunnelConfig {
        provider: "none".to_string(),
        ..Default::default()
    };
    save_tunnel_config(&cleared)?;
    if is_legacy_quick_tunnel_running() {
        let _ = ensure_http_mcp_running(vault_path, None);
    } else {
        let http_plist = launch_agents_dir().join(format!("{HTTP_MCP_LABEL}.plist"));
        stop_launch_agent(HTTP_MCP_LABEL, &http_plist);
    }

    let mut status = probe_direct_tunnel_status();
    status.message = Some("Direct Mac Tunnel disconnected and host lock cleared.".to_string());
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_public_hostname_security_invariants() {
        assert_eq!(
            validate_public_hostname("MCP.Example.COM").unwrap(),
            "mcp.example.com"
        );
        assert_eq!(
            validate_public_hostname("https://mcp.example.com/mcp").unwrap(),
            "mcp.example.com"
        );
        assert_eq!(
            validate_public_hostname("my-mac.tail1234.ts.net.").unwrap(),
            "my-mac.tail1234.ts.net"
        );

        for bad in [
            "",
            "localhost",
            "foo.local",
            "abc.trycloudflare.com",
            "127.0.0.1",
            "192.168.1.5",
            "::1",
            "http://mcp.example.com",
            "mcp.example.com:7842",
            "mcp.example.com/evil",
            "mcp.example.com;rm -rf /",
            "user@mcp.example.com",
            "-bad.example.com",
            "bad-.example.com",
            "singlelabel",
            "has space.example.com",
        ] {
            assert!(
                validate_public_hostname(bad).is_err(),
                "Expected hostname '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn test_validate_cloudflare_tunnel_token_and_no_leak_in_plist() {
        // Synthetic valid base64 JSON `{ "a": "acct123", "t": "tun-uuid", "s": "secret-xyz" }`
        let valid_b64 = "eyJhIjoiYWNjdDEyMyIsInQiOiJ0dW4tdXVpZCIsInMiOiJzZWNyZXQteHl6In0=";
        assert_eq!(
            validate_cloudflare_tunnel_token(&format!("  {valid_b64}\n")).unwrap(),
            valid_b64
        );

        for bad in [
            "",
            "not-a-valid-token",
            "eyJhIjoiMTIzIn0=", // missing t and s
            "eyJhIjoiYWNjdDEyMyIsInQiOiJ0dW4iLCJzIjoiIn0=", // empty s
            "eyJhIjoiYWNjdDEyMyIsInQiOiJ0dW4tdXVpZCIsInMiOiJzZWNyZXQteHl6In0= --evil",
        ] {
            let err = validate_cloudflare_tunnel_token(bad).unwrap_err().to_string();
            assert!(!err.contains("secret-xyz"), "Error message must never echo token");
        }

        let plist = build_cloudflare_token_plist(
            Path::new("/opt/homebrew/bin/cloudflared"),
            Path::new("/Users/alice/.memorydeck/cloudflared_token"),
            Path::new("/Users/alice/.memorydeck/logs"),
        );
        assert!(plist.contains("--token-file"));
        assert!(plist.contains("--post-quantum"));
        assert!(plist.contains("--no-autoupdate"));
        assert!(!plist.contains("--token<"));
        assert!(!plist.contains(valid_b64));

        let yaml = build_cloudflare_config_yaml(
            "tun-uuid",
            Path::new("/Users/alice/.cloudflared/tun-uuid.json"),
            "mcp.example.com",
        );
        assert!(yaml.contains("service: http://127.0.0.1:7842"));
        assert!(yaml.trim_end().ends_with("service: http_status:404"));
    }
}
