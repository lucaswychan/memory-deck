#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const args = process.argv.slice(2);
const cmd = args[0] ?? "";

function findBinary(name) {
  const candidates = [
    `/Applications/MemoryDeck.app/Contents/MacOS/${name}`,
    join(homedir(), `Applications/MemoryDeck.app/Contents/MacOS/${name}`),
    join(homedir(), `.memorydeck/bin/${name}`),
    join(repoRoot, `src-tauri/target/release/${name}`),
    join(repoRoot, `src-tauri/target/debug/${name}`),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function runInstall(extraArgs = []) {
  if (process.platform !== "darwin") {
    console.error("MemoryDeck desktop is currently macOS-only.");
    process.exit(1);
  }
  const localScript = join(repoRoot, "install.sh");
  const res = existsSync(localScript)
    ? spawnSync("bash", [localScript, ...extraArgs], { stdio: "inherit" })
    : spawnSync(
        "bash",
        [
          "-c",
          'curl -fsSL --proto "=https" --proto-redir "=https" https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh | bash -s -- "$@"',
          "_",
          ...extraArgs,
        ],
        { stdio: "inherit" }
      );
  process.exit(res.status ?? 0);
}

function printHelp() {
  console.log(`MemoryDeck — One local Markdown memory bank for every AI coding agent and chat app

Usage:
  memorydeck install                   Install or upgrade MemoryDeck.app on macOS
  memorydeck update [--check]          Check for or install the latest verified release
  memorydeck open                      Launch MemoryDeck.app
  memorydeck init [--auto-sync]        Initialize shared memory folder (and connect detected agents)
  memorydeck auto-sync                 Detect and connect every installed AI agent
  memorydeck status                    Show connected agents and context budget
  memorydeck sync [agent_id]           Repair symlinks and live memory configs
  memorydeck search "<query>"          Search shared memory (keyword + optional Ollama vectors)
  memorydeck reindex                   Rebuild local search index
  memorydeck health-check              Probe local live memory server handshake
  memorydeck snapshot [message]        Create a Git snapshot on Primary Mac
  memorydeck mcp [--http --port 7842]  Start memorydeck-mcp (stdio or Streamable HTTP)
`);
}

if (cmd === "-h" || cmd === "--help" || cmd === "help") {
  printHelp();
  process.exit(0);
}

if (cmd === "install") {
  runInstall(args.slice(1));
}

if (cmd === "open") {
  const appPath = existsSync("/Applications/MemoryDeck.app")
    ? "/Applications/MemoryDeck.app"
    : join(homedir(), "Applications/MemoryDeck.app");
  if (!existsSync(appPath)) {
    console.error("MemoryDeck.app is not installed yet. Run `memorydeck install`.");
    process.exit(1);
  }
  const res = spawnSync("open", ["-a", appPath], { stdio: "inherit" });
  process.exit(res.status ?? 0);
}

if (cmd === "mcp") {
  const mcpBin = findBinary("memorydeck-mcp");
  if (!mcpBin) {
    console.error("memorydeck-mcp not found. Run `memorydeck install` first.");
    process.exit(1);
  }
  const res = spawnSync(mcpBin, args.slice(1), { stdio: "inherit" });
  process.exit(res.status ?? 0);
}

let cliBin = findBinary("memorydeck-cli");
if (!cliBin) {
  if (process.platform === "darwin" && (cmd === "" || cmd === "init" || cmd === "auto-sync")) {
    console.log("MemoryDeck is not installed yet — running macOS installer...");
    runInstall([]);
  }
  console.error("MemoryDeck is not installed yet. Run:\n  npx github:lucaswychan/memory-deck install");
  process.exit(1);
}

const passArgs = args.length === 0 ? ["status"] : args;
const res = spawnSync(cliBin, passArgs, { stdio: "inherit" });
process.exit(res.status ?? 0);
