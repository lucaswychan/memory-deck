import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { AgentAdapter } from "../types";

interface AddAgentModalProps {
  onClose: () => void;
  onSave: (adapter: AgentAdapter) => Promise<void>;
}

const RESERVED_BUILTIN_AGENT_IDS = new Set([
  "codex",
  "antigravity",
  "hermes",
  "claude-code",
  "claude-desktop",
  "cursor",
  "opencode",
  "vscode-copilot",
  "windsurf",
  "zed",
  "pi",
]);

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        const modals = document.querySelectorAll('[data-modal="true"]');
        if (modals.length > 1) return;
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const splitLines = (v: string) =>
    v
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);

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
      id: "roo-code",
      name: "Roo Code (VS Code)",
      icon: "layers",
      detect: "~/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline",
      cli: "",
      rMode: "symlink",
      rTargets: "~/.roo/rules/AGENTS.md",
      sMode: "per_skill_symlink",
      sTargets: "~/.roo/skills",
      mcpPath:
        "~/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json",
      mcpFormat: "json",
      mcpRoot: "mcpServers",
      mcpStyle: "standard",
    },
    {
      id: "continue",
      name: "Continue",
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = id.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "-");
    if (!cleanId || !displayName.trim()) {
      setError("Enter both an agent ID and display name.");
      return;
    }
    if (RESERVED_BUILTIN_AGENT_IDS.has(cleanId)) {
      setError(`"${cleanId}" is reserved for a built in adapter. Choose a unique custom ID.`);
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
        memory_mapping: { mode: "none" },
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

  const inputStyle = {
    backgroundColor: "var(--surface-subtle)",
    borderColor: "var(--hairline)",
    color: "var(--ink)",
  };

  return (
    <div
      data-modal="true"
      onClick={onClose}
      className="glass-modal-veil fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-panel glass-bevel w-full max-w-xl rounded-2xl overflow-hidden"
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div>
            <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
              Add agent adapter
            </h3>
            <p className="text-xs" style={{ color: "var(--ink-2)" }}>
              Saved to registry/agents.manifest.yaml
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md cursor-pointer"
            style={{ color: "var(--ink-2)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[78vh] overflow-y-auto text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span style={{ color: "var(--ink-2)" }}>Start from template:</span>
            {quickPresets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setId(p.id);
                  setDisplayName(p.name);
                  setIcon(p.icon);
                  setDetectPaths(p.detect);
                  setDetectCli(p.cli);
                  setRulesMode(p.rMode);
                  setRulesTargets(p.rTargets);
                  setSkillsMode(p.sMode);
                  setSkillsTargets(p.sTargets);
                  setMcpPath(p.mcpPath);
                  setMcpFormat(p.mcpFormat);
                  setMcpRootKey(p.mcpRoot);
                  setMcpStyle(p.mcpStyle);
                }}
                className="h-7 px-2.5 rounded-md border text-xs font-medium cursor-pointer"
                style={inputStyle}
              >
                {p.name}
              </button>
            ))}
          </div>

          {error && (
            <div className="p-2.5 rounded-md" style={{ backgroundColor: "var(--err-soft)", color: "var(--err)" }}>
              {error}
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Agent ID</label>
              <input value={id} onChange={(e) => setId(e.target.value)} placeholder="zed" className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
            </div>
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Display name</label>
              <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Zed Editor" className="w-full h-8 px-2.5 rounded-md border" style={inputStyle} />
            </div>
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Icon</label>
              <select value={icon} onChange={(e) => setIcon(e.target.value)} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                <option value="terminal">Terminal</option>
                <option value="code">Code</option>
                <option value="layers">Layers</option>
                <option value="cpu">CPU</option>
                <option value="feather">Feather</option>
                <option value="sparkles">Sparkles</option>
                <option value="box">Box</option>
                <option value="bot">Bot</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Detection paths</label>
              <input value={detectPaths} onChange={(e) => setDetectPaths(e.target.value)} className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
            </div>
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>CLI binary (optional)</label>
              <input value={detectCli} onChange={(e) => setDetectCli(e.target.value)} placeholder="zed" className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-3 border-t" style={{ borderColor: "var(--hairline)" }}>
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Rules mode</label>
              <select value={rulesMode} onChange={(e) => setRulesMode(e.target.value)} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                <option value="symlink">symlink</option>
                <option value="copy">copy</option>
                <option value="none">none</option>
              </select>
            </div>
            <div className="col-span-2">
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Rules target path(s)</label>
              <input value={rulesTargets} onChange={(e) => setRulesTargets(e.target.value)} disabled={rulesMode === "none"} className="w-full h-8 px-2.5 rounded-md border font-mono disabled:opacity-45" style={inputStyle} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 pt-3 border-t" style={{ borderColor: "var(--hairline)" }}>
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Skills mode</label>
              <select value={skillsMode} onChange={(e) => setSkillsMode(e.target.value)} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                <option value="per_skill_symlink">per_skill_symlink</option>
                <option value="dir_symlink">dir_symlink</option>
                <option value="yaml_array_inject">yaml_array_inject</option>
                <option value="none">none</option>
              </select>
            </div>
            <div className="col-span-2">
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Skills target path</label>
              <input value={skillsTargets} onChange={(e) => setSkillsTargets(e.target.value)} disabled={skillsMode === "none"} className="w-full h-8 px-2.5 rounded-md border font-mono disabled:opacity-45" style={inputStyle} />
            </div>
          </div>

          {skillsMode === "yaml_array_inject" && (
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>YAML array key path</label>
              <input value={yamlPath} onChange={(e) => setYamlPath(e.target.value)} className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-3 border-t" style={{ borderColor: "var(--hairline)" }}>
            <div className="col-span-2">
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>MCP config path</label>
              <input value={mcpPath} onChange={(e) => setMcpPath(e.target.value)} className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
            </div>
            <div>
              <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Format</label>
              <select value={mcpFormat} onChange={(e) => setMcpFormat(e.target.value)} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                <option value="json">JSON</option>
                <option value="jsonc">JSONC</option>
                <option value="toml">TOML</option>
                <option value="yaml">YAML</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Root key</label>
                <input value={mcpRootKey} onChange={(e) => setMcpRootKey(e.target.value)} className="w-full h-8 px-2.5 rounded-md border font-mono" style={inputStyle} />
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>Schema</label>
                <select value={mcpStyle} onChange={(e) => setMcpStyle(e.target.value)} className="w-full h-8 px-2 rounded-md border" style={inputStyle}>
                  <option value="standard">standard</option>
                  <option value="opencode">opencode</option>
                </select>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
            <button type="button" onClick={onClose} className="h-8 px-3 rounded-md border text-xs font-medium cursor-pointer" style={inputStyle}>
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-primary h-8 px-4 rounded-md text-xs font-medium cursor-pointer disabled:opacity-50">
              {saving ? "Saving…" : "Add agent"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
