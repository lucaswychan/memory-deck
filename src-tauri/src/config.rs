use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

static CONFIG_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn config_mutex() -> &'static Mutex<()> {
    CONFIG_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ChatAppProfileConfig {
    #[serde(default)]
    pub tone_override: String,
    #[serde(default)]
    pub last_synced_hash: String,
    #[serde(default)]
    pub last_synced_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MachineRole {
    PrimaryHistorian,
    SecondaryNode,
}

impl Default for MachineRole {
    fn default() -> Self {
        MachineRole::PrimaryHistorian
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub vault_path: String,
    pub repo_path: String,
    pub machine_role: MachineRole,
    pub hostname: String,
    #[serde(default)]
    pub auto_snapshot_enabled: bool,
    #[serde(default = "default_snapshot_interval")]
    pub auto_snapshot_interval_minutes: u32,
    #[serde(default)]
    pub auto_dream_enabled: bool,
    #[serde(default = "default_dream_hour")]
    pub auto_dream_hour: u8,
    #[serde(default = "default_dream_minute")]
    pub auto_dream_minute: u8,
    #[serde(default)]
    pub dream_agent: String,
    #[serde(default)]
    pub dream_agent_models: BTreeMap<String, String>,
    #[serde(default = "default_syncthing_url")]
    pub syncthing_url: String,
    #[serde(default)]
    pub pinned_paths: Vec<String>,
    #[serde(default)]
    pub chat_app_profiles: BTreeMap<String, ChatAppProfileConfig>,
    #[serde(default)]
    pub keybindings: BTreeMap<String, String>,
    #[serde(default = "default_glass_style")]
    pub glass_style: String,
    #[serde(default = "default_glass_transparency")]
    pub glass_transparency: u8,
    #[serde(default)]
    pub dark_mode: Option<bool>,
}

fn default_glass_style() -> String {
    "clear".to_string()
}

fn default_glass_transparency() -> u8 {
    78
}

fn default_dream_hour() -> u8 {
    3
}

fn default_dream_minute() -> u8 {
    30
}

fn default_snapshot_interval() -> u32 {
    30
}

fn default_syncthing_url() -> String {
    "http://127.0.0.1:8384".to_string()
}

impl Default for AppConfig {
    fn default() -> Self {
        let home = home_dir();
        #[cfg(any(target_os = "ios", target_os = "android"))]
        let vault_path = home.join("Documents/memory").to_string_lossy().to_string();
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        let vault_path = home.join("agent_memory").to_string_lossy().to_string();

        let candidate_repo = home.join("code/memorydeck");
        let repo_path = if candidate_repo.join("src-tauri/Cargo.toml").is_file() {
            candidate_repo.to_string_lossy().to_string()
        } else {
            String::new()
        };

        Self {
            vault_path,
            repo_path,
            machine_role: if cfg!(any(target_os = "ios", target_os = "android")) {
                MachineRole::SecondaryNode
            } else {
                MachineRole::PrimaryHistorian
            },
            hostname: detect_hostname(),
            auto_snapshot_enabled: false,
            auto_snapshot_interval_minutes: 30,
            auto_dream_enabled: false,
            auto_dream_hour: default_dream_hour(),
            auto_dream_minute: default_dream_minute(),
            dream_agent: String::new(),
            dream_agent_models: BTreeMap::new(),
            syncthing_url: default_syncthing_url(),
            pinned_paths: Vec::new(),
            chat_app_profiles: BTreeMap::new(),
            keybindings: BTreeMap::new(),
            glass_style: default_glass_style(),
            glass_transparency: default_glass_transparency(),
            dark_mode: None,
        }
    }
}

/// Create a directory and enforce owner-only `0700` permissions on Unix.
pub fn ensure_private_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Enforce owner-only `0600` permissions on sensitive local files on Unix.
pub fn set_private_file_mode(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
}

pub fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/tmp"))
}

pub fn state_dir() -> PathBuf {
    #[cfg(target_os = "ios")]
    {
        return home_dir().join("Library/Application Support/memorydeck");
    }
    #[cfg(target_os = "android")]
    {
        return home_dir().join("files/memorydeck");
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        home_dir().join(".memorydeck")
    }
}

pub fn backups_root() -> PathBuf {
    state_dir().join("backups")
}

pub fn default_index_dir() -> PathBuf {
    state_dir().join("index")
}

pub fn config_file_path() -> PathBuf {
    state_dir().join("config.json")
}

pub fn detect_hostname() -> String {
    #[cfg(target_os = "ios")]
    {
        return "iphone-ios".to_string();
    }
    #[cfg(target_os = "android")]
    {
        return "android-mobile".to_string();
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        static HOSTNAME_CACHE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        HOSTNAME_CACHE
            .get_or_init(|| {
                if let Ok(out) = Command::new("scutil").args(["--get", "LocalHostName"]).output() {
                    if out.status.success() {
                        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                        if !s.is_empty() {
                            return s;
                        }
                    }
                }
                if let Ok(out) = Command::new("hostname").arg("-s").output() {
                    if out.status.success() {
                        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                        if !s.is_empty() {
                            return s;
                        }
                    }
                }
                "mac-node".to_string()
            })
            .clone()
    }
}

pub fn expand_path(raw: &str, vault_path: Option<&Path>) -> PathBuf {
    let mut s = raw.trim().to_string();
    if let Some(vp) = vault_path {
        s = s.replace("<MEMORY_DIR>", &vp.to_string_lossy());
    }
    if s == "~" {
        return home_dir();
    }
    if let Some(rest) = s.strip_prefix("~/") {
        return home_dir().join(rest);
    }
    if let Some(rest) = s.strip_prefix("$HOME/") {
        return home_dir().join(rest);
    }
    PathBuf::from(s)
}

pub fn load_config_readonly() -> AppConfig {
    let path = config_file_path();
    if let Ok(content) = fs::read_to_string(&path) {
        #[allow(unused_mut)]
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&content) {
            // Canonicalize legacy `ollama:<model>` and agent aliases so UI and runners always agree
            if !cfg.dream_agent.trim().is_empty() {
                let (norm_agent, inline_model) =
                    crate::dream::normalize_dream_agent_and_model(&cfg.dream_agent, None);
                cfg.dream_agent = norm_agent.clone();
                if let Some(m) = inline_model {
                    cfg.dream_agent_models.entry(norm_agent).or_insert(m);
                }
            }
            #[cfg(any(target_os = "ios", target_os = "android"))]
            {
                cfg.vault_path = home_dir()
                    .join("Documents/memory")
                    .to_string_lossy()
                    .to_string();
                cfg.machine_role = MachineRole::SecondaryNode;
            }
            return cfg;
        }
    }
    AppConfig::default()
}

pub fn load_config() -> AppConfig {
    let path = config_file_path();
    if path.is_file() {
        return load_config_readonly();
    }
    let cfg = AppConfig::default();
    let _ = save_config(&cfg);
    cfg
}

pub fn save_config(cfg: &AppConfig) -> Result<()> {
    let _guard = config_mutex()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    save_config_unlocked(cfg)
}

fn save_config_unlocked(cfg: &AppConfig) -> Result<()> {
    let path = config_file_path();
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let content = serde_json::to_string_pretty(cfg)?;
    crate::mobile_vault::atomic_write_text(&path, &format!("{content}\n"))?;
    set_private_file_mode(&path);
    Ok(())
}

/// Atomically serialize read-modify-write mutations to `config.json` across concurrent worker threads.
pub fn update_config<F, T>(mutate: F) -> Result<T>
where
    F: FnOnce(&mut AppConfig) -> Result<T>,
{
    let _guard = config_mutex()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut cfg = load_config_readonly();
    let out = mutate(&mut cfg)?;
    save_config_unlocked(&cfg)?;
    Ok(out)
}

/// Resolve an executable to an absolute path even when launched from a macOS GUI app
/// that does not inherit interactive shell `$PATH`.
pub fn resolve_binary_abs(binary: &str) -> Option<PathBuf> {
    let expanded = expand_path(binary, None);
    if expanded.is_absolute() && expanded.is_file() {
        return Some(expanded);
    }

    let home = home_dir();
    let mut search_dirs: Vec<PathBuf> = vec![
        home.join(".local/bin"),
        home.join(".cargo/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
    ];

    if let Ok(path_env) = std::env::var("PATH") {
        for p in std::env::split_paths(&path_env) {
            if !search_dirs.contains(&p) {
                search_dirs.push(p);
            }
        }
    }

    for dir in search_dirs {
        let candidate = dir.join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_config_keybindings_roundtrip_and_backwards_compat() {
        // Legacy config without `keybindings` field must deserialize with empty map
        let legacy_json = r#"{
            "vault_path": "/tmp/v",
            "repo_path": "",
            "machine_role": "primary_historian",
            "hostname": "test-mac"
        }"#;
        let legacy: AppConfig = serde_json::from_str(legacy_json).unwrap();
        assert!(legacy.keybindings.is_empty());
        assert_eq!(legacy.glass_style, "clear");
        assert_eq!(legacy.glass_transparency, 78);

        // Custom overrides + explicit unbind ("") + Liquid Glass prefs must round-trip cleanly
        let mut cfg = legacy;
        cfg.keybindings.insert("toggle_preview".into(), "Mod+E".into());
        cfg.keybindings.insert("toggle_sidebar".into(), "".into());
        cfg.glass_style = "tinted".into();
        cfg.glass_transparency = 45;
        let serialized = serde_json::to_string_pretty(&cfg).unwrap();
        let reloaded: AppConfig = serde_json::from_str(&serialized).unwrap();
        assert_eq!(reloaded.keybindings.get("toggle_preview").map(|s| s.as_str()), Some("Mod+E"));
        assert_eq!(reloaded.keybindings.get("toggle_sidebar").map(|s| s.as_str()), Some(""));
        assert_eq!(reloaded.glass_style, "tinted");
        assert_eq!(reloaded.glass_transparency, 45);
    }
}
