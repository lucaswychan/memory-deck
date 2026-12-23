import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FileCode2,
  Save,
  ShieldAlert,
} from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";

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
  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  const loadFile = async (relPath: string) => {
    setSelectedFile(relPath);
    try {
      const txt = await api.readVaultFile(relPath);
      setContent(txt);
      setDirty(false);
    } catch (e) {
      setContent(`// Error loading ${relPath}: ${String(e)}`);
      setDirty(false);
    }
  };

  useEffect(() => {
    loadFile(selectedFile);
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.writeVaultFile(selectedFile, content);
      setDirty(false);
      await onRefresh();
      onNotify(`Saved ${selectedFile} to ~/agent_vault`);
    } catch (e) {
      onNotify(`Save failed: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSkill = async (skillName: string, agentId: string | null, nextEnabled: boolean) => {
    const key = `${skillName}:${agentId ?? "global"}`;
    setTogglingKey(key);
    try {
      const rep = await api.toggleSkill(skillName, agentId, nextEnabled);
      await onRefresh();
      onNotify(
        `${nextEnabled ? "Enabled" : "Disabled"} '${skillName}' ${
          agentId ? `for ${agentId}` : "globally"
        } (re-synced ${rep.synced_agents} agent(s))`
      );
    } catch (e) {
      onNotify(`Skill toggle failed: ${String(e)}`);
    } finally {
      setTogglingKey(null);
    }
  };

  const enabledAgents = snapshot.manifest.agents.filter((a) => a.enabled);
  const lines = content.split("\n").length;
  const estTokens = Math.ceil(content.length / 4);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white tracking-tight">
          Skills & Rules Matrix
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Validate <span className="font-mono text-slate-300">agentskills.io</span> frontmatter, toggle skills globally or per agent, and edit canonical vault files
        </p>
      </div>

      {/* Skills Matrix Table */}
      <section className="rounded-xl bg-[#111623] border border-slate-800/80 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">
              Portable Skills (`03_skills/*/SKILL.md`)
            </h3>
          </div>
          <span className="text-xs text-slate-400 font-mono">
            {snapshot.skills.filter((s) => s.validation.valid).length}/{snapshot.skills.length} compliant
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800/80 text-[10px] uppercase tracking-wider text-slate-500 bg-[#0d121d]">
                <th className="py-2.5 px-4">Skill Playbook</th>
                <th className="py-2.5 px-3">Compliance</th>
                <th className="py-2.5 px-3 text-center">Global</th>
                {enabledAgents.map((a) => (
                  <th key={a.id} className="py-2.5 px-3 text-center">
                    {a.display_name.split(" ").slice(-1)[0]}
                    {a.skills_mapping.mode === "yaml_array_inject" && (
                      <span className="block text-[9px] font-normal text-slate-500 lowercase">
                        (ext dir)
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {snapshot.skills.map((sk) => {
                const isSelected = selectedFile === sk.rel_path;
                return (
                  <tr
                    key={sk.dir_name}
                    className={`transition-colors ${
                      isSelected ? "bg-indigo-500/10" : "hover:bg-slate-800/30"
                    }`}
                  >
                    <td className="py-3 px-4 max-w-md">
                      <button
                        onClick={() => loadFile(sk.rel_path)}
                        className="text-left group cursor-pointer"
                      >
                        <div className="font-mono font-semibold text-slate-100 group-hover:text-sky-300">
                          {sk.dir_name}
                        </div>
                        <div className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">
                          {sk.description || "No description"}
                        </div>
                        {(sk.validation.errors.length > 0 || sk.validation.warnings.length > 0) && (
                          <div className="mt-1 space-y-0.5">
                            {sk.validation.errors.map((err, i) => (
                              <div key={i} className="text-[10px] text-rose-400">
                                • {err}
                              </div>
                            ))}
                            {sk.validation.warnings.map((w, i) => (
                              <div key={i} className="text-[10px] text-amber-400">
                                • {w}
                              </div>
                            ))}
                          </div>
                        )}
                      </button>
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      {sk.validation.valid ? (
                        sk.validation.warnings.length > 0 ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            <AlertTriangle className="w-3 h-3" />
                            {sk.validation.warnings.length} warn
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            <CheckCircle2 className="w-3 h-3" /> Valid
                          </span>
                        )
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-rose-500/15 text-rose-300 border border-rose-500/30">
                          <ShieldAlert className="w-3 h-3" /> {sk.validation.errors.length} err
                        </span>
                      )}
                    </td>

                    <td className="py-3 px-3 text-center">
                      <input
                        type="checkbox"
                        checked={sk.globally_enabled}
                        disabled={togglingKey === `${sk.dir_name}:global`}
                        onChange={(e) => handleToggleSkill(sk.dir_name, null, e.target.checked)}
                        className="accent-indigo-500 w-4 h-4 cursor-pointer"
                      />
                    </td>

                    {enabledAgents.map((a) => {
                      const isYamlDir = a.skills_mapping.mode === "yaml_array_inject";
                      const checked = sk.agent_enabled[a.id] ?? false;
                      return (
                        <td key={a.id} className="py-3 px-3 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={
                              !sk.globally_enabled ||
                              isYamlDir ||
                              togglingKey === `${sk.dir_name}:${a.id}`
                            }
                            title={
                              isYamlDir
                                ? "Hermes reads all skills in external_dirs (~/agent_vault/03_skills)"
                                : `Toggle ${sk.dir_name} for ${a.display_name}`
                            }
                            onChange={(e) => handleToggleSkill(sk.dir_name, a.id, e.target.checked)}
                            className="accent-sky-500 w-4 h-4 cursor-pointer disabled:opacity-40"
                          />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Canonical Rules & Skill Editor */}
      <section className="rounded-xl bg-[#111623] border border-slate-800/80 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <FileCode2 className="w-4 h-4 text-indigo-400" />
            {[
              "AGENTS.md",
              "MEMORY.md",
              "USER.md",
              "registry/agents.manifest.yaml",
            ].map((f) => (
              <button
                key={f}
                onClick={() => loadFile(f)}
                className={`px-2.5 py-1 rounded-md text-xs font-mono cursor-pointer transition-colors ${
                  selectedFile === f
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-800/80 text-slate-300 hover:bg-slate-700"
                }`}
              >
                {f}
              </button>
            ))}
            {selectedFile.startsWith("03_skills/") && (
              <span className="px-2.5 py-1 rounded-md text-xs font-mono bg-sky-600 text-white">
                {selectedFile}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono text-slate-400">
              {lines} lines · {content.length.toLocaleString()} chars · ~{estTokens} tok
            </span>
            <button
              onClick={handleSave}
              disabled={!dirty || saving}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "Saving…" : dirty ? "Save Changes" : "Saved"}
            </button>
          </div>
        </div>

        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setDirty(true);
          }}
          spellCheck={false}
          className="w-full h-96 p-4 bg-[#0a0d14] text-slate-200 font-mono text-xs leading-relaxed focus:outline-none resize-y"
        />
      </section>
    </div>
  );
}
