use chrono::Local;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
pub struct VaultChangeEvent {
    pub kind: String,
    pub paths: Vec<String>,
    pub timestamp: String,
}

pub fn start_vault_watcher(app: AppHandle, vault_path: PathBuf) {
    thread::spawn(move || {
        let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
        let mut watcher = match RecommendedWatcher::new(
            move |res| {
                let _ = tx.send(res);
            },
            notify::Config::default().with_poll_interval(Duration::from_secs(2)),
        ) {
            Ok(w) => w,
            Err(_) => return,
        };

        if watcher.watch(&vault_path, RecursiveMode::Recursive).is_err() {
            return;
        }

        let mut last_emit = Instant::now() - Duration::from_secs(10);
        let mut pending_paths: Vec<String> = Vec::new();
        let mut last_kind = String::from("modify");

        loop {
            match rx.recv_timeout(Duration::from_millis(450)) {
                Ok(Ok(event)) => {
                    for p in &event.paths {
                        let s = p.to_string_lossy();
                        if s.contains("/.git/")
                            || s.contains("/.obsidian/")
                            || s.contains("/.trash/")
                            || s.ends_with(".DS_Store")
                        {
                            continue;
                        }
                        if let Ok(rel) = p.strip_prefix(&vault_path) {
                            let rel_s = rel.to_string_lossy().to_string();
                            if !pending_paths.contains(&rel_s) {
                                pending_paths.push(rel_s);
                            }
                        }
                    }
                    last_kind = format!("{:?}", event.kind);
                    if !pending_paths.is_empty() && last_emit.elapsed() >= Duration::from_millis(650) {
                        let payload = VaultChangeEvent {
                            kind: last_kind.clone(),
                            paths: std::mem::take(&mut pending_paths),
                            timestamp: Local::now().to_rfc3339(),
                        };
                        let _ = app.emit("vault-changed", payload);
                        last_emit = Instant::now();
                    }
                }
                Ok(Err(_)) => {}
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !pending_paths.is_empty() {
                        let payload = VaultChangeEvent {
                            kind: last_kind.clone(),
                            paths: std::mem::take(&mut pending_paths),
                            timestamp: Local::now().to_rfc3339(),
                        };
                        let _ = app.emit("vault-changed", payload);
                        last_emit = Instant::now();
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });
}
