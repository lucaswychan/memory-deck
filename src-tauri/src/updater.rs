//! MemoryDeck native macOS in-app & CLI updater.
//!
//! Security & reliability guarantees:
//! 1. Origin-pinned strictly to `https://api.github.com/repos/lucaswychan/memory-deck/releases/latest`
//!    and `https://github.com/lucaswychan/memory-deck/releases/download/v<ver>/...` over HTTPS only.
//! 2. Strict SemVer comparison (`latest > current`) rejects downgrades and malformed tags.
//! 3. Fail-closed SHA-256 verification against the release's `SHA256SUMS.txt` using pure-Rust
//!    FIPS 180-4 SHA-256 before mounting or touching `/Applications/MemoryDeck.app`, with hard
//!    byte ceiling enforced even on chunked transfers.
//! 4. Validates mounted bundle identity (`dev.memorydeck.desktop`), exact `CFBundleShortVersionString`,
//!    zero escaping symlinks across the entire bundle, and `codesign --verify --deep --strict`
//!    before performing an atomic APFS rename swap with automatic rollback on failure.
//! 5. Uses atomic temp-file + `rename` swaps for `~/.memorydeck/bin/memorydeck-{cli,mcp}`
//!    (Apple Silicon AMFI-safe, zero ENOENT window) and waits for old PID exit before relaunch.

use anyhow::{Context, Result};
use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use walkdir::WalkDir;

use crate::config::{ensure_private_dir, home_dir, state_dir};
use crate::oauth::{ct_eq_secret, random_hex, sha256};

pub const GITHUB_REPO: &str = "lucaswychan/memory-deck";
pub const RELEASES_LATEST_API_URL: &str =
    "https://api.github.com/repos/lucaswychan/memory-deck/releases/latest";
pub const CURRENT_APP_VERSION: &str = env!("CARGO_PKG_VERSION");

const MAX_DMG_BYTES: u64 = 120 * 1024 * 1024; // 120 MiB hard ceiling
const MAX_CHECKSUM_BYTES: u64 = 64 * 1024; // 64 KiB hard ceiling
const CACHE_TTL_SECS: u64 = 300; // 5-minute check cache

static UPDATE_CACHE: OnceLock<Mutex<Option<(Instant, UpdateInfo)>>> = OnceLock::new();
static INSTALL_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

pub fn is_install_in_flight() -> bool {
    INSTALL_IN_FLIGHT.load(Ordering::SeqCst)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_name: String,
    pub release_notes: String,
    pub published_at: String,
    pub download_url: String,
    pub checksum_url: String,
    pub asset_name: String,
    pub asset_size_bytes: u64,
    pub release_page_url: String,
    pub supported_arch: bool,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateProgress {
    pub stage: String, // "checking" | "downloading" | "verifying" | "installing" | "restarting" | "done" | "error"
    pub percent: u8,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInstallResult {
    pub installed_version: String,
    pub install_path: String,
    pub relaunch_scheduled: bool,
}

/// Strictly parse `vMAJOR.MINOR.PATCH` or `MAJOR.MINOR.PATCH` (no prerelease/metadata/whitespace).
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let mut parts = clean.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let canonical = format!("{major}.{minor}.{patch}");
    if clean != canonical {
        return None;
    }
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    match (parse_semver(current), parse_semver(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

/// Verify an asset download URL points strictly to our GitHub repo's exact release tag and filename.
pub fn validate_release_asset_url(
    raw_url: &str,
    version: &str,
    expected_filename: &str,
) -> Result<()> {
    if parse_semver(version).is_none() {
        anyhow::bail!("Invalid release version '{version}'");
    }
    if expected_filename.is_empty()
        || expected_filename.contains('/')
        || expected_filename.contains('\\')
        || expected_filename.contains("..")
    {
        anyhow::bail!("Invalid asset filename");
    }
    let parsed = url::Url::parse(raw_url).context("Invalid release asset URL")?;
    if parsed.scheme() != "https" {
        anyhow::bail!("Release download URL must use HTTPS");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        anyhow::bail!("Release download URL contains forbidden components");
    }
    if parsed.host_str() != Some("github.com") {
        anyhow::bail!("Release download host must be github.com");
    }
    let expected_path = format!("/{GITHUB_REPO}/releases/download/v{version}/{expected_filename}");
    if parsed.path() != expected_path {
        anyhow::bail!(
            "Release asset URL path mismatch (expected {expected_path}, got {})",
            parsed.path()
        );
    }
    Ok(())
}

/// Parse a standard `shasum -a 256` file and return the exact 64-hex lowercase digest for `filename`.
/// Ignores malformed/comment lines and rejects lines with trailing extra tokens.
pub fn parse_sha256sums(contents: &str, expected_filename: &str) -> Option<String> {
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(digest) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        if parts.next().is_some() {
            continue;
        }
        let clean_name = raw_name
            .trim_start_matches('*')
            .trim_start_matches("./");
        if clean_name != expected_filename {
            continue;
        }
        if digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(digest.to_ascii_lowercase());
        }
    }
    None
}

fn sha256_file_hex(path: &Path) -> Result<String> {
    let meta = fs::metadata(path).with_context(|| format!("Failed stating {}", path.display()))?;
    if meta.len() > MAX_DMG_BYTES {
        anyhow::bail!("Downloaded file exceeds maximum allowed size.");
    }
    let bytes = fs::read(path).with_context(|| format!("Failed reading {}", path.display()))?;
    let digest = sha256(&bytes);
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(hex)
}

pub fn expected_dmg_filename(version: &str) -> String {
    let arch = if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        std::env::consts::ARCH
    };
    format!("MemoryDeck_{version}_{arch}.dmg")
}

/// Parse GitHub's `/releases/latest` JSON payload into a verified `UpdateInfo`.
pub fn parse_github_release_json(json_str: &str, current_version: &str) -> Result<UpdateInfo> {
    let val: Value = serde_json::from_str(json_str).context(
        "Could not read update details. If you are on public Wi-Fi, finish signing in and try again.",
    )?;
    if val.get("draft").and_then(|v| v.as_bool()).unwrap_or(false)
        || val
            .get("prerelease")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    {
        anyhow::bail!("Latest release is still in preview.");
    }
    let tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .context("Missing tag_name in release details")?
        .trim();
    let (maj, min, pat) =
        parse_semver(tag).with_context(|| format!("Unsupported release tag '{tag}'"))?;
    let latest_version = format!("{maj}.{min}.{pat}");

    let asset_name = expected_dmg_filename(&latest_version);
    let assets = val
        .get("assets")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut download_url = String::new();
    let mut asset_size_bytes = 0u64;
    let mut checksum_url = String::new();

    for asset in &assets {
        let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let url = asset
            .get("browser_download_url")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if name == asset_name && validate_release_asset_url(url, &latest_version, &asset_name).is_ok()
        {
            download_url = url.to_string();
            asset_size_bytes = asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
        } else if name == "SHA256SUMS.txt"
            && validate_release_asset_url(url, &latest_version, "SHA256SUMS.txt").is_ok()
        {
            checksum_url = url.to_string();
        }
    }

    let supported_arch = cfg!(all(target_os = "macos", target_arch = "aarch64"));
    let has_verified_assets = !download_url.is_empty() && !checksum_url.is_empty();
    let update_available =
        supported_arch && has_verified_assets && is_newer_version(current_version, &latest_version);

    let release_name = val
        .get("name")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("MemoryDeck {latest_version}"));
    let release_notes = val
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(4000)
        .collect();
    let published_at = val
        .get("published_at")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let release_page_url = format!("https://github.com/{GITHUB_REPO}/releases/tag/v{latest_version}");

    Ok(UpdateInfo {
        current_version: current_version.to_string(),
        latest_version,
        update_available,
        release_name,
        release_notes,
        published_at,
        download_url,
        checksum_url,
        asset_name,
        asset_size_bytes,
        release_page_url,
        supported_arch,
        checked_at: Local::now().to_rfc3339(),
    })
}

/// Check GitHub Releases for a newer MemoryDeck version (cached for 5 minutes unless `force` is true).
pub fn check_for_updates(force: bool) -> Result<UpdateInfo> {
    let cache = UPDATE_CACHE.get_or_init(|| Mutex::new(None));
    if !force {
        if let Ok(guard) = cache.lock() {
            if let Some((at, info)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(CACHE_TTL_SECS) {
                    return Ok(info.clone());
                }
            }
        }
    }

    let out = Command::new("/usr/bin/curl")
        .args([
            "-fsSL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--connect-timeout",
            "8",
            "--max-time",
            "15",
            "--max-filesize",
            "524288",
            "-H",
            "Accept: application/vnd.github+json",
            "-H",
            "X-GitHub-Api-Version: 2022-11-28",
            "-A",
            &format!("MemoryDeck/{CURRENT_APP_VERSION} (+https://memorydeck.cloud.run)"),
            RELEASES_LATEST_API_URL,
        ])
        .stdin(Stdio::null())
        .output()
        .context("Could not check for updates right now.")?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if stderr.contains("404") {
            let info = UpdateInfo {
                current_version: CURRENT_APP_VERSION.to_string(),
                latest_version: CURRENT_APP_VERSION.to_string(),
                update_available: false,
                release_name: format!("MemoryDeck {CURRENT_APP_VERSION}"),
                release_notes: String::new(),
                published_at: String::new(),
                download_url: String::new(),
                checksum_url: String::new(),
                asset_name: expected_dmg_filename(CURRENT_APP_VERSION),
                asset_size_bytes: 0,
                release_page_url: format!("https://github.com/{GITHUB_REPO}/releases"),
                supported_arch: cfg!(all(target_os = "macos", target_arch = "aarch64")),
                checked_at: Local::now().to_rfc3339(),
            };
            if let Ok(mut guard) = cache.lock() {
                *guard = Some((Instant::now(), info.clone()));
            }
            return Ok(info);
        }
        if stderr.contains("403") || stderr.contains("429") {
            anyhow::bail!("Update server is temporarily busy. Please try again in a few minutes.");
        }
        anyhow::bail!("Could not check for updates right now. Check your internet connection.");
    }

    let body = String::from_utf8_lossy(&out.stdout);
    let info = parse_github_release_json(&body, CURRENT_APP_VERSION)?;
    // Do not cache mid-upload releases (where a newer tag exists but assets are still uploading)
    let is_mid_upload = is_newer_version(&info.current_version, &info.latest_version)
        && info.supported_arch
        && !info.update_available;
    if !is_mid_upload {
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((Instant::now(), info.clone()));
        }
    }
    Ok(info)
}

fn dir_is_writable(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let probe = dir.join(format!(".memorydeck_write_probe_{}", random_hex(6)));
    match fs::write(&probe, b"ok") {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn map_app_permission_error(err: std::io::Error, target_app: &Path) -> anyhow::Error {
    if err.kind() == ErrorKind::PermissionDenied || matches!(err.raw_os_error(), Some(1) | Some(13))
    {
        return anyhow::anyhow!(
            "macOS blocked updating {}. Open System Settings > Privacy & Security > App Management, enable MemoryDeck, and try again.",
            target_app.display()
        );
    }
    anyhow::anyhow!("Could not update {}: {err}", target_app.display())
}

/// Resolve the target `.app` installation path cleanly without creating split-brain duplicate copies.
pub fn resolve_install_app_path() -> Result<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        let exe_str = exe.to_string_lossy();
        let is_translocated =
            exe_str.contains("/AppTranslocation/") || exe_str.starts_with("/Volumes/");
        if !is_translocated {
            if let Some(macos_dir) = exe.parent() {
                if macos_dir.file_name().and_then(|s| s.to_str()) == Some("MacOS") {
                    if let Some(contents_dir) = macos_dir.parent() {
                        if contents_dir.file_name().and_then(|s| s.to_str()) == Some("Contents") {
                            if let Some(app_bundle) = contents_dir.parent() {
                                if app_bundle.extension().and_then(|s| s.to_str()) == Some("app") {
                                    let parent = app_bundle
                                        .parent()
                                        .context("Invalid app bundle parent directory")?;
                                    if dir_is_writable(parent) {
                                        return Ok(app_bundle.to_path_buf());
                                    }
                                    anyhow::bail!(
                                        "MemoryDeck does not have permission to update {} automatically. Ask an administrator or download the update from the Release page.",
                                        app_bundle.display()
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Running outside a `.app` bundle (CLI or App Translocation): update existing install first
    let system_app = PathBuf::from("/Applications/MemoryDeck.app");
    let user_apps = home_dir().join("Applications");
    let user_app = user_apps.join("MemoryDeck.app");

    if system_app.exists() {
        if dir_is_writable(Path::new("/Applications")) {
            return Ok(system_app);
        }
        anyhow::bail!(
            "MemoryDeck is installed in /Applications but your account cannot write there. Ask an administrator or download the update from the Release page."
        );
    }
    if user_app.exists() {
        if dir_is_writable(&user_apps) {
            return Ok(user_app);
        }
    }

    if dir_is_writable(Path::new("/Applications")) {
        return Ok(system_app);
    }
    fs::create_dir_all(&user_apps)
        .with_context(|| format!("Cannot create {}", user_apps.display()))?;
    if dir_is_writable(&user_apps) {
        return Ok(user_app);
    }

    anyhow::bail!(
        "Neither /Applications nor ~/Applications is writable. Move MemoryDeck to Applications or ask an administrator."
    )
}

fn pid_is_alive(pid: u32) -> bool {
    Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Clean up stale temp folders / staging bundles left by any prior crashed update.
fn prune_stale_update_artifacts(updates_root: &Path, target_parent: &Path) {
    if let Ok(entries) = fs::read_dir(updates_root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let dead = name
                .rsplit('_')
                .next()
                .and_then(|s| s.parse::<u32>().ok())
                .map(|pid| !pid_is_alive(pid))
                .unwrap_or(true);
            if dead {
                let mnt = p.join("mnt");
                if mnt.is_dir() {
                    let _ = Command::new("/usr/bin/hdiutil")
                        .args(["detach", "-force", "-quiet"])
                        .arg(&mnt)
                        .stdin(Stdio::null())
                        .output();
                }
                let _ = fs::remove_dir_all(&p);
            }
        }
    }
    if let Ok(entries) = fs::read_dir(target_parent) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(".MemoryDeck.app.updating.")
                || name.starts_with(".MemoryDeck.app.previous.")
            {
                let pid_opt = name.split('.').nth(4).and_then(|s| s.parse::<u32>().ok());
                let dead = pid_opt.map(|pid| !pid_is_alive(pid)).unwrap_or(true);
                if dead {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
    }
}

struct DmgMountGuard {
    mount_point: PathBuf,
    temp_dir: PathBuf,
    mounted: bool,
}

impl Drop for DmgMountGuard {
    fn drop(&mut self) {
        if self.mounted {
            let _ = Command::new("/usr/bin/hdiutil")
                .args(["detach", "-force", "-quiet"])
                .arg(&self.mount_point)
                .stdin(Stdio::null())
                .output();
        }
        let _ = fs::remove_dir_all(&self.temp_dir);
    }
}

struct InFlightGuard;
impl Drop for InFlightGuard {
    fn drop(&mut self) {
        INSTALL_IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

/// Extract `<key>CFBundleShortVersionString</key><string>...</string>` from an XML Info.plist.
pub fn extract_plist_short_version(plist_raw: &str) -> Option<String> {
    let key_idx = plist_raw.find("<key>CFBundleShortVersionString</key>")?;
    let after_key = &plist_raw[key_idx + "<key>CFBundleShortVersionString</key>".len()..];
    let str_start = after_key.find("<string>")? + "<string>".len();
    let rest = &after_key[str_start..];
    let str_end = rest.find("</string>")?;
    Some(rest[..str_end].trim().to_string())
}

fn verify_mounted_app_bundle(app_path: &Path, expected_version: &str) -> Result<()> {
    let meta = fs::symlink_metadata(app_path).context("MemoryDeck.app missing inside update image")?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        anyhow::bail!("Invalid MemoryDeck.app inside update image");
    }
    let canon_app = fs::canonicalize(app_path)?;

    // Reject symlinks on core bundle directories & Info.plist
    for core_rel in ["Contents", "Contents/MacOS", "Contents/Info.plist"] {
        let p = app_path.join(core_rel);
        let m = fs::symlink_metadata(&p)
            .with_context(|| format!("Update bundle missing required path '{core_rel}'"))?;
        if m.file_type().is_symlink() {
            anyhow::bail!("Update bundle path '{core_rel}' must not be a symlink");
        }
    }

    // Walk the entire bundle to ensure zero symlinks escape `canon_app`
    for entry in WalkDir::new(app_path).follow_links(false).into_iter() {
        let entry = entry.context("Failed scanning update bundle contents")?;
        if entry.file_type().is_symlink() {
            let resolved = fs::canonicalize(entry.path())
                .with_context(|| format!("Broken symlink inside update bundle: {}", entry.path().display()))?;
            if !resolved.starts_with(&canon_app) {
                anyhow::bail!("Update bundle contains symlink escaping app root");
            }
        }
    }

    let plist_path = app_path.join("Contents/Info.plist");
    let plist_raw =
        fs::read_to_string(&plist_path).context("Update bundle missing Contents/Info.plist")?;
    if !plist_raw.contains("<string>dev.memorydeck.desktop</string>") {
        anyhow::bail!("Update bundle identifier mismatch (expected dev.memorydeck.desktop)");
    }
    let bundle_ver = extract_plist_short_version(&plist_raw)
        .context("Update bundle missing CFBundleShortVersionString")?;
    if bundle_ver != expected_version {
        anyhow::bail!(
            "Update bundle version mismatch (expected {expected_version}, found {bundle_ver})"
        );
    }

    for bin_name in ["memorydeck", "memorydeck-cli", "memorydeck-mcp"] {
        let bin_path = app_path.join("Contents/MacOS").join(bin_name);
        let bmeta = fs::symlink_metadata(&bin_path)
            .with_context(|| format!("Update bundle missing required binary '{bin_name}'"))?;
        if bmeta.file_type().is_symlink() || !bmeta.is_file() {
            anyhow::bail!("Update bundle binary '{bin_name}' is not a regular file");
        }
        let canon_bin = fs::canonicalize(&bin_path)?;
        if !canon_bin.starts_with(&canon_app) {
            anyhow::bail!("Update bundle binary '{bin_name}' escapes bundle root");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if bmeta.permissions().mode() & 0o111 == 0 {
                anyhow::bail!("Update bundle binary '{bin_name}' is not executable");
            }
        }
    }
    Ok(())
}

/// Download, SHA-256 verify, codesign-verify, atomically swap `MemoryDeck.app`, refresh helper
/// binaries atomically, and optionally schedule a clean PID-synchronized relaunch.
pub fn download_and_install_update<F>(
    schedule_relaunch: bool,
    mut on_progress: F,
) -> Result<UpdateInstallResult>
where
    F: FnMut(UpdateProgress),
{
    if !cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        anyhow::bail!("One-click updates are currently available on Apple Silicon Macs.");
    }
    if INSTALL_IN_FLIGHT
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        anyhow::bail!("An update is already in progress.");
    }
    let _flight_guard = InFlightGuard;

    let emit = |cb: &mut F, stage: &str, percent: u8, msg: &str| {
        cb(UpdateProgress {
            stage: stage.to_string(),
            percent,
            message: msg.to_string(),
        });
    };

    emit(&mut on_progress, "checking", 5, "Checking latest release…");
    let info = check_for_updates(true)?;
    if !info.update_available {
        if is_newer_version(&info.current_version, &info.latest_version) {
            anyhow::bail!(
                "MemoryDeck {} is still finishing setup on the server. Please try again in a few minutes.",
                info.latest_version
            );
        }
        anyhow::bail!(
            "MemoryDeck {} is already up to date.",
            info.current_version
        );
    }
    if !is_newer_version(&info.current_version, &info.latest_version) {
        anyhow::bail!("Refused downgrade to {}", info.latest_version);
    }
    validate_release_asset_url(&info.download_url, &info.latest_version, &info.asset_name)?;
    validate_release_asset_url(&info.checksum_url, &info.latest_version, "SHA256SUMS.txt")?;

    let target_app = resolve_install_app_path()?;
    let target_parent = target_app
        .parent()
        .context("Invalid target Applications directory")?
        .to_path_buf();

    let updates_root = state_dir().join("updates");
    ensure_private_dir(&updates_root)?;
    prune_stale_update_artifacts(&updates_root, &target_parent);

    let pid = std::process::id();
    let nonce = random_hex(8);
    let temp_dir = updates_root.join(format!("v{}_{}_{pid}", info.latest_version, nonce));
    ensure_private_dir(&temp_dir)?;
    let mount_point = temp_dir.join("mnt");
    ensure_private_dir(&mount_point)?;

    let mut guard = DmgMountGuard {
        mount_point: mount_point.clone(),
        temp_dir: temp_dir.clone(),
        mounted: false,
    };

    // 1. Fetch verified SHA256SUMS.txt first (fail closed if missing)
    emit(
        &mut on_progress,
        "downloading",
        10,
        &format!("Preparing MemoryDeck {}…", info.latest_version),
    );
    let sums_out = Command::new("/usr/bin/curl")
        .args([
            "-fsSL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-redirs",
            "5",
            "--connect-timeout",
            "10",
            "--max-time",
            "20",
            "--max-filesize",
            &MAX_CHECKSUM_BYTES.to_string(),
            &info.checksum_url,
        ])
        .stdin(Stdio::null())
        .output()
        .context("Could not download verification details. Please try again.")?;
    if !sums_out.status.success() {
        anyhow::bail!("This update is still finishing setup on the server. Please try again in a few minutes.");
    }
    let sums_text = String::from_utf8_lossy(&sums_out.stdout);
    let expected_sha = parse_sha256sums(&sums_text, &info.asset_name).context(
        "This update is still finishing setup on the server. Please try again in a few minutes.",
    )?;

    // 2. Download DMG with smooth progress updates & hard byte-size enforcement
    let dmg_path = temp_dir.join(&info.asset_name);
    emit(
        &mut on_progress,
        "downloading",
        16,
        &format!("Downloading MemoryDeck {}…", info.latest_version),
    );

    let mut child = Command::new("/usr/bin/curl")
        .args([
            "-fsSL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-redirs",
            "5",
            "--connect-timeout",
            "15",
            "--max-time",
            "300",
            "--max-filesize",
            &MAX_DMG_BYTES.to_string(),
            "-o",
        ])
        .arg(&dmg_path)
        .arg(&info.download_url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("Could not start update download")?;

    let expected_bytes = info.asset_size_bytes.max(1);
    let mut last_pct = 16u8;
    loop {
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                anyhow::bail!("Download interrupted. Check your internet connection and try again.");
            }
            break;
        }
        if let Ok(m) = fs::metadata(&dmg_path) {
            if m.len() > MAX_DMG_BYTES {
                let _ = child.kill();
                let _ = child.wait();
                anyhow::bail!("Downloaded file exceeded safety size limit.");
            }
            let frac = (m.len() as f64 / expected_bytes as f64).clamp(0.0, 1.0);
            let pct = (16.0 + frac * 54.0).round() as u8;
            if pct > last_pct {
                last_pct = pct;
                let mb = m.len() as f64 / (1024.0 * 1024.0);
                let total_mb = expected_bytes as f64 / (1024.0 * 1024.0);
                let msg = if info.asset_size_bytes > 0 {
                    format!(
                        "Downloading MemoryDeck {} ({:.1} / {:.1} MB)…",
                        info.latest_version, mb, total_mb
                    )
                } else {
                    format!("Downloading MemoryDeck {}…", info.latest_version)
                };
                emit(&mut on_progress, "downloading", pct, &msg);
            }
        }
        std::thread::sleep(Duration::from_millis(120));
    }

    // 3. Verify SHA-256 strictly in pure Rust
    emit(&mut on_progress, "verifying", 74, "Verifying package integrity…");
    let actual_sha = sha256_file_hex(&dmg_path)?;
    if !ct_eq_secret(&actual_sha, &expected_sha) {
        anyhow::bail!("Downloaded update failed integrity check. Please try again.");
    }

    // 4. Mount verified DMG read-only and validate bundle contents
    emit(&mut on_progress, "installing", 80, "Opening update package…");
    let attach = Command::new("/usr/bin/hdiutil")
        .args(["attach", "-mountpoint"])
        .arg(&mount_point)
        .args(["-nobrowse", "-readonly", "-noautoopen", "-quiet"])
        .arg(&dmg_path)
        .stdin(Stdio::null())
        .output()
        .context("Could not mount downloaded update image")?;
    if !attach.status.success() {
        anyhow::bail!("Could not open downloaded update package.");
    }
    guard.mounted = true;

    let mounted_app = mount_point.join("MemoryDeck.app");
    verify_mounted_app_bundle(&mounted_app, &info.latest_version)?;

    // 5. Stage copy into exclusive unguessable directory in target Applications folder + strip quarantine
    emit(
        &mut on_progress,
        "installing",
        86,
        &format!("Installing MemoryDeck {}…", info.latest_version),
    );
    let stage_nonce = random_hex(8);
    let staged_app = target_parent.join(format!(".MemoryDeck.app.updating.{pid}.{stage_nonce}"));
    let prev_app = target_parent.join(format!(".MemoryDeck.app.previous.{pid}.{stage_nonce}"));

    // Atomic directory creation prevents pre-created symlink attacks in group-writable /Applications
    fs::create_dir(&staged_app).map_err(|e| map_app_permission_error(e, &target_app))?;

    let ditto = Command::new("/usr/bin/ditto")
        .arg(&mounted_app)
        .arg(&staged_app)
        .stdin(Stdio::null())
        .output()
        .context("Could not copy updated app bundle")?;
    if !ditto.status.success() {
        let _ = fs::remove_dir_all(&staged_app);
        anyhow::bail!(
            "Could not install update into {}. Check App Management permission in System Settings.",
            target_parent.display()
        );
    }

    // Clear quarantine without following symlinks (`-drs` + `--`)
    let _ = Command::new("/usr/bin/xattr")
        .args(["-drs", "com.apple.quarantine", "--"])
        .arg(&staged_app)
        .stdin(Stdio::null())
        .output();

    // Verify intact macOS code signature BEFORE replacing the installed app
    emit(&mut on_progress, "verifying", 90, "Verifying app signature…");
    let cs = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict", "--"])
        .arg(&staged_app)
        .stdin(Stdio::null())
        .output()
        .context("Could not verify app signature")?;
    if !cs.status.success() {
        let _ = fs::remove_dir_all(&staged_app);
        anyhow::bail!("Update package failed macOS signature verification.");
    }

    // 6. Atomic APFS rename swap with automatic rollback on failure
    let had_existing = target_app.exists();
    if had_existing {
        if let Err(e) = fs::rename(&target_app, &prev_app) {
            let _ = fs::remove_dir_all(&staged_app);
            return Err(map_app_permission_error(e, &target_app));
        }
    }
    if let Err(e) = fs::rename(&staged_app, &target_app) {
        if had_existing && prev_app.exists() {
            let _ = fs::rename(&prev_app, &target_app);
        }
        let _ = fs::remove_dir_all(&staged_app);
        return Err(map_app_permission_error(e, &target_app));
    }
    if prev_app.exists() {
        let _ = fs::remove_dir_all(&prev_app);
    }

    // 7. Refresh helper binaries in ~/.memorydeck/bin atomically (new inode + rename: AMFI-safe, zero ENOENT window)
    emit(&mut on_progress, "installing", 95, "Updating local services…");
    let local_bin_dir = state_dir().join("bin");
    if local_bin_dir.is_dir() {
        for bin_name in ["memorydeck-cli", "memorydeck-mcp"] {
            let src = target_app.join("Contents/MacOS").join(bin_name);
            let dst = local_bin_dir.join(bin_name);
            if src.is_file() {
                let tmp = local_bin_dir.join(format!(".{bin_name}.tmp.{}", random_hex(6)));
                if fs::copy(&src, &tmp).is_ok() {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755));
                    }
                    let _ = Command::new("/usr/bin/xattr")
                        .args(["-ds", "com.apple.quarantine", "--"])
                        .arg(&tmp)
                        .stdin(Stdio::null())
                        .output();
                    if fs::rename(&tmp, &dst).is_err() {
                        let _ = fs::remove_file(&tmp);
                    }
                }
            }
        }
    }

    // Restart local HTTP MCP LaunchAgent cleanly if installed (NEVER touch cloudflared tunnel!)
    let http_plist = home_dir().join("Library/LaunchAgents/dev.memorydeck.http-mcp.plist");
    if http_plist.is_file() {
        if let Ok(uid_out) = Command::new("/usr/bin/id")
            .arg("-u")
            .stdin(Stdio::null())
            .output()
        {
            let uid = String::from_utf8_lossy(&uid_out.stdout).trim().to_string();
            if !uid.is_empty() && uid.chars().all(|c| c.is_ascii_digit()) {
                let _ = Command::new("/bin/launchctl")
                    .args(["kickstart", "-k", &format!("gui/{uid}/dev.memorydeck.http-mcp")])
                    .stdin(Stdio::null())
                    .output();
            }
        }
    }

    // Cleanly detach DMG & remove temp folder before relaunching
    drop(guard);

    // Clear cached check result so next boot re-verifies cleanly
    if let Some(cache) = UPDATE_CACHE.get() {
        if let Ok(mut g) = cache.lock() {
            *g = None;
        }
    }

    let relaunch_scheduled = if schedule_relaunch {
        emit(&mut on_progress, "restarting", 100, "Restarting MemoryDeck…");
        let old_pid = std::process::id().to_string();
        let app_arg = target_app.to_string_lossy().to_string();
        let spawned = Command::new("/bin/sh")
            .args([
                "-c",
                "i=0; while /bin/kill -0 \"$1\" 2>/dev/null && [ \"$i\" -lt 50 ]; do /bin/sleep 0.1; i=$((i+1)); done; exec /usr/bin/open \"$2\"",
                "_",
                &old_pid,
                &app_arg,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        spawned.is_ok()
    } else {
        emit(
            &mut on_progress,
            "done",
            100,
            &format!("MemoryDeck {} installed.", info.latest_version),
        );
        false
    };

    Ok(UpdateInstallResult {
        installed_version: info.latest_version,
        install_path: target_app.to_string_lossy().to_string(),
        relaunch_scheduled,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_parsing_and_downgrade_protection() {
        assert_eq!(parse_semver("1.0.1"), Some((1, 0, 1)));
        assert_eq!(parse_semver("v1.2.10"), Some((1, 2, 10)));
        assert_eq!(parse_semver("v01.0.0"), None);
        assert_eq!(parse_semver("1.0.0-beta.1"), None);
        assert_eq!(parse_semver("1.0"), None);
        assert_eq!(parse_semver("1.0.0; rm -rf /"), None);

        assert!(is_newer_version("1.0.0", "1.0.1"));
        assert!(is_newer_version("1.0.9", "1.0.10"));
        assert!(is_newer_version("1.9.9", "2.0.0"));
        assert!(!is_newer_version("1.0.1", "1.0.1"));
        assert!(!is_newer_version("1.0.2", "1.0.1"));
    }

    #[test]
    fn test_release_asset_url_origin_and_path_pinning() {
        assert!(validate_release_asset_url(
            "https://github.com/lucaswychan/memory-deck/releases/download/v1.0.2/MemoryDeck_1.0.2_aarch64.dmg",
            "1.0.2",
            "MemoryDeck_1.0.2_aarch64.dmg"
        )
        .is_ok());
        assert!(validate_release_asset_url(
            "https://github.com/lucaswychan/memory-deck/releases/download/v1.0.2/SHA256SUMS.txt",
            "1.0.2",
            "SHA256SUMS.txt"
        )
        .is_ok());

        assert!(validate_release_asset_url(
            "http://github.com/lucaswychan/memory-deck/releases/download/v1.0.2/MemoryDeck_1.0.2_aarch64.dmg",
            "1.0.2",
            "MemoryDeck_1.0.2_aarch64.dmg"
        )
        .is_err());
        assert!(validate_release_asset_url(
            "https://evil.example.com/lucaswychan/memory-deck/releases/download/v1.0.2/MemoryDeck_1.0.2_aarch64.dmg",
            "1.0.2",
            "MemoryDeck_1.0.2_aarch64.dmg"
        )
        .is_err());
        assert!(validate_release_asset_url(
            "https://github.com/attacker/memory-deck/releases/download/v1.0.2/MemoryDeck_1.0.2_aarch64.dmg",
            "1.0.2",
            "MemoryDeck_1.0.2_aarch64.dmg"
        )
        .is_err());
        assert!(validate_release_asset_url(
            "https://user:pass@github.com/lucaswychan/memory-deck/releases/download/v1.0.2/MemoryDeck_1.0.2_aarch64.dmg",
            "1.0.2",
            "MemoryDeck_1.0.2_aarch64.dmg"
        )
        .is_err());
    }

    #[test]
    fn test_sha256sums_parser_and_github_release_parser() {
        let valid_hash = "47bf7f395bc0b08a3e0e004cf553544683f1d376acd7ba21e8abe590902bf40f";
        // Single-token junk line before target entry MUST be skipped, not abort parsing; extra trailing tokens rejected
        let sums = format!(
            "stray_header_token\n\
             {valid_hash}  MemoryDeck_1.0.2_aarch64.dmg extra_token\n\
             {valid_hash}  ./MemoryDeck_1.0.2_aarch64.dmg\n\
             deadbeef  invalid_short.dmg\n"
        );
        assert_eq!(
            parse_sha256sums(&sums, "MemoryDeck_1.0.2_aarch64.dmg").as_deref(),
            Some(valid_hash)
        );
        assert_eq!(parse_sha256sums(&sums, "invalid_short.dmg"), None);
        assert_eq!(parse_sha256sums(&sums, "other.dmg"), None);

        let plist = "<dict><key>CFBundleIdentifier</key><string>dev.memorydeck.desktop</string>\
                     <key>CFBundleShortVersionString</key>\n  <string>1.0.2</string></dict>";
        assert_eq!(extract_plist_short_version(plist).as_deref(), Some("1.0.2"));

        let release_json = serde_json::json!({
            "tag_name": "v1.0.2",
            "name": "MemoryDeck 1.0.2",
            "body": "### What's New\n- Faster updates",
            "draft": false,
            "prerelease": false,
            "published_at": "2026-12-29T12:00:00Z",
            "assets": [
                {
                    "name": "MemoryDeck_1.0.2_aarch64.dmg",
                    "size": 8500000,
                    "browser_download_url": "https://github.com/lucaswychan/memory-deck/releases/download/v1.0.2/MemoryDeck_1.0.2_aarch64.dmg"
                },
                {
                    "name": "SHA256SUMS.txt",
                    "size": 102,
                    "browser_download_url": "https://github.com/lucaswychan/memory-deck/releases/download/v1.0.2/SHA256SUMS.txt"
                }
            ]
        })
        .to_string();

        let info = parse_github_release_json(&release_json, "1.0.1").unwrap();
        assert_eq!(info.latest_version, "1.0.2");
        assert_eq!(info.asset_size_bytes, 8500000);
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            assert!(info.update_available);
        }

        let same = parse_github_release_json(&release_json, "1.0.2").unwrap();
        assert!(!same.update_available);

        let no_sums_json = serde_json::json!({
            "tag_name": "v1.0.2",
            "assets": [{
                "name": "MemoryDeck_1.0.2_aarch64.dmg",
                "size": 8500000,
                "browser_download_url": "https://github.com/lucaswychan/memory-deck/releases/download/v1.0.2/MemoryDeck_1.0.2_aarch64.dmg"
            }]
        })
        .to_string();
        let no_sums = parse_github_release_json(&no_sums_json, "1.0.1").unwrap();
        assert!(!no_sums.update_available);
    }

    #[test]
    fn test_verify_mounted_app_bundle_rejects_version_mismatch_and_escaping_symlink() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("MemoryDeck.app");
        let outside = tmp.path().join("outside.txt");
        fs::write(&outside, "secret").unwrap();
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        fs::write(
            app.join("Contents/Info.plist"),
            "<dict><key>CFBundleIdentifier</key><string>dev.memorydeck.desktop</string>\
             <key>CFBundleShortVersionString</key><string>1.0.2</string></dict>",
        )
        .unwrap();
        for b in ["memorydeck", "memorydeck-cli", "memorydeck-mcp"] {
            let bp = app.join("Contents/MacOS").join(b);
            fs::write(&bp, b"#!/bin/sh\n").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&bp, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }

        // Valid bundle matches expected version
        assert!(verify_mounted_app_bundle(&app, "1.0.2").is_ok());
        // Mismatched version fails closed (prevents infinite update loop)
        assert!(verify_mounted_app_bundle(&app, "1.0.3").is_err());

        // Escaping symlink anywhere inside bundle must be rejected
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, app.join("Contents/evil_link")).unwrap();
            assert!(verify_mounted_app_bundle(&app, "1.0.2").is_err());
        }
    }
}
