import React, { useEffect, useState } from "react";
import { ChevronDown, Save } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";
import { StatusDot } from "./AgentIcon";

interface SkillsRulesViewProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function SkillsRulesView({ snapshot, onRefresh, onNotify }: SkillsRulesViewProps) {
  const [selectedFile, setSelectedFile] = useState<string>("AGENTS.md");
  const [content, setContent] = useState<string>("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showAgentMenu, setShowAgentMenu] = useState(false);

  const loadFile = async (relPath: string) => {
    setSelectedFile(relPath);
    setShowAgentMenu(false);
    try {
      const txt = await api.readVaultFile(relPath);
      setContent(txt);
      setDirty(false);
    } catch (e) {
      setContent(`Could not load ${relPath}: ${String(e)}`);
      setDirty(false);
    }
  };

  useEffect(() => {
    loadFile(selectedFile);
  }, []);

  const handleSave = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await api.writeVaultFile(selectedFile, content);
      setDirty(false);
      await onRefresh();
      onNotify(`Saved ${selectedFile}`);
    } catch (e) {
      onNotify(`Could not save: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  // Native Cmd+S save inside Playbooks studio
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const activeSkill = snapshot.skills.find((s) => s.rel_path === selectedFile) ?? null;
  const enabledAgents = snapshot.manifest.agents.filter((a) => a.enabled);
  const hermesEnabled = snapshot.agents.some((a) => a.id === "hermes" && a.enabled);

  const handleToggleSkill = async (skillName: string, agentId: string | null, nextEnabled: boolean) => {
    try {
      await api.toggleSkill(skillName, agentId, nextEnabled);
      await onRefresh();
      onNotify(`${nextEnabled ? "Enabled" : "Disabled"} ${skillName}`);
    } catch (e) {
      onNotify(`Could not update skill: ${String(e)}`);
    }
  };

  const lines = content.split("\n").length;
  const estTokens = Math.ceil(content.length / 4);
  const b = snapshot.budgets;

  const activeCountForSkill = activeSkill
    ? enabledAgents.filter((a) => activeSkill.agent_enabled[a.id]).length
    : 0;

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left Document Rail (iA Writer / Bear proportion) */}
      <aside
        className="w-[228px] shrink-0 border-r overflow-y-auto px-3 pt-8 pb-10 space-y-6"
        style={{ backgroundColor: "var(--canvas)", borderColor: "var(--hairline)" }}
      >
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
            Core files
          </div>
          {["AGENTS.md", "MEMORY.md", "USER.md", "registry/agents.manifest.yaml"].map((f) => {
            const sel = selectedFile === f;
            return (
              <button
                key={f}
                onClick={() => loadFile(f)}
                data-selected={sel}
                className="row-interactive w-full h-8 px-2.5 rounded-lg text-left text-[12.5px] font-mono truncate cursor-pointer"
                style={{
                  color: sel ? "var(--accent)" : "var(--ink)",
                  fontWeight: sel ? 560 : 420,
                }}
              >
                {f.split("/").pop()}
              </button>
            );
          })}
        </div>

        <div className="space-y-0.5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
            Skills ({snapshot.skills.length})
          </div>
          {snapshot.skills.map((sk) => {
            const sel = selectedFile === sk.rel_path;
            return (
              <button
                key={sk.dir_name}
                onClick={() => loadFile(sk.rel_path)}
                data-selected={sel}
                className="row-interactive w-full h-8 px-2.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] cursor-pointer"
                style={{
                  color: sel ? "var(--accent)" : sk.globally_enabled ? "var(--ink)" : "var(--ink-3)",
                  fontWeight: sel ? 560 : 420,
                }}
              >
                <span className="truncate">{sk.dir_name}</span>
                <StatusDot
                  status={
                    !sk.globally_enabled
                      ? "disabled"
                      : !sk.validation.valid
                      ? "error"
                      : sk.validation.warnings.length > 0
                      ? "warn"
                      : "green"
                  }
                />
              </button>
            );
          })}
        </div>
      </aside>

      {/* Right Full-Height Distraction-Free Editorial Studio */}
      <div className="flex-1 flex flex-col min-w-0" style={{ backgroundColor: "var(--surface)" }}>
        {/* Minimal Editor Header */}
        <div
          className="px-10 pt-7 pb-3 border-b flex flex-wrap items-center justify-between gap-3 relative"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="min-w-0">
            <h1 className="text-[16px] font-semibold font-mono truncate" style={{ color: "var(--ink)" }}>
              {selectedFile}
            </h1>
            {activeSkill && activeSkill.validation.errors.length > 0 && (
              <div className="text-xs mt-0.5" style={{ color: "var(--err)" }}>
                {activeSkill.validation.errors[0]}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {/* Compact Per-Agent Skill Toggle Popover */}
            {activeSkill && (
              <div className="relative">
                <button
                  onClick={() => setShowAgentMenu((v) => !v)}
                  className="h-7 px-2.5 rounded-md btn-subtle text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>
                    {!activeSkill.globally_enabled
                      ? "Disabled"
                      : `Active on ${activeCountForSkill} of ${enabledAgents.length} agents`}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5" style={{ color: "var(--ink-3)" }} />
                </button>

                {showAgentMenu && (
                  <div
                    className="absolute right-0 mt-1.5 w-56 rounded-xl border p-2 z-30 space-y-1 text-xs"
                    style={{
                      backgroundColor: "var(--surface)",
                      borderColor: "var(--hairline-strong)",
                      boxShadow: "var(--shadow-popover)",
                    }}
                  >
                    <label className="px-2 py-1.5 rounded-md row-interactive flex items-center justify-between cursor-pointer font-medium">
                      <span>Enabled globally</span>
                      <input
                        type="checkbox"
                        checked={activeSkill.globally_enabled}
                        onChange={(e) => handleToggleSkill(activeSkill.dir_name, null, e.target.checked)}
                        style={{ accentColor: "var(--accent)" }}
                      />
                    </label>
                    <div className="border-t my-1" style={{ borderColor: "var(--hairline)" }} />
                    {enabledAgents.map((a) => {
                      const isYamlDir = a.skills_mapping.mode === "yaml_array_inject";
                      return (
                        <label
                          key={a.id}
                          className="px-2 py-1.5 rounded-md row-interactive flex items-center justify-between cursor-pointer"
                          style={{ opacity: !activeSkill.globally_enabled || isYamlDir ? 0.5 : 1 }}
                        >
                          <span className="truncate">{a.display_name}</span>
                          <input
                            type="checkbox"
                            checked={activeSkill.agent_enabled[a.id] ?? false}
                            disabled={!activeSkill.globally_enabled || isYamlDir}
                            onChange={(e) => handleToggleSkill(activeSkill.dir_name, a.id, e.target.checked)}
                            style={{ accentColor: "var(--accent)" }}
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <button
              onClick={handleSave}
              disabled={!dirty || saving}
              className="h-7 px-3 rounded-md text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-35"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "Saving…" : dirty ? "Save" : "Saved"}</span>
            </button>
          </div>
        </div>

        {/* Generous Editorial Writing Area */}
        <div className="flex-1 overflow-y-auto px-10 py-8">
          <textarea
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              setDirty(true);
            }}
            spellCheck={false}
            className="w-full max-w-[74ch] min-h-[calc(100vh-200px)] bg-transparent font-mono text-[13px] leading-[1.7] focus:outline-none resize-none"
            style={{ color: "var(--ink)" }}
          />
        </div>

        {/* Quiet Bottom Status Line */}
        <div
          className="px-10 py-2 border-t flex items-center justify-between text-[11.5px] tabular"
          style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}
        >
          <span>
            {lines} lines, ~{estTokens} tokens
          </span>
          {hermesEnabled && selectedFile === "MEMORY.md" && (
            <span style={{ color: b.hermes_memory_over_budget ? "var(--err)" : "var(--ink-2)" }}>
              Hermes compact summary: {b.hermes_memory_chars} / {b.hermes_memory_limit} chars
            </span>
          )}
          {hermesEnabled && selectedFile === "USER.md" && (
            <span style={{ color: b.hermes_user_over_budget ? "var(--err)" : "var(--ink-2)" }}>
              Hermes compact summary: {b.hermes_user_chars} / {b.hermes_user_limit} chars
            </span>
          )}
          {(!hermesEnabled || (selectedFile !== "MEMORY.md" && selectedFile !== "USER.md")) && (
            <span>⌘S to save</span>
          )}
        </div>
      </div>
    </div>
  );
}
