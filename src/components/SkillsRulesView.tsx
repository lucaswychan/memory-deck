import React, { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";
import { StatusIndicator } from "./AgentIcon";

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
      setContent(`Could not load ${relPath}: ${String(e)}`);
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
      onNotify(`Saved ${selectedFile}`);
    } catch (e) {
      onNotify(`Could not save ${selectedFile}: ${String(e)}`);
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
        `${nextEnabled ? "Enabled" : "Disabled"} ${skillName} (${rep.synced_agents} agents synced)`
      );
    } catch (e) {
      onNotify(`Could not toggle ${skillName}: ${String(e)}`);
    } finally {
      setTogglingKey(null);
    }
  };

  const enabledAgents = snapshot.manifest.agents.filter((a) => a.enabled);
  const lines = content.split("\n").length;
  const estTokens = Math.ceil(content.length / 4);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold" style={{ color: "var(--ink)" }}>
          Playbooks & rules
        </h1>
        <p className="text-[13px] mt-1" style={{ color: "var(--ink-2)" }}>
          Toggle portable skills across agents, check frontmatter validity, and edit root Markdown files directly.
        </p>
      </div>

      {/* Skills Matrix */}
      <section className="space-y-2.5">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-semibold" style={{ color: "var(--ink)" }}>
            Skills matrix
          </h2>
          <span className="text-xs tabular" style={{ color: "var(--ink-3)" }}>
            {snapshot.skills.filter((s) => s.validation.valid).length} of {snapshot.skills.length} valid
          </span>
        </div>

        <div
          className="rounded-lg border overflow-x-auto"
          style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
        >
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr
                className="border-b"
                style={{
                  borderColor: "var(--hairline)",
                  backgroundColor: "var(--surface-subtle)",
                  color: "var(--ink-2)",
                }}
              >
                <th className="py-2.5 px-4 font-medium">Skill</th>
                <th className="py-2.5 px-3 font-medium">Check</th>
                <th className="py-2.5 px-3 font-medium text-center">All</th>
                {enabledAgents.map((a) => (
                  <th key={a.id} className="py-2.5 px-3 font-medium text-center">
                    {a.display_name.split(" ").slice(-1)[0]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: "var(--hairline)" }}>
              {snapshot.skills.map((sk) => {
                const isSel = selectedFile === sk.rel_path;
                return (
                  <tr
                    key={sk.dir_name}
                    style={{
                      backgroundColor: isSel ? "var(--accent-soft)" : "transparent",
                      borderColor: "var(--hairline)",
                    }}
                  >
                    <td className="py-2.5 px-4 max-w-md">
                      <button
                        onClick={() => loadFile(sk.rel_path)}
                        className="text-left cursor-pointer"
                      >
                        <div className="font-mono font-medium" style={{ color: isSel ? "var(--accent)" : "var(--ink)" }}>
                          {sk.dir_name}
                        </div>
                        <div className="text-[11px] line-clamp-1 mt-0.5" style={{ color: "var(--ink-2)" }}>
                          {sk.description || "Missing description"}
                        </div>
                        {sk.validation.errors.map((err, i) => (
                          <div key={i} className="text-[11px] mt-0.5" style={{ color: "var(--err)" }}>
                            {err}
                          </div>
                        ))}
                        {sk.validation.warnings.map((w, i) => (
                          <div key={i} className="text-[11px] mt-0.5" style={{ color: "var(--warn)" }}>
                            {w}
                          </div>
                        ))}
                      </button>
                    </td>

                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <StatusIndicator
                        status={
                          !sk.validation.valid
                            ? "error"
                            : sk.validation.warnings.length > 0
                            ? "warn"
                            : "ok"
                        }
                        label={
                          !sk.validation.valid
                            ? "Invalid"
                            : sk.validation.warnings.length > 0
                            ? "Warning"
                            : "Valid"
                        }
                      />
                    </td>

                    <td className="py-2.5 px-3 text-center">
                      <input
                        type="checkbox"
                        checked={sk.globally_enabled}
                        disabled={togglingKey === `${sk.dir_name}:global`}
                        onChange={(e) => handleToggleSkill(sk.dir_name, null, e.target.checked)}
                        className="w-4 h-4 cursor-pointer"
                        style={{ accentColor: "var(--accent)" }}
                      />
                    </td>

                    {enabledAgents.map((a) => {
                      const isYamlDir = a.skills_mapping.mode === "yaml_array_inject";
                      const checked = sk.agent_enabled[a.id] ?? false;
                      return (
                        <td key={a.id} className="py-2.5 px-3 text-center">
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
                                ? "Hermes loads all skills in ~/agent_vault/03_skills"
                                : `Toggle ${sk.dir_name} for ${a.display_name}`
                            }
                            onChange={(e) => handleToggleSkill(sk.dir_name, a.id, e.target.checked)}
                            className="w-4 h-4 cursor-pointer disabled:opacity-40"
                            style={{ accentColor: "var(--accent)" }}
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

      {/* Distraction-free Document Editor */}
      <section
        className="rounded-lg border overflow-hidden"
        style={{ backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }}
      >
        <div
          className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-3"
          style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)" }}
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            {["AGENTS.md", "MEMORY.md", "USER.md", "registry/agents.manifest.yaml"].map((f) => {
              const active = selectedFile === f;
              return (
                <button
                  key={f}
                  onClick={() => loadFile(f)}
                  className="h-7 px-2.5 rounded-md text-xs font-mono cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? "var(--surface)" : "transparent",
                    color: active ? "var(--ink)" : "var(--ink-2)",
                    border: active ? "1px solid var(--hairline)" : "1px solid transparent",
                  }}
                >
                  {f}
                </button>
              );
            })}
            {selectedFile.startsWith("03_skills/") && (
              <span
                className="h-7 px-2.5 rounded-md text-xs font-mono inline-flex items-center border"
                style={{
                  backgroundColor: "var(--surface)",
                  borderColor: "var(--hairline)",
                  color: "var(--accent)",
                }}
              >
                {selectedFile}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs tabular" style={{ color: "var(--ink-3)" }}>
              {lines} lines, ~{estTokens} tokens
            </span>
            <button
              onClick={handleSave}
              disabled={!dirty || saving}
              className="h-7 px-3 rounded-md text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "Saving…" : dirty ? "Save changes" : "Saved"}</span>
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
          className="w-full h-96 p-4 font-mono text-xs leading-relaxed focus:outline-none resize-y"
          style={{ backgroundColor: "var(--surface)", color: "var(--ink)" }}
        />
      </section>
    </div>
  );
}
