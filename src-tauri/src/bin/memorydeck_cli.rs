use anyhow::Result;
use memorydeck_lib::{
    adapter::{auto_discover_and_sync_all, evaluate_all_agents, sync_agents},
    backup::list_backups,
    config::{expand_path, load_config},
    manifest::{load_manifest, manifest_path},
    mcp::{index_vault_hybrid, live_mcp_search, probe_mcp_health},
    sync_git::{export_bootstrap_secondary_script, run_git_snapshot},
    vault::{bootstrap_fresh_vault, compute_budget_metrics},
};
use std::env;
use std::path::PathBuf;

fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("status");

    let cfg = load_config();
    let vault = PathBuf::from(&cfg.vault_path);
    let repo = PathBuf::from(&cfg.repo_path);

    // Handle zero-config first-run `init` BEFORE loading manifest!
    if cmd == "init" {
        let quiet = args.iter().any(|a| a == "--quiet" || a == "-q");
        let auto_sync = args.iter().any(|a| a == "--auto-sync");
        let created = bootstrap_fresh_vault(&vault, &cfg.hostname)?;
        if !quiet {
            if created {
                println!("Initialized MemoryDeck vault at {}", vault.display());
            } else {
                println!("MemoryDeck vault already exists at {}", vault.display());
            }
        }
        if auto_sync {
            let rep = auto_discover_and_sync_all(&vault, Some(&repo))?;
            if !quiet {
                println!(
                    "Wired {} detected agent(s) ({} backups, {} errors)",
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
        let report = auto_discover_and_sync_all(&vault, Some(&repo))?;
        println!(
            "Auto-discovered & synced {} agent(s) | backups: {} | errors: {}",
            report.synced_agents, report.backed_up_files, report.errors
        );
        if report.errors > 0 {
            std::process::exit(1);
        }
        return Ok(());
    }

    if !manifest_path(&vault).is_file() {
        eprintln!(
            "No MemoryDeck vault found at {}. Run `memorydeck init --auto-sync` to set up in 5 seconds.",
            vault.display()
        );
        std::process::exit(1);
    }

    let manifest = load_manifest(&vault)?;

    match cmd {
        "status" => {
            let cards = evaluate_all_agents(&vault, Some(&repo), &manifest);
            let budgets = compute_budget_metrics(&vault, &manifest);
            println!("MemoryDeck — {} ({:?})", cfg.hostname, cfg.machine_role);
            println!("Vault: {} | MCP: {}", vault.display(), manifest.mcp_server.engine);
            println!(
                "Context: {} tok/turn (AGENTS {}t + MCP {}t) | Hermes MEMORY {}/{} | USER {}/{}",
                budgets.total_per_turn_tokens_est,
                budgets.agents_md_tokens_est,
                budgets.mcp_schema_tokens_est,
                budgets.hermes_memory_chars,
                budgets.hermes_memory_limit,
                budgets.hermes_user_chars,
                budgets.hermes_user_limit
            );
            println!("\nAgents:");
            for c in cards {
                println!(
                    "  [{:<8}] {:<20} detected={:<5} rules={:<5} skills={:<5} mem={:<5} mcp={:<5} | {}",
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
        "sync" => {
            let only = args.get(1).map(|s| s.as_str());
            let report = sync_agents(&vault, Some(&repo), &manifest, only)?;
            println!(
                "Synced {} agent(s) | backups: {} ({:?}) | warnings: {} | errors: {}",
                report.synced_agents,
                report.backed_up_files,
                report.backup_id,
                report.warnings,
                report.errors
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
            let health = probe_mcp_health(&vault, Some(&repo), &manifest.mcp_server);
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
            let res = live_mcp_search(&vault, Some(&repo), &manifest.mcp_server, &query)?;
            println!("{}", serde_json::to_string_pretty(&res)?);
        }
        "snapshot" => {
            let mut agent = "historian".to_string();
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
        "export-bootstrap" => {
            let p = export_bootstrap_secondary_script(&cfg, &manifest)?;
            println!("Exported secondary Mac bootstrap script to: {}", p.display());
        }
        "backups" => {
            let list = list_backups()?;
            for b in list {
                println!("  {} ({}) — {} file(s)", b.id, b.label, b.file_count);
            }
        }
        other => {
            eprintln!(
                "Unknown command '{other}'. Valid: init [--auto-sync] | status | sync [agent_id] | auto-sync | reindex | health-check | search <query> | snapshot | export-bootstrap | backups"
            );
            std::process::exit(2);
        }
    }

    Ok(())
}
