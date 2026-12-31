use anyhow::Result;
use memorydeck_lib::{
    adapter::{auto_discover_and_sync_all, evaluate_all_agents, sync_agents},
    backup::list_backups,
    cloud_sync::{
        build_cloud_status, is_cloud_configured, load_cloud_credentials, normalize_cloud_mcp_url,
        probe_cloud_mcp, save_cloud_credentials, sync_cloud_bidirectional,
    },
    config::{expand_path, load_config, load_config_readonly, MachineRole},
    dream::{
        build_dream_brief, draft_dream_proposal_with_agent, list_dream_agent_models,
        run_scheduled_dream, stage_deterministic_dream_proposal,
    },
    manifest::{load_manifest, manifest_path, save_manifest},
    mcp::{index_vault_hybrid, live_mcp_search, probe_mcp_health},
    sync_git::{export_bootstrap_secondary_script, run_git_snapshot},
    tunnel::{
        disconnect_direct_tunnel, probe_direct_tunnel_status, setup_cloudflare_guided_cli,
        setup_cloudflare_named_tunnel, setup_tailscale_funnel,
    },
    updater::{check_for_updates, download_and_install_update, CURRENT_APP_VERSION},
    vault::{bootstrap_fresh_vault, compute_budget_metrics},
};
use std::env;
use std::path::PathBuf;

fn print_help() {
    println!(
        "MemoryDeck — One local memory bank & knowledge base for all AI agents and chat apps\n\n\
         Usage:\n\
           memorydeck init [--auto-sync]        Initialize your shared memory folder (and connect detected agents)\n\
           memorydeck auto-sync                 Detect and connect installed AI coding agents\n\
           memorydeck status                    Show connected agents and context budget\n\
           memorydeck sync [agent_id]           Repair symlinks and live memory links\n\
           memorydeck search <query>            Search shared memory (keyword + optional semantic vectors)\n\
           memorydeck reindex                   Rebuild local search index\n\
           memorydeck health-check              Probe local live memory server handshake\n\
           memorydeck snapshot [--message msg]  Create a Git snapshot on Primary Mac\n\
           memorydeck dream [--scheduled | --deep | --stage | --models <agent> | --agent <id> [--model <m>]]  Run Dream/Deep Dream consolidation or list models\n\
           memorydeck export-bootstrap          Export Companion Mac setup script\n\
           memorydeck cloud-connect --url <URL> [--token <TOK> | --token-stdin]  Connect Cloud MCP, migrate agents & sync notes\n\
           memorydeck cloud-sync                Run two-way sync between local Markdown & Cloud MCP\n\
           memorydeck cloud-status              Show Cloud MCP connection & sync status\n\
           memorydeck cloud-disconnect          Switch local agents back to local Rust MCP\n\
           memorydeck tunnel <status|cloudflare|cloudflare-login|tailscale|off>  Configure Direct Mac Tunnel (Cloudflare Named Tunnel or Tailscale Funnel)\n\
           memorydeck backups                   List automatic configuration & note backups\n\
           memorydeck update [--check]          Check for or install the latest verified MemoryDeck release\n\
           memorydeck --version                 Print installed MemoryDeck version\n\
           memorydeck --help                    Show this help message"
    );
}

fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("status");

    // Read-only help & version flags: exit 0 cleanly with ZERO side-effect config writes!
    if matches!(cmd, "-h" | "--help" | "help") {
        print_help();
        return Ok(());
    }
    if matches!(cmd, "-V" | "--version" | "version") {
        println!("MemoryDeck {CURRENT_APP_VERSION}");
        return Ok(());
    }

    if cmd == "update" {
        let check_only = args.iter().any(|a| a == "--check");
        let info = check_for_updates(true)?;
        if check_only {
            println!("{}", serde_json::to_string_pretty(&info)?);
            return Ok(());
        }
        if !info.update_available {
            if memorydeck_lib::updater::is_newer_version(
                &info.current_version,
                &info.latest_version,
            ) {
                if !info.supported_arch {
                    println!(
                        "MemoryDeck {} is available at {} (one-click updates require Apple Silicon).",
                        info.latest_version, info.release_page_url
                    );
                } else {
                    println!(
                        "MemoryDeck {} is still finishing setup on GitHub. Try again in a few minutes.",
                        info.latest_version
                    );
                }
            } else {
                println!("MemoryDeck {} is already up to date.", info.current_version);
            }
            return Ok(());
        }
        println!(
            "Updating MemoryDeck {} -> {}...",
            info.current_version, info.latest_version
        );
        let res = download_and_install_update(false, |p| {
            println!("  [{:>3}%] {}", p.percent, p.message);
        })?;
        println!(
            "Installed MemoryDeck {} at {}",
            res.installed_version, res.install_path
        );
        let gui_running = std::process::Command::new("/usr/bin/pgrep")
            .args(["-x", "memorydeck"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if gui_running {
            println!("Note: Quit and reopen MemoryDeck to run the updated version.");
        }
        return Ok(());
    }

    // Read-only commands never create ~/.memorydeck/config.json as a side effect
    let is_write_cmd = matches!(
        cmd,
        "init"
            | "auto-sync"
            | "sync"
            | "reindex"
            | "snapshot"
            | "export-bootstrap"
            | "cloud-connect"
            | "cloud-sync"
            | "cloud-disconnect"
    );
    let cfg = if is_write_cmd {
        load_config()
    } else {
        load_config_readonly()
    };
    let vault = PathBuf::from(&cfg.vault_path);
    let repo_opt = if cfg.repo_path.trim().is_empty() {
        None
    } else {
        Some(PathBuf::from(&cfg.repo_path))
    };

    if cmd == "init" {
        let quiet = args.iter().any(|a| a == "--quiet" || a == "-q");
        let auto_sync = args.iter().any(|a| a == "--auto-sync");
        let created = bootstrap_fresh_vault(&vault, &cfg.hostname)?;
        if !quiet {
            if created {
                println!("Initialized MemoryDeck shared memory at {}", vault.display());
            } else {
                println!("MemoryDeck shared memory already exists at {}", vault.display());
            }
        }
        if auto_sync {
            let rep = auto_discover_and_sync_all(&vault, repo_opt.as_deref())?;
            if !quiet {
                println!(
                    "Connected {} detected agent(s) ({} backups, {} errors)",
                    rep.synced_agents, rep.backed_up_files, rep.errors
                );
            }
        }
        return Ok(());
    }

    if cmd == "auto-sync" {
        if !manifest_path(&vault).is_file() {
            let _ = bootstrap_fresh_vault(&vault, &cfg.hostname)?;
        }
        let report = auto_discover_and_sync_all(&vault, repo_opt.as_deref())?;
        println!(
            "Detected & synced {} agent(s) | backups: {} | errors: {}",
            report.synced_agents, report.backed_up_files, report.errors
        );
        if report.errors > 0 {
            std::process::exit(1);
        }
        return Ok(());
    }

    if !manifest_path(&vault).is_file() {
        eprintln!(
            "No MemoryDeck folder found at {}. Run `memorydeck init --auto-sync` to set up in 5 seconds.",
            vault.display()
        );
        std::process::exit(1);
    }

    let manifest = load_manifest(&vault)?;

    match cmd {
        "status" => {
            let cards = evaluate_all_agents(&vault, repo_opt.as_deref(), &manifest);
            let budgets = compute_budget_metrics(&vault, &manifest);
            let role_label = match cfg.machine_role {
                MachineRole::PrimaryHistorian => "Primary Mac",
                MachineRole::SecondaryNode => "Companion Mac",
            };
            let hermes_enabled = cards.iter().any(|c| c.id == "hermes" && c.enabled);
            println!("MemoryDeck ({} — {})", cfg.hostname, role_label);
            println!("Folder: {} | Search: {}", vault.display(), manifest.mcp_server.engine);
            if hermes_enabled {
                println!(
                    "Context: {} tok/turn (Rules {}t + Tools {}t) | Hermes MEMORY {}/{} | USER {}/{}",
                    budgets.total_per_turn_tokens_est,
                    budgets.agents_md_tokens_est,
                    budgets.mcp_schema_tokens_est,
                    budgets.hermes_memory_chars,
                    budgets.hermes_memory_limit,
                    budgets.hermes_user_chars,
                    budgets.hermes_user_limit
                );
            } else {
                println!(
                    "Context: {} tok/turn (Rules {}t + Tools {}t)",
                    budgets.total_per_turn_tokens_est,
                    budgets.agents_md_tokens_est,
                    budgets.mcp_schema_tokens_est
                );
            }
            println!("\nAgents:");
            for c in cards {
                if !c.enabled {
                    let state = if c.detected {
                        "detected, not connected yet"
                    } else {
                        "not installed"
                    };
                    println!("  [OFF     ] {:<20} ({state})", c.display_name);
                } else {
                    println!(
                        "  [{:<8}] {:<20} detected={:<5} rules={:<5} skills={:<5} mem={:<5} link={:<5} | {}",
                        c.overall_status.to_uppercase(),
                        c.display_name,
                        c.detected,
                        c.rules_status,
                        c.skills_status,
                        c.memory_status,
                        c.mcp_status,
                        c.mcp_detail
                    );
                }
            }
        }
        "sync" => {
            let only = args.get(1).map(|s| s.as_str());
            let report = sync_agents(&vault, repo_opt.as_deref(), &manifest, only)?;
            let bkp_label = report.backup_id.as_deref().unwrap_or("none");
            println!(
                "Synced {} agent(s) | backups: {} ({bkp_label}) | warnings: {} | errors: {}",
                report.synced_agents, report.backed_up_files, report.warnings, report.errors
            );
            for log in report.logs {
                println!(
                    "  [{}] {}:{} -> {}",
                    log.status.to_uppercase(),
                    log.agent_id,
                    log.category,
                    log.message
                );
            }
            if report.errors > 0 {
                std::process::exit(1);
            }
        }
        "reindex" => {
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let stats = index_vault_hybrid(
                &vault,
                &index_dir,
                Some(&manifest.mcp_server.ollama_url),
                Some(&manifest.mcp_server.embedding_model),
            )?;
            println!("{}", serde_json::to_string_pretty(&stats)?);
        }
        "health-check" => {
            let health = probe_mcp_health(&vault, repo_opt.as_deref(), &manifest.mcp_server);
            println!("{}", serde_json::to_string_pretty(&health)?);
            if !health.reachable {
                std::process::exit(1);
            }
        }
        "search" => {
            let query = args[1..].join(" ");
            if query.trim().is_empty() {
                anyhow::bail!("Usage: memorydeck search <query>");
            }
            let res = live_mcp_search(&vault, repo_opt.as_deref(), &manifest.mcp_server, &query)?;
            println!("{}", serde_json::to_string_pretty(&res)?);
        }
        "snapshot" => {
            let mut agent = "memorydeck".to_string();
            let mut msg: Option<String> = None;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--agent" if i + 1 < args.len() => {
                        agent = args[i + 1].clone();
                        i += 2;
                    }
                    "--message" if i + 1 < args.len() => {
                        msg = Some(args[i + 1].clone());
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            if is_cloud_configured() && manifest.mcp_server.engine == "remote-http" {
                let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
                match sync_cloud_bidirectional(
                    &vault,
                    &index_dir,
                    Some(&manifest.mcp_server.ollama_url),
                    Some(&manifest.mcp_server.embedding_model),
                ) {
                    Ok(cs) if cs.pushed > 0 || cs.pulled > 0 => {
                        println!("Cloud MCP sync before snapshot: {}", cs.summary);
                    }
                    Ok(_) => {}
                    Err(e) => {
                        eprintln!("[WARN] Pre-snapshot Cloud MCP sync skipped: {e}");
                    }
                }
            }
            let out = run_git_snapshot(&cfg, &agent, msg.as_deref())?;
            println!("{out}");
        }
        "dream" => {
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let mut scheduled = false;
            let mut deep = false;
            let mut stage = false;
            let mut models_arg: Option<String> = None;
            let mut agent_arg: Option<String> = None;
            let mut model_arg: Option<String> = None;

            let mut i = 1usize;
            while i < args.len() {
                match args[i].as_str() {
                    "--scheduled" => {
                        scheduled = true;
                        i += 1;
                    }
                    "--deep" => {
                        deep = true;
                        i += 1;
                    }
                    "--stage" => {
                        stage = true;
                        i += 1;
                    }
                    "--models" => {
                        let val = args
                            .get(i + 1)
                            .filter(|v| !v.starts_with('-'))
                            .ok_or_else(|| anyhow::anyhow!("--models requires an agent ID"))?;
                        models_arg = Some(val.clone());
                        i += 2;
                    }
                    "--agent" => {
                        let val = args
                            .get(i + 1)
                            .filter(|v| !v.starts_with('-'))
                            .ok_or_else(|| anyhow::anyhow!("--agent requires an agent ID"))?;
                        agent_arg = Some(val.clone());
                        i += 2;
                    }
                    "--model" => {
                        let val = args
                            .get(i + 1)
                            .filter(|v| !v.starts_with('-'))
                            .ok_or_else(|| anyhow::anyhow!("--model requires a model ID"))?;
                        model_arg = Some(val.clone());
                        i += 2;
                    }
                    other => anyhow::bail!("Unknown flag for `memorydeck dream`: {other}"),
                }
            }

            if let Some(target_agent) = models_arg {
                let res = list_dream_agent_models(&index_dir, &manifest, &target_agent, true)?;
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else if scheduled {
                let summary = run_scheduled_dream(&vault, &index_dir, &cfg, &manifest)?;
                println!("{summary}");
            } else if deep || agent_arg.is_some() || model_arg.is_some() {
                let prop = draft_dream_proposal_with_agent(
                    &vault,
                    &index_dir,
                    &cfg,
                    &manifest,
                    agent_arg.as_deref(),
                    model_arg.as_deref(),
                    deep,
                )?;
                if prop.hunks.is_empty() {
                    println!("No edits needed via {}: {}", prop.generator, prop.summary);
                } else {
                    println!(
                        "Staged {} via {} ({} hunk(s)): {}",
                        prop.id,
                        prop.generator,
                        prop.hunks.len(),
                        prop.summary
                    );
                }
            } else if stage {
                match stage_deterministic_dream_proposal(&vault, &index_dir, &cfg, &manifest)? {
                    Some(prop) => println!("Staged {} ({} hunk(s))", prop.id, prop.hunks.len()),
                    None => println!("Memory consolidation check clean (0 auto-fix hunks staged)"),
                }
            } else {
                let brief = build_dream_brief(&vault, &index_dir, &cfg, &manifest);
                println!("{}", serde_json::to_string_pretty(&brief)?);
            }
        }
        "export-bootstrap" => {
            let p = export_bootstrap_secondary_script(&cfg, &manifest)?;
            println!("Exported Companion Mac setup script to: {}", p.display());
        }
        "backups" => {
            let list = list_backups()?;
            for b in list {
                println!("  {} ({}) — {} file(s)", b.id, b.label, b.file_count);
            }
        }
        "cloud-status" => {
            let st = build_cloud_status(
                manifest.mcp_server.engine == "remote-http",
                manifest.mcp_server.remote_url.as_deref(),
            );
            println!("{}", serde_json::to_string_pretty(&st)?);
        }
        "cloud-connect" => {
            let mut url_arg = String::new();
            let mut token_arg = String::new();
            let mut read_stdin = false;
            let mut skip_sync = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--url" if i + 1 < args.len() => {
                        url_arg = args[i + 1].clone();
                        i += 2;
                    }
                    "--token" if i + 1 < args.len() => {
                        token_arg = args[i + 1].clone();
                        i += 2;
                    }
                    "--token-stdin" => {
                        read_stdin = true;
                        i += 1;
                    }
                    "--no-sync" => {
                        skip_sync = true;
                        i += 1;
                    }
                    _ => i += 1,
                }
            }
            if read_stdin {
                use std::io::Read;
                let mut buf = String::new();
                std::io::stdin().read_to_string(&mut buf)?;
                token_arg = buf.trim().to_string();
            }
            let mut creds = load_cloud_credentials();
            if url_arg.trim().is_empty() {
                url_arg = creds.url.clone();
            }
            if token_arg.trim().is_empty() {
                token_arg = creds.token.clone();
            }
            let norm_url = normalize_cloud_mcp_url(&url_arg)?;
            if token_arg.trim().is_empty() {
                anyhow::bail!("Provide --token <mdk_...> or pipe via --token-stdin");
            }
            let probe = probe_cloud_mcp(&norm_url, &token_arg);
            if !probe.reachable {
                anyhow::bail!("{}", probe.message);
            }
            creds.url = norm_url.clone();
            creds.token = token_arg.trim().to_string();
            save_cloud_credentials(&creds)?;

            let mut updated_manifest = manifest.clone();
            updated_manifest.mcp_server.engine = "remote-http".to_string();
            updated_manifest.mcp_server.remote_url = Some(norm_url.clone());
            save_manifest(&vault, &updated_manifest)?;

            let sync_rep = sync_agents(&vault, repo_opt.as_deref(), &updated_manifest, None)?;
            println!(
                "Cloud MCP verified ({} ms, {} tools) -> migrated {} local agent(s) (backups: {}, errors: {})",
                probe.latency_ms,
                probe.tools.len(),
                sync_rep.synced_agents,
                sync_rep.backed_up_files,
                sync_rep.errors
            );
            if !skip_sync {
                let index_dir = expand_path(&updated_manifest.mcp_server.index_dir, Some(&vault));
                let cs = sync_cloud_bidirectional(
                    &vault,
                    &index_dir,
                    Some(&updated_manifest.mcp_server.ollama_url),
                    Some(&updated_manifest.mcp_server.embedding_model),
                )?;
                println!("Cloud <-> Local sync: {} (errors: {})", cs.summary, cs.errors.len());
                for err in &cs.errors {
                    eprintln!("  [WARN] {err}");
                }
            }
            if sync_rep.errors > 0 {
                std::process::exit(1);
            }
        }
        "cloud-sync" => {
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let cs = sync_cloud_bidirectional(
                &vault,
                &index_dir,
                Some(&manifest.mcp_server.ollama_url),
                Some(&manifest.mcp_server.embedding_model),
            )?;
            println!("{}", serde_json::to_string_pretty(&cs)?);
            if !cs.errors.is_empty() {
                std::process::exit(1);
            }
        }
        "cloud-disconnect" => {
            let mut updated_manifest = manifest.clone();
            updated_manifest.mcp_server.engine = "memorydeck-fts5".to_string();
            save_manifest(&vault, &updated_manifest)?;
            let rep = sync_agents(&vault, repo_opt.as_deref(), &updated_manifest, None)?;
            println!(
                "Switched back to local Rust MCP and re-synced {} agent(s) (backups: {}, errors: {})",
                rep.synced_agents, rep.backed_up_files, rep.errors
            );
            if rep.errors > 0 {
                std::process::exit(1);
            }
        }
        "tunnel" => {
            let sub = args.get(1).map(|s| s.as_str()).unwrap_or("status");
            match sub {
                "status" => {
                    let st = probe_direct_tunnel_status();
                    println!("{}", serde_json::to_string_pretty(&st)?);
                }
                "cloudflare" => {
                    let mut hostname = String::new();
                    let mut token = String::new();
                    let mut token_stdin = false;
                    let mut i = 2;
                    while i < args.len() {
                        match args[i].as_str() {
                            "--hostname" if i + 1 < args.len() => {
                                hostname = args[i + 1].clone();
                                i += 2;
                            }
                            "--token" if i + 1 < args.len() => {
                                token = args[i + 1].clone();
                                i += 2;
                            }
                            "--token-stdin" => {
                                token_stdin = true;
                                i += 1;
                            }
                            _ => i += 1,
                        }
                    }
                    if token_stdin && token.trim().is_empty() {
                        use std::io::Read;
                        let mut buf = String::new();
                        std::io::stdin().read_to_string(&mut buf)?;
                        token = buf.trim().to_string();
                    }
                    if hostname.is_empty() || token.is_empty() {
                        eprintln!(
                            "Usage: memorydeck tunnel cloudflare --hostname <mcp.yourdomain.com> [--token <TOKEN> | --token-stdin]"
                        );
                        std::process::exit(2);
                    }
                    let st = setup_cloudflare_named_tunnel(&vault, &hostname, &token)?;
                    println!("{}", serde_json::to_string_pretty(&st)?);
                }
                "cloudflare-login" => {
                    let mut hostname = String::new();
                    let mut i = 2;
                    while i < args.len() {
                        if args[i] == "--hostname" && i + 1 < args.len() {
                            hostname = args[i + 1].clone();
                            i += 2;
                        } else {
                            i += 1;
                        }
                    }
                    if hostname.is_empty() {
                        eprintln!(
                            "Usage: memorydeck tunnel cloudflare-login --hostname <mcp.yourdomain.com>"
                        );
                        std::process::exit(2);
                    }
                    let st = setup_cloudflare_guided_cli(&vault, &hostname)?;
                    println!("{}", serde_json::to_string_pretty(&st)?);
                }
                "tailscale" => {
                    let st = setup_tailscale_funnel(&vault)?;
                    println!("{}", serde_json::to_string_pretty(&st)?);
                }
                "off" | "disconnect" => {
                    let st = disconnect_direct_tunnel(&vault)?;
                    println!("{}", serde_json::to_string_pretty(&st)?);
                }
                other => {
                    eprintln!(
                        "Unknown tunnel subcommand '{other}'. Use: status | cloudflare | cloudflare-login | tailscale | off"
                    );
                    std::process::exit(2);
                }
            }
        }
        other => {
            eprintln!("Unknown command '{other}'. Run `memorydeck --help` for usage.");
            std::process::exit(2);
        }
    }

    Ok(())
}
