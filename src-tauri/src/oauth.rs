//! Zero-dependency OAuth 2.1 + PKCE (S256) + Dynamic Client Registration (RFC 7591)
//! + Protected Resource Metadata (RFC 9728) + Auth Server Metadata (RFC 8414)
//! built directly into MemoryDeck for Gemini Web/Mobile & remote MCP clients.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const ACCESS_TOKEN_TTL_SECS: u64 = 30 * 24 * 60 * 60; // 30 days
const AUTH_CODE_TTL_SECS: u64 = 300; // 5 minutes
const CSRF_TOKEN_TTL_SECS: u64 = 15 * 60; // 15 minutes

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisteredClient {
    pub client_id: String,
    pub client_secret: Option<String>,
    pub client_name: String,
    pub redirect_uris: Vec<String>,
    pub token_endpoint_auth_method: String,
}

#[derive(Debug, Clone)]
pub struct PendingAuthCode {
    pub code: String,
    pub client_id: String,
    pub redirect_uri: String,
    pub code_challenge: Option<String>,
    pub code_challenge_method: Option<String>,
    pub scope: String,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IssuedToken {
    pub access_token: String,
    pub refresh_token: String,
    pub client_id: String,
    pub scope: String,
    pub expires_at: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedOAuthData {
    #[serde(default)]
    clients: HashMap<String, RegisteredClient>,
    #[serde(default)]
    tokens: HashMap<String, IssuedToken>,
}

pub struct OAuthStore {
    store_path: PathBuf,
    passcode: String,
    inner: Mutex<OAuthInner>,
}

struct OAuthInner {
    clients: HashMap<String, RegisteredClient>,
    tokens: HashMap<String, IssuedToken>,
    codes: HashMap<String, PendingAuthCode>,
    csrf_tokens: HashMap<String, u64>,
    last_mtime: Option<SystemTime>,
}

fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Cryptographically secure random hex string from `/dev/urandom` (fails closed; never deterministic fallback).
pub fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    let mut f = fs::File::open("/dev/urandom")
        .expect("Failed to open /dev/urandom for CSPRNG token generation");
    f.read_exact(&mut buf)
        .expect("Failed to read cryptographic entropy from /dev/urandom");
    let mut s = String::with_capacity(num_bytes * 2);
    for b in buf {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// Constant-time string comparison to avoid timing side channels on fixed-length tokens.
pub fn ct_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Length-hiding constant-time secret comparison via SHA-256 digest XOR.
pub fn ct_eq_secret(a: &str, b: &str) -> bool {
    let ha = sha256(a.as_bytes());
    let hb = sha256(b.as_bytes());
    let mut diff = 0u8;
    for (&x, &y) in ha.iter().zip(hb.iter()) {
        diff |= x ^ y;
    }
    diff == 0 && a.len() == b.len()
}

/// Pure-Rust FIPS 180-4 SHA-256 (for OAuth 2.1 PKCE S256 verification).
pub fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Base64URL encoding without padding (RFC 7636 / RFC 4648 §5).
pub fn base64url_nopad(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity((input.len() * 4).div_ceil(3));
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        }
    }
    out
}

/// Standard Base64 decoder (for HTTP Basic auth on `POST /oauth/token`).
pub fn base64_decode(input: &str) -> Option<String> {
    let mut vals = Vec::with_capacity(input.len());
    for b in input.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b' ' | b'\r' | b'\n' => continue,
            _ => return None,
        };
        vals.push(v);
    }
    let mut out = Vec::new();
    for chunk in vals.chunks(4) {
        if chunk.len() < 2 {
            break;
        }
        out.push((chunk[0] << 2) | (chunk[1] >> 4));
        if chunk.len() > 2 {
            out.push((chunk[1] << 4) | (chunk[2] >> 2));
        }
        if chunk.len() > 3 {
            out.push((chunk[2] << 6) | chunk[3]);
        }
    }
    String::from_utf8(out).ok()
}

pub fn verify_pkce(verifier: &str, challenge: &str, method: Option<&str>) -> bool {
    // OAuth 2.1 strictly enforces S256 (reject plain downgrade)
    match method.unwrap_or("S256") {
        "S256" | "s256" => {
            if verifier.len() < 43 || verifier.len() > 128 {
                return false;
            }
            let digest = sha256(verifier.as_bytes());
            let computed = base64url_nopad(&digest);
            ct_eq(&computed, challenge)
        }
        _ => false,
    }
}

pub fn parse_form_urlencoded(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let dec = |s: &str| {
            let plus_sp = s.replace('+', " ");
            urlencoding::decode(&plus_sp)
                .map(|c| c.into_owned())
                .unwrap_or(plus_sp)
        };
        map.insert(dec(k), dec(v));
    }
    map
}

pub fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

impl OAuthStore {
    pub fn load(store_path: &Path, passcode: String) -> Self {
        let persisted: PersistedOAuthData = fs::read_to_string(store_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let last_mtime = fs::metadata(store_path).and_then(|m| m.modified()).ok();
        Self {
            store_path: store_path.to_path_buf(),
            passcode,
            inner: Mutex::new(OAuthInner {
                clients: persisted.clients,
                tokens: persisted.tokens,
                codes: HashMap::new(),
                csrf_tokens: HashMap::new(),
                last_mtime,
            }),
        }
    }

    fn reload_if_changed_locked(&self, inner: &mut OAuthInner) {
        let cur_mtime = fs::metadata(&self.store_path)
            .and_then(|m| m.modified())
            .ok();
        if cur_mtime != inner.last_mtime {
            if let Ok(raw) = fs::read_to_string(&self.store_path) {
                if let Ok(persisted) = serde_json::from_str::<PersistedOAuthData>(&raw) {
                    inner.clients = persisted.clients;
                    inner.tokens = persisted.tokens;
                }
            } else if !self.store_path.exists() {
                inner.clients.clear();
                inner.tokens.clear();
            }
            inner.last_mtime = cur_mtime;
        }
    }

    fn save_locked(&self, inner: &mut OAuthInner) {
        if let Some(parent) = self.store_path.parent() {
            let _ = crate::config::ensure_private_dir(parent);
        }
        let persisted = PersistedOAuthData {
            clients: inner.clients.clone(),
            tokens: inner.tokens.clone(),
        };
        if let Ok(json) = serde_json::to_string_pretty(&persisted) {
            let _ = crate::mobile_vault::atomic_write_text(&self.store_path, &json);
            crate::config::set_private_file_mode(&self.store_path);
            inner.last_mtime = fs::metadata(&self.store_path)
                .and_then(|m| m.modified())
                .ok();
        }
    }

    pub fn has_passcode(&self) -> bool {
        !self.passcode.is_empty()
    }

    pub fn validate_passcode(&self, candidate: &str) -> bool {
        !self.passcode.is_empty() && ct_eq_secret(candidate.trim(), &self.passcode)
    }

    /// Checks ONLY issued, unexpired OAuth/mobile session tokens (never accepts raw master passcode).
    pub fn is_valid_issued_token(&self, token: &str) -> bool {
        if token.is_empty() {
            return false;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        self.reload_if_changed_locked(&mut inner);
        let now = now_epoch();
        inner
            .tokens
            .get(token)
            .map(|t| t.expires_at > now)
            .unwrap_or(false)
    }

    /// Accepts either the static master passcode OR any issued unexpired OAuth/mobile access token.
    pub fn is_valid_bearer(&self, token: &str) -> bool {
        if !self.passcode.is_empty() && ct_eq_secret(token, &self.passcode) {
            return true;
        }
        self.is_valid_issued_token(token)
    }

    /// Returns true if the caller holds either the master passcode or an unexpired OAuth token with write scope.
    pub fn token_has_write_scope(&self, token: &str) -> bool {
        if !self.passcode.is_empty() && ct_eq_secret(token, &self.passcode) {
            return true;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        self.reload_if_changed_locked(&mut inner);
        let now = now_epoch();
        inner
            .tokens
            .get(token)
            .filter(|t| t.expires_at > now)
            .map(|t| {
                t.scope
                    .split_whitespace()
                    .any(|s| matches!(s, "memory:write" | "mcp"))
            })
            .unwrap_or(false)
    }

    /// Issue a 30-day persisted session token for MemoryDeck Mobile (iOS app / PWA).
    /// Shows up in Desktop DevicesView under connected cloud apps with one-click revocation.
    pub fn issue_mobile_session(&self, device_name: &str) -> IssuedToken {
        let now = now_epoch();
        let clean_name: String = device_name
            .trim()
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == ' ' || *c == '-' || *c == '_' || *c == '.')
            .take(40)
            .collect();
        let display_name = if clean_name.is_empty() {
            "MemoryDeck Mobile".to_string()
        } else {
            format!("MemoryDeck Mobile ({clean_name})")
        };
        let client_id = format!(
            "memorydeck-mobile-{}",
            clean_name
                .to_lowercase()
                .chars()
                .map(|c| if c.is_alphanumeric() { c } else { '-' })
                .collect::<String>()
                .trim_matches('-')
        );
        let client_id = if client_id == "memorydeck-mobile-" {
            "memorydeck-mobile".to_string()
        } else {
            client_id
        };

        let access_token = format!("md_at_{}", random_hex(24));
        let refresh_token = format!("md_rt_{}", random_hex(24));
        let issued = IssuedToken {
            access_token: access_token.clone(),
            refresh_token,
            client_id: client_id.clone(),
            scope: "memory:read memory:write".to_string(),
            expires_at: now + ACCESS_TOKEN_TTL_SECS,
        };

        if let Ok(mut inner) = self.inner.lock() {
            self.reload_if_changed_locked(&mut inner);
            inner.clients.entry(client_id.clone()).or_insert_with(|| RegisteredClient {
                client_id,
                client_secret: None,
                client_name: display_name,
                redirect_uris: Vec::new(),
                token_endpoint_auth_method: "none".to_string(),
            });
            // Prune expired tokens before saving
            inner.tokens.retain(|_, t| t.expires_at > now);
            inner.tokens.insert(access_token, issued.clone());
            self.save_locked(&mut inner);
        }
        issued
    }

    /// Revoke an active access token (e.g. on mobile logout).
    pub fn revoke_token(&self, token: &str) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        self.reload_if_changed_locked(&mut inner);
        let removed = inner.tokens.remove(token).is_some();
        if removed {
            self.save_locked(&mut inner);
        }
        removed
    }

    /// RFC 9728 Protected Resource Metadata
    pub fn protected_resource_metadata(origin: &str) -> Value {
        json!({
            "resource": format!("{origin}/mcp"),
            "authorization_servers": [origin],
            "bearer_methods_supported": ["header"],
            "scopes_supported": ["memory:read", "memory:write", "mcp"]
        })
    }

    /// RFC 8414 Authorization Server Metadata (also served at `/.well-known/openid-configuration`)
    pub fn auth_server_metadata(origin: &str) -> Value {
        json!({
            "issuer": origin,
            "authorization_endpoint": format!("{origin}/oauth/authorize"),
            "token_endpoint": format!("{origin}/oauth/token"),
            "registration_endpoint": format!("{origin}/oauth/register"),
            "response_types_supported": ["code"],
            "response_modes_supported": ["query"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
            "code_challenge_methods_supported": ["S256"],
            "scopes_supported": ["memory:read", "memory:write", "mcp"],
            "client_id_metadata_document_supported": false
        })
    }

    /// Poppy 1.0 Personal Agent Protocol discovery document (`/.well-known/poppy.json`)
    pub fn poppy_metadata(origin: &str, host: &str) -> Value {
        json!({
            "protocol_version": "1.0",
            "organization": {
                "name": "MemoryDeck",
                "domain": host
            },
            "auth": {
                "issuer": origin,
                "authorization_servers": [origin],
                "direct": {
                    "scopes": ["memory:read", "memory:write", "mcp"]
                },
                "custom_scopes": {
                    "memory:read": "Search and read notes from ~/agent_memory via MemoryDeck MCP",
                    "memory:write": "Create structured memory notes, journals, and task claims in ~/agent_memory",
                    "mcp": "Full MemoryDeck MCP tool access"
                }
            },
            "apis": [
                {
                    "type": "mcp",
                    "url": format!("{origin}/mcp"),
                    "description": "Local-first Markdown memory bank (memorydeck_find, memorydeck_read, memorydeck_write, memorydeck_claim)"
                }
            ]
        })
    }

    /// RFC 7591 Dynamic Client Registration (`POST /oauth/register`)
    pub fn register_client(&self, req: &Value) -> Value {
        let client_name = req
            .get("client_name")
            .and_then(|v| v.as_str())
            .unwrap_or("MCP Client")
            .to_string();
        let redirect_uris: Vec<String> = req
            .get("redirect_uris")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let requested_method = req
            .get("token_endpoint_auth_method")
            .and_then(|v| v.as_str())
            .unwrap_or("client_secret_basic")
            .to_string();
        let grant_types: Vec<String> = req
            .get("grant_types")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| vec!["authorization_code".into(), "refresh_token".into()]);
        let response_types: Vec<String> = req
            .get("response_types")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| vec!["code".into()]);
        let scope = req
            .get("scope")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let client_id = format!("md_cli_{}", random_hex(12));
        let client_secret = if requested_method == "none" {
            None
        } else {
            Some(format!("md_sec_{}", random_hex(24)))
        };

        let record = RegisteredClient {
            client_id: client_id.clone(),
            client_secret: client_secret.clone(),
            client_name: client_name.clone(),
            redirect_uris: redirect_uris.clone(),
            token_endpoint_auth_method: requested_method.clone(),
        };

        if let Ok(mut inner) = self.inner.lock() {
            self.reload_if_changed_locked(&mut inner);
            // Bound DCR client table (max 128) to prevent unbounded disk/memory growth
            if inner.clients.len() >= 128 {
                let now = now_epoch();
                let active_cids: std::collections::HashSet<String> = inner
                    .tokens
                    .values()
                    .filter(|t| t.expires_at > now)
                    .map(|t| t.client_id.clone())
                    .collect();
                let evict_keys: Vec<String> = inner
                    .clients
                    .keys()
                    .filter(|k| !active_cids.contains(*k))
                    .take(32)
                    .cloned()
                    .collect();
                for k in evict_keys {
                    inner.clients.remove(&k);
                }
            }
            inner.clients.insert(client_id.clone(), record);
            self.save_locked(&mut inner);
        }

        let mut resp = json!({
            "client_id": client_id,
            "client_id_issued_at": now_epoch(),
            "client_name": client_name,
            "redirect_uris": redirect_uris,
            "grant_types": grant_types,
            "response_types": response_types,
            "token_endpoint_auth_method": requested_method
        });
        if let Some(sc) = scope {
            resp["scope"] = json!(sc);
        }
        if let Some(sec) = client_secret {
            resp["client_secret"] = json!(sec);
            resp["client_secret_expires_at"] = json!(0);
        }
        resp
    }

    /// Issue a short-lived authorization code after verifying user's private MemoryDeck passcode.
    pub fn create_auth_code(
        &self,
        passcode: &str,
        client_id: String,
        redirect_uri: String,
        code_challenge: Option<String>,
        code_challenge_method: Option<String>,
        scope: String,
    ) -> Result<String, &'static str> {
        if !self.validate_passcode(passcode) {
            return Err("Invalid MemoryDeck passcode.");
        }
        if redirect_uri.is_empty()
            || redirect_uri.chars().any(|c| c.is_control())
        {
            return Err("Invalid redirect_uri.");
        }
        let parsed_redir = url::Url::parse(&redirect_uri).map_err(|_| "Invalid redirect_uri.")?;
        if parsed_redir.fragment().is_some()
            || !parsed_redir.username().is_empty()
            || parsed_redir.password().is_some()
        {
            return Err("Invalid redirect_uri.");
        }
        let scheme = parsed_redir.scheme();
        let host = parsed_redir.host_str().unwrap_or("");
        let is_loopback_http = scheme == "http"
            && matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
        if scheme != "https" && !is_loopback_http {
            return Err("Invalid redirect_uri.");
        }
        if let Some(ref method) = code_challenge_method {
            if !method.eq_ignore_ascii_case("S256") {
                return Err("Only PKCE S256 code_challenge_method is supported.");
            }
        }
        let code = format!("md_code_{}", random_hex(24));
        if let Ok(mut inner) = self.inner.lock() {
            self.reload_if_changed_locked(&mut inner);
            let Some(client) = inner.clients.get(&client_id) else {
                return Err("Unknown OAuth client_id.");
            };
            if client.redirect_uris.is_empty()
                || !client.redirect_uris.iter().any(|u| u == &redirect_uri)
            {
                return Err("redirect_uri is not registered for this client.");
            }
            let is_public = client.token_endpoint_auth_method == "none" || client.client_secret.is_none();
            if is_public && code_challenge.as_deref().map(str::trim).unwrap_or("").is_empty() {
                return Err("PKCE code_challenge (S256) is required.");
            }
            let pending = PendingAuthCode {
                code: code.clone(),
                client_id,
                redirect_uri,
                code_challenge,
                code_challenge_method: code_challenge_method.or_else(|| Some("S256".to_string())),
                scope,
                expires_at: now_epoch() + AUTH_CODE_TTL_SECS,
            };
            let now = now_epoch();
            inner.codes.retain(|_, v| v.expires_at > now);
            inner.codes.insert(code.clone(), pending);
        }
        Ok(code)
    }

    /// Exchange authorization code (or refresh token) for Bearer access token (`POST /oauth/token`).
    pub fn exchange_token(
        &self,
        params: &HashMap<String, String>,
        basic_auth: Option<(String, String)>,
    ) -> Result<Value, (&'static str, &'static str)> {
        let grant_type = params.get("grant_type").map(|s| s.as_str()).unwrap_or("");
        let req_client_id = params
            .get("client_id")
            .cloned()
            .or_else(|| basic_auth.as_ref().map(|(u, _)| u.clone()))
            .unwrap_or_default();
        let req_client_secret = params
            .get("client_secret")
            .cloned()
            .or_else(|| basic_auth.as_ref().map(|(_, p)| p.clone()));

        let mut inner = self
            .inner
            .lock()
            .map_err(|_| ("server_error", "lock failure"))?;
        self.reload_if_changed_locked(&mut inner);
        let now = now_epoch();

        // Helper: authenticate caller against the stored grant's registered client (prevents secret bypass by omitting client_id)
        let verify_grant_client = |stored_client_id: &str,
                                   clients: &HashMap<String, RegisteredClient>|
         -> Result<(), (&'static str, &'static str)> {
            if !req_client_id.is_empty()
                && !stored_client_id.is_empty()
                && req_client_id != stored_client_id
            {
                return Err(("invalid_grant", "client_id mismatch"));
            }
            if let Some(client) = clients.get(stored_client_id) {
                if let Some(ref expected_sec) = client.client_secret {
                    if client.token_endpoint_auth_method != "none" {
                        if req_client_id != stored_client_id {
                            return Err(("invalid_client", "missing client_id"));
                        }
                        let provided = req_client_secret
                            .as_deref()
                            .ok_or(("invalid_client", "missing client_secret"))?;
                        if !ct_eq_secret(expected_sec, provided) {
                            return Err(("invalid_client", "client_secret mismatch"));
                        }
                    }
                }
            }
            Ok(())
        };

        match grant_type {
            "authorization_code" => {
                let code = params
                    .get("code")
                    .ok_or(("invalid_request", "missing code"))?;
                let pending = inner
                    .codes
                    .remove(code)
                    .ok_or(("invalid_grant", "unknown or already used code"))?;
                if pending.expires_at < now {
                    return Err(("invalid_grant", "authorization code expired"));
                }
                verify_grant_client(&pending.client_id, &inner.clients)?;
                let redir = params
                    .get("redirect_uri")
                    .map(|s| s.as_str())
                    .unwrap_or("");
                if redir.is_empty() || redir != pending.redirect_uri {
                    return Err(("invalid_grant", "redirect_uri mismatch"));
                }
                if let Some(ref challenge) = pending.code_challenge {
                    let verifier = params
                        .get("code_verifier")
                        .ok_or(("invalid_grant", "missing PKCE code_verifier"))?;
                    if !verify_pkce(verifier, challenge, pending.code_challenge_method.as_deref()) {
                        return Err(("invalid_grant", "PKCE code_verifier failed verification"));
                    }
                }

                let access_token = format!("md_at_{}", random_hex(24));
                let refresh_token = format!("md_rt_{}", random_hex(24));
                let scope = if pending.scope.is_empty() {
                    "memory:read memory:write".to_string()
                } else {
                    pending.scope.clone()
                };
                let issued = IssuedToken {
                    access_token: access_token.clone(),
                    refresh_token: refresh_token.clone(),
                    client_id: pending.client_id,
                    scope: scope.clone(),
                    expires_at: now + ACCESS_TOKEN_TTL_SECS,
                };
                inner.tokens.insert(access_token.clone(), issued);
                self.save_locked(&mut inner);

                Ok(json!({
                    "access_token": access_token,
                    "token_type": "Bearer",
                    "expires_in": ACCESS_TOKEN_TTL_SECS,
                    "refresh_token": refresh_token,
                    "scope": scope
                }))
            }
            "refresh_token" => {
                let rt = params
                    .get("refresh_token")
                    .ok_or(("invalid_request", "missing refresh_token"))?;
                let old_key = inner
                    .tokens
                    .iter()
                    .find(|(_, t)| ct_eq(&t.refresh_token, rt))
                    .map(|(k, _)| k.clone())
                    .ok_or(("invalid_grant", "unknown refresh_token"))?;
                let stored_client_id = inner
                    .tokens
                    .get(&old_key)
                    .map(|t| t.client_id.clone())
                    .unwrap_or_default();
                verify_grant_client(&stored_client_id, &inner.clients)?;
                let old = inner.tokens.remove(&old_key).unwrap();
                let access_token = format!("md_at_{}", random_hex(24));
                let refresh_token = format!("md_rt_{}", random_hex(24));
                let scope = old.scope.clone();
                let issued = IssuedToken {
                    access_token: access_token.clone(),
                    refresh_token: refresh_token.clone(),
                    client_id: old.client_id,
                    scope: scope.clone(),
                    expires_at: now + ACCESS_TOKEN_TTL_SECS,
                };
                inner.tokens.insert(access_token.clone(), issued);
                self.save_locked(&mut inner);

                Ok(json!({
                    "access_token": access_token,
                    "token_type": "Bearer",
                    "expires_in": ACCESS_TOKEN_TTL_SECS,
                    "refresh_token": refresh_token,
                    "scope": scope
                }))
            }
            _ => Err(("unsupported_grant_type", "use authorization_code or refresh_token")),
        }
    }

    /// Issue a short-lived cryptographic CSRF token bound to GET /oauth/authorize.
    pub fn issue_csrf_token(&self) -> String {
        let token = format!("md_csrf_{}", random_hex(24));
        let now = now_epoch();
        if let Ok(mut inner) = self.inner.lock() {
            inner.csrf_tokens.retain(|_, exp| *exp > now);
            if inner.csrf_tokens.len() >= 512 {
                if let Some(oldest_k) = inner
                    .csrf_tokens
                    .iter()
                    .min_by_key(|(_, exp)| *exp)
                    .map(|(k, _)| k.clone())
                {
                    inner.csrf_tokens.remove(&oldest_k);
                }
            }
            inner.csrf_tokens.insert(token.clone(), now + CSRF_TOKEN_TTL_SECS);
        }
        token
    }

    /// Check whether a CSRF token issued by GET /oauth/authorize is still valid.
    pub fn validate_csrf_token(&self, token: &str) -> bool {
        let clean = token.trim();
        if clean.is_empty() {
            return false;
        }
        let now = now_epoch();
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        inner.csrf_tokens.retain(|_, exp| *exp > now);
        inner
            .csrf_tokens
            .get(clean)
            .map(|exp| *exp > now)
            .unwrap_or(false)
    }

    /// Consume a CSRF token once OAuth authorization succeeds.
    pub fn consume_csrf_token(&self, token: &str) {
        let clean = token.trim();
        if clean.is_empty() {
            return;
        }
        if let Ok(mut inner) = self.inner.lock() {
            inner.csrf_tokens.remove(clean);
        }
    }

    /// Quiet Paper HTML consent page shown in the user's browser during Gemini OAuth sign-in.
    pub fn render_authorize_html(
        params: &HashMap<String, String>,
        csrf_token: &str,
        error_msg: Option<&str>,
    ) -> String {
        let client_id = html_escape(params.get("client_id").map(|s| s.as_str()).unwrap_or(""));
        let redirect_uri = html_escape(params.get("redirect_uri").map(|s| s.as_str()).unwrap_or(""));
        let state = html_escape(params.get("state").map(|s| s.as_str()).unwrap_or(""));
        let code_challenge = html_escape(params.get("code_challenge").map(|s| s.as_str()).unwrap_or(""));
        let code_challenge_method = html_escape(
            params
                .get("code_challenge_method")
                .map(|s| s.as_str())
                .unwrap_or("S256"),
        );
        let scope = html_escape(
            params
                .get("scope")
                .map(|s| s.as_str())
                .unwrap_or("memory:read memory:write"),
        );
        let csrf_esc = html_escape(csrf_token);

        let err_block = match error_msg {
            Some(msg) => format!(
                r#"<div class="err">{}</div>"#,
                html_escape(msg)
            ),
            None => String::new(),
        };

        format!(
            r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="referrer" content="same-origin" />
<title>Authorize MemoryDeck</title>
<style>
  body {{
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: #eef2f5; color: #12181f;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
  }}
  .card {{
    width: 100%; max-width: 400px; background: #ffffff;
    border: 1px solid #d4dde3; border-radius: 14px; padding: 28px;
    box-shadow: 0 18px 42px -18px rgba(14,30,46,0.14);
  }}
  h1 {{ margin: 0 0 6px; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; }}
  p {{ margin: 0 0 18px; font-size: 13px; color: #4a5562; line-height: 1.5; }}
  .meta {{
    font-size: 11.5px; color: #4a5562; background: #f6f8fa;
    border: 1px solid #d4dde3; border-radius: 8px; padding: 10px 12px; margin-bottom: 18px;
    word-break: break-all; font-family: "SF Mono", ui-monospace, Menlo, monospace;
  }}
  label {{ display: block; font-size: 12px; font-weight: 500; margin-bottom: 6px; color: #4a5562; }}
  input[type="password"] {{
    width: 100%; box-sizing: border-box; height: 42px; padding: 0 12px;
    border: 1px solid #c6d3dc; border-radius: 8px; font-size: 16px;
    font-family: "SF Mono", ui-monospace, Menlo, monospace; margin-bottom: 14px;
  }}
  input[type="password"]:focus {{ outline: 2px solid #0e567d; outline-offset: 1px; border-color: #0e567d; }}
  button {{
    width: 100%; height: 38px; border: none; border-radius: 8px;
    background: #0e567d; color: #fff; font-size: 13px; font-weight: 500; cursor: pointer;
  }}
  button:hover {{ background: #0a4362; }}
  .err {{
    background: rgba(190,36,36,0.08); color: #be2424; border: 1px solid rgba(190,36,36,0.2);
    border-radius: 8px; padding: 9px 11px; font-size: 12.5px; margin-bottom: 14px;
  }}
</style>
</head>
<body>
  <form class="card" method="POST" action="/oauth/authorize">
    <h1>Connect to MemoryDeck</h1>
    <p>Enter your private MemoryDeck passcode (<code>~/.memorydeck/http_mcp_token</code>) to grant access to <code>~/agent_memory</code>.</p>
    <div class="meta">Redirect: {redirect_uri}</div>
    {err_block}
    <input type="hidden" name="csrf_token" value="{csrf_esc}" />
    <input type="hidden" name="client_id" value="{client_id}" />
    <input type="hidden" name="redirect_uri" value="{redirect_uri}" />
    <input type="hidden" name="state" value="{state}" />
    <input type="hidden" name="code_challenge" value="{code_challenge}" />
    <input type="hidden" name="code_challenge_method" value="{code_challenge_method}" />
    <input type="hidden" name="scope" value="{scope}" />
    <label for="passcode">MemoryDeck Passcode</label>
    <input id="passcode" name="passcode" type="password" required autofocus autocomplete="current-password" placeholder="Paste your private token" />
    <button type="submit">Approve &amp; Connect</button>
  </form>
</body>
</html>"#
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_rfc7636_pkce_s256_vector() {
        // Official RFC 7636 Appendix B test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected_challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert!(verify_pkce(verifier, expected_challenge, Some("S256")));
        assert!(!verify_pkce("wrong-verifier", expected_challenge, Some("S256")));
    }

    #[test]
    fn test_full_oauth21_dcr_pkce_and_refresh_flow() {
        let dir = tempdir().unwrap();
        let store = OAuthStore::load(&dir.path().join("oauth.json"), "topsecret123".to_string());

        // 1. Dynamic Client Registration
        let reg = store.register_client(&json!({
            "client_name": "Gemini Web",
            "redirect_uris": ["https://vertexaisearch.cloud.google.com/oauth-redirect"]
        }));
        let client_id = reg["client_id"].as_str().unwrap().to_string();
        let client_secret = reg["client_secret"].as_str().unwrap().to_string();

        // 2. Wrong passcode rejected
        assert!(store
            .create_auth_code(
                "bad",
                client_id.clone(),
                "https://vertexaisearch.cloud.google.com/oauth-redirect".into(),
                None,
                None,
                "memory:read".into()
            )
            .is_err());

        // 3. Valid passcode creates PKCE-bound auth code
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        let code = store
            .create_auth_code(
                "topsecret123",
                client_id.clone(),
                "https://vertexaisearch.cloud.google.com/oauth-redirect".into(),
                Some(challenge.into()),
                Some("S256".into()),
                "memory:read memory:write".into(),
            )
            .unwrap();

        // 4. Exchange with valid PKCE succeeds
        let mut params = HashMap::new();
        params.insert("grant_type".into(), "authorization_code".into());
        params.insert("code".into(), code.clone());
        params.insert("client_id".into(), client_id.clone());
        params.insert("client_secret".into(), client_secret.clone());
        params.insert(
            "redirect_uri".into(),
            "https://vertexaisearch.cloud.google.com/oauth-redirect".into(),
        );
        params.insert("code_verifier".into(), verifier.into());

        let tok = store.exchange_token(&params, None).unwrap();
        let access = tok["access_token"].as_str().unwrap().to_string();
        let refresh = tok["refresh_token"].as_str().unwrap().to_string();
        assert!(store.is_valid_bearer(&access));
        assert!(!store.is_valid_bearer("invalid"));

        // 5. Reusing single-use code fails
        assert!(store.exchange_token(&params, None).is_err());

        // 5b. Confidential client refresh without client_secret MUST fail (H1 security invariant)
        let mut rparams_no_sec = HashMap::new();
        rparams_no_sec.insert("grant_type".into(), "refresh_token".into());
        rparams_no_sec.insert("refresh_token".into(), refresh.clone());
        assert!(store.exchange_token(&rparams_no_sec, None).is_err());

        // 5c. PKCE plain downgrade MUST be rejected
        assert!(!verify_pkce(verifier, verifier, Some("plain")));
        assert!(store.token_has_write_scope(&access));

        // 6. Refresh token rotates cleanly with client credentials & persists to disk
        let mut rparams = HashMap::new();
        rparams.insert("grant_type".into(), "refresh_token".into());
        rparams.insert("refresh_token".into(), refresh);
        rparams.insert("client_id".into(), client_id);
        rparams.insert("client_secret".into(), client_secret);
        let tok2 = store.exchange_token(&rparams, None).unwrap();
        let access2 = tok2["access_token"].as_str().unwrap().to_string();

        let reloaded = OAuthStore::load(&dir.path().join("oauth.json"), "topsecret123".to_string());
        assert!(reloaded.is_valid_bearer(&access2));
    }

    #[test]
    fn test_oauth_csrf_nonce_lifecycle() {
        let dir = tempdir().unwrap();
        let store = OAuthStore::load(&dir.path().join("oauth.json"), "topsecret123".to_string());
        let csrf = store.issue_csrf_token();
        assert!(csrf.starts_with("md_csrf_"));
        assert!(store.validate_csrf_token(&csrf));
        assert!(!store.validate_csrf_token(""));
        assert!(!store.validate_csrf_token("md_csrf_forged"));
        store.consume_csrf_token(&csrf);
        assert!(!store.validate_csrf_token(&csrf));
    }
}
