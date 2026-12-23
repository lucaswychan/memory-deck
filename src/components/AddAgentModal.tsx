import React, { useState } from "react";
import { X } from "lucide-react";
import type { AgentAdapter } from "../types";

interface AddAgentModalProps {
  onClose: () => void;
  onSave: (adapter: AgentAdapter) => Promise<void>;
}

export function AddAgentModal({ onClose, onSave }: AddAgentModalProps) {
  const [id, setId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [icon, setIcon] = useState("terminal");
  const [detectPaths, setDetectPaths] = useState("~/.my-agent");
  const [detectCli, setDetectCli] = useState("");
  const [rulesMode, setRulesMode] = useState("symlink");
  const [rulesTargets, setRulesTargets] = useState("~/.my-agent/AGENTS.md");
  const [skillsMode, setSkillsMode] = useState("per_skill_symlink");
  const [skillsTargets, setSkillsTargets] = useState("~/.my-agent/skills");
  const [yamlPath, setYamlPath] = useState("skills.external_dirs");
  const [mcpPath, setMcpPath] = useState("~/.my-agent/mcp.json");
  const [mcpFormat, setMcpFormat] = useState("json");
  const [mcpRootKey, setMcpRootKey] = useState("mcpServers");
  const [mcpStyle, setMcpStyle] = useState("standard");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const splitLines = (v: string) =>
    v
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = id
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, "-");
    if (!cleanId || !displayName.trim()) {
      setError("Agent ID and Display Name are required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const adapter: AgentAdapter = {
        id: cleanId,
        display_name: displayName.trim(),
        icon,
        enabled: true,
        detect_paths: splitLines(detectPaths),
        detect_cli: detectCli.trim() || null,
        rules_mapping: {
          mode: rulesMode,
          source: "AGENTS.md",
          targets: rulesMode === "none" ? [] : splitLines(rulesTargets),
        },
        skills_mapping: {
          mode: skillsMode,
          targets: skillsMode === "none" ? [] : splitLines(skillsTargets),
          yaml_path: skillsMode === "yaml_array_inject" ? yamlPath.trim() : null,
          disabled_skills: [],
        },
        memory_mapping: {
          mode: "none",
        },
        mcp_mapping: {
          targets: mcpPath.trim()
            ? [
                {
                  config_path: mcpPath.trim(),
                  format: mcpFormat,
                  root_key: mcpRootKey.trim() || "mcpServers",
                  entry_style: mcpStyle,
                },
              ]
            : [],
        },
      };
      await onSave(adapter);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const applyPreset = (preset: {
    id: string;
    name: string;
    icon: string;
    detect: string;
    cli: string;
    rMode: string;
    rTargets: string;
    sMode: string;
    sTargets: string;
    mcpPath: string;
    mcpFormat: string;
    mcpRoot: string;
    mcpStyle: string;
  }) => {
    setId(preset.id);
    setDisplayName(preset.name);
    setIcon(preset.icon);
    setDetectPaths(preset.detect);
    setDetectCli(preset.cli);
    setRulesMode(preset.rMode);
    setRulesTargets(preset.rTargets);
    setSkillsMode(preset.sMode);
    setSkillsTargets(preset.sTargets);
    setMcpPath(preset.mcpPath);
    setMcpFormat(preset.mcpFormat);
    setMcpRootKey(preset.mcpRoot);
    setMcpStyle(preset.mcpStyle);
  };

  const quickPresets = [
    {
      id: "cline",
      name: "Cline (VS Code)",
      icon: "code",
      detect: "~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev",
      cli: "",
      rMode: "symlink",
      rTargets: "~/.cline/AGENTS.md",
      sMode: "per_skill_symlink",
      sTargets: "~/.cline/skills",
      mcpPath:
        "~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json",
      mcpFormat: "json",
      mcpRoot: "mcpServers",
      mcpStyle: "standard",
    },
    {
      id: "zed",
      name: "Zed Editor",
      icon: "layers",
      detect: "~/.config/zed, /Applications/Zed.app",
      cli: "zed",
      rMode: "symlink",
      rTargets: "~/.config/zed/AGENTS.md",
      sMode: "none",
      sTargets: "",
      mcpPath: "~/.config/zed/settings.json",
      mcpFormat: "jsonc",
      mcpRoot: "context_servers",
      mcpStyle: "standard",
    },
    {
      id: "continue",
      name: "Continue.dev",
      icon: "bot",
      detect: "~/.continue",
      cli: "",
      rMode: "symlink",
      rTargets: "~/.continue/rules/AGENTS.md",
      sMode: "none",
      sTargets: "",
      mcpPath: "~/.continue/config.yaml",
      mcpFormat: "yaml",
      mcpRoot: "mcpServers",
      mcpStyle: "standard",
    },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-2xl bg-[#111624] border border-slate-700/80 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">Add Custom Agent Adapter</h3>
            <p className="text-[11px] text-slate-400">
              Writes declaratively to ~/agent_vault/registry/agents.manifest.yaml
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[78vh] overflow-y-auto text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mr-1">
              Quick Templates:
            </span>
            {quickPresets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className="px-2 py-1 rounded-md bg-slate-800 hover:bg-indigo-600/30 border border-slate-700 text-[11px] text-slate-200 cursor-pointer"
              >
                {p.name}
              </button>
            ))}
          </div>
          {error && (
            <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Agent ID</label>
              <input
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="windsurf"
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Display Name</label>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Windsurf IDE"
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Icon</label>
              <select
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
              >
                <option value="terminal">Terminal</option>
                <option value="sparkles">Sparkles</option>
                <option value="feather">Feather</option>
                <option value="cpu">CPU</option>
                <option value="code">Code</option>
                <option value="layers">Layers</option>
                <option value="box">Box</option>
                <option value="bot">Bot</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Detect Paths (comma/newline)</label>
              <input
                value={detectPaths}
                onChange={(e) => setDetectPaths(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Detect CLI Binary (optional)</label>
              <input
                value={detectCli}
                onChange={(e) => setDetectCli(e.target.value)}
                placeholder="windsurf"
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-800/80">
            <div>
              <label className="block text-slate-400 mb-1">Rules Mapping Mode</label>
              <select
                value={rulesMode}
                onChange={(e) => setRulesMode(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
              >
                <option value="symlink">symlink</option>
                <option value="copy">copy</option>
                <option value="none">none</option>
              </select>
            </div>
            <div className="col-span-2">
              <label className="block text-slate-400 mb-1">Rules Target Path(s)</label>
              <input
                value={rulesTargets}
                onChange={(e) => setRulesTargets(e.target.value)}
                disabled={rulesMode === "none"}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono disabled:opacity-50"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-800/80">
            <div>
              <label className="block text-slate-400 mb-1">Skills Mapping Mode</label>
              <select
                value={skillsMode}
                onChange={(e) => setSkillsMode(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
              >
                <option value="per_skill_symlink">per_skill_symlink</option>
                <option value="dir_symlink">dir_symlink</option>
                <option value="yaml_array_inject">yaml_array_inject</option>
                <option value="none">none</option>
              </select>
            </div>
            <div className="col-span-2">
              <label className="block text-slate-400 mb-1">
                {skillsMode === "yaml_array_inject" ? "Target YAML File" : "Skills Directory Target(s)"}
              </label>
              <input
                value={skillsTargets}
                onChange={(e) => setSkillsTargets(e.target.value)}
                disabled={skillsMode === "none"}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono disabled:opacity-50"
              />
            </div>
          </div>

          {skillsMode === "yaml_array_inject" && (
            <div>
              <label className="block text-slate-400 mb-1">YAML Array Key Path</label>
              <input
                value={yamlPath}
                onChange={(e) => setYamlPath(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
            <div className="col-span-2">
              <label className="block text-slate-400 mb-1">MCP Config File Path</label>
              <input
                value={mcpPath}
                onChange={(e) => setMcpPath(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Config Format</label>
              <select
                value={mcpFormat}
                onChange={(e) => setMcpFormat(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
              >
                <option value="json">JSON</option>
                <option value="jsonc">JSONC</option>
                <option value="toml">TOML</option>
                <option value="yaml">YAML</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-400 mb-1">Root Key</label>
                <input
                  value={mcpRootKey}
                  onChange={(e) => setMcpRootKey(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Entry Schema</label>
                <select
                  value={mcpStyle}
                  onChange={(e) => setMcpStyle(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#0b0e16] border border-slate-700 text-slate-100"
                >
                  <option value="standard">standard</option>
                  <option value="opencode">opencode</option>
                </select>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-800 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {saving ? "Saving…" : "Register Agent Adapter"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
