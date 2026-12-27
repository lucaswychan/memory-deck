use anyhow::Result;
use memorydeck_lib::{
    adapter::{auto_discover_and_sync_all, evaluate_all_agents, sync_agents},
    backup::list_backups,
    config::{expand_path, load_config, load_config_readonly, MachineRole},
    dream::{
        build_dream_brief, draft_dream_proposal_with_agent, stage_deterministic_dream_proposal,
    },
    manifest::{load_manifest, manifest_path},
    mcp::{index_vault_hybrid, live_mcp_search, probe_mcp_health},
    sync_git::{export_bootstrap_secondary_script, run_git_snapshot},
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
           memorydeck dream [--stage | --agent <id>]  Inspect or stage consolidation via any agent\n\
           memorydeck export-bootstrap          Export Companion Mac setup script\n\
           memorydeck backups                   List automatic configuration & note backups\n\
           memorydeck --help                    Show this help message"
    );
}

fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("status");

    // Read-only help flag: exit 0 cleanly with ZERO side-effect config writes!
    if matches!(cmd, "-h" | "--help" | "help") {
        print_help();
        return Ok(());
    }

    // Read-only commands never create ~/.memorydeck/config.json as a side effect
    let is_write_cmd = matches!(cmd, "init" | "auto-sync" | "sync" | "reindex" | "snapshot" | "export-bootstrap");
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
            let out = run_git_snapshot(&cfg, &agent, msg.as_deref())?;
            println!("{out}");
        }
        "dream" => {
            let index_dir = expand_path(&manifest.mcp_server.index_dir, Some(&vault));
            let stage = args.iter().any(|a| a == "--stage");
            let agent_arg = args
                .windows(2)
                .find(|w| w[0] == "--agent")
                .map(|w| w[1].clone());
            if let Some(agent_id) = agent_arg {
                let prop = draft_dream_proposal_with_agent(
                    &vault,
                    &index_dir,
                    &cfg,
                    &manifest,
                    Some(&agent_id),
                )?;
                println!(
                    "Staged {} via {} ({} hunk(s)): {}",
                    prop.id,
                    prop.generator,
                    prop.hunks.len(),
                    prop.summary
                );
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
        other => {
            eprintln!("Unknown command '{other}'. Run `memorydeck --help` for usage.");
            std::process::exit(2);
        }
    }

    Ok(())
}
