import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Save } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot } from "../types";
import { StatusDot } from "./AgentIcon";
import { MarkdownView, resolveWikilinkPath } from "./MarkdownView";

interface SkillsRulesViewProps {
  snapshot: DashboardSnapshot;
  requestedFile?: string | null;
  onConsumeRequestedFile?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenVaultPath?: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function SkillsRulesView({
  snapshot,
  requestedFile,
  onConsumeRequestedFile,
  onDirtyChange,
  onOpenVaultPath,
  onRefresh,
  onNotify,
}: SkillsRulesViewProps) {
  const [selectedFile, setSelectedFile] = useState<string>(requestedFile ?? "AGENTS.md");
  const [content, setContent] = useState<string>("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showAgentMenu, setShowAgentMenu] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [pendingFileSwitch, setPendingFileSwitch] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const knownPaths = useMemo(
    () => snapshot.knowledge_graph.nodes.map((n) => n.rel_path),
    [snapshot.knowledge_graph.nodes]
  );

  const updateDirty = useCallback(
    (next: boolean) => {
      setDirty(next);
      onDirtyChange?.(next);
    },
    [onDirtyChange]
  );

  const loadFileDirect = useCallback(
    async (relPath: string) => {
      setSelectedFile(relPath);
      setShowAgentMenu(false);
      setPendingFileSwitch(null);
      if (relPath.endsWith(".yaml") || relPath.endsWith(".yml")) {
        setMode("edit");
      }
      try {
        const txt = await api.readVaultFile(relPath);
        setContent(txt);
        updateDirty(false);
      } catch (e) {
        setContent(`Could not load ${relPath}: ${String(e)}`);
        updateDirty(false);
      }
    },
    [updateDirty]
  );

  const requestFileSwitch = useCallback(
    (relPath: string) => {
      if (relPath === selectedFile) return;
      if (dirty) {
        setPendingFileSwitch(relPath);
        return;
      }
      loadFileDirect(relPath);
    },
    [dirty, selectedFile, loadFileDirect]
  );

  useEffect(() => {
    loadFileDirect(selectedFile);
  }, []);

  useEffect(() => {
    if (requestedFile) {
      requestFileSwitch(requestedFile);
      onConsumeRequestedFile?.();
    }
  }, [requestedFile, requestFileSwitch, onConsumeRequestedFile]);

  const handleSave = useCallback(async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await api.writeVaultFile(selectedFile, content);
      updateDirty(false);
      await onRefresh();
      onNotify(`Saved ${selectedFile}`);
    } catch (e) {
      onNotify(`Could not save: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  }, [dirty, saving, selectedFile, content, updateDirty, onRefresh, onNotify]);

  // Native Cmd+S save (stable listener, not re-bound per keystroke)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      } else if (e.key === "Escape") {
        if (showAgentMenu) {
          e.preventDefault();
          setShowAgentMenu(false);
        } else if (pendingFileSwitch) {
          e.preventDefault();
          setPendingFileSwitch(null);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleSave, showAgentMenu, pendingFileSwitch]);

  // Click-outside dismissal for per-agent skill toggle popover
  useEffect(() => {
    if (!showAgentMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setShowAgentMenu(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [showAgentMenu]);

  const activeSkill = snapshot.skills.find((s) => s.rel_path === selectedFile) ?? null;
  const enabledAgents = snapshot.manifest.agents.filter((a) => a.enabled);
  const hermesEnabled = snapshot.agents.some((a) => a.id === "hermes" && a.enabled);
  const isMarkdownFile = selectedFile.endsWith(".md");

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
      {/* Left Document Rail */}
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
                onClick={() => requestFileSwitch(f)}
                data-selected={sel}
                className="row-interactive w-full h-8 px-2.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-mono cursor-pointer"
                style={{
                  color: sel ? "var(--accent)" : "var(--ink)",
                  fontWeight: sel ? 560 : 420,
                }}
              >
                <span className="truncate">{f.split("/").pop()}</span>
                {sel && dirty && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: "var(--accent)" }}
                    title="Unsaved changes"
                  />
                )}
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
                onClick={() => requestFileSwitch(sk.rel_path)}
                data-selected={sel}
                className="row-interactive w-full h-8 px-2.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] cursor-pointer"
                style={{
                  color: sel ? "var(--accent)" : sk.globally_enabled ? "var(--ink)" : "var(--ink-3)",
                  fontWeight: sel ? 560 : 420,
                }}
              >
                <span className="truncate flex items-center gap-1.5">
                  <span className="truncate">{sk.dir_name}</span>
                  {sel && dirty && (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: "var(--accent)" }}
                    />
                  )}
                </span>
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
        {/* Minimal Editor Header (pt-8 clears the 28px macOS titlebar drag strip) */}
        <div
          className="px-10 pt-8 pb-3 border-b flex flex-wrap items-center justify-between gap-3 relative"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="min-w-0">
            <h1 className="text-[16px] font-semibold font-mono truncate select-text" style={{ color: "var(--ink)" }}>
              {selectedFile}
            </h1>
            {activeSkill && activeSkill.validation.errors.length > 0 && (
              <div className="text-xs mt-0.5" style={{ color: "var(--err)" }}>
                {activeSkill.validation.errors[0]}
              </div>
            )}
            {activeSkill &&
              activeSkill.validation.errors.length === 0 &&
              activeSkill.validation.warnings.length > 0 && (
                <div className="text-xs mt-0.5" style={{ color: "var(--warn)" }}>
                  {activeSkill.validation.warnings[0]}
                </div>
              )}
          </div>

          <div className="flex items-center gap-2">
            {isMarkdownFile && (
              <div
                className="inline-flex p-0.5 rounded-lg text-xs"
                style={{ backgroundColor: "var(--surface-subtle)" }}
              >
                {(["edit", "preview"] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setMode(m)}
                    className="h-6 px-2.5 rounded-md capitalize font-medium cursor-pointer"
                    style={{
                      backgroundColor: mode === m ? "var(--surface)" : "transparent",
                      color: mode === m ? "var(--ink)" : "var(--ink-2)",
                      boxShadow: mode === m ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}

            {/* Compact Per-Agent Skill Toggle Popover */}
            {activeSkill && (
              <div ref={popoverRef} className="relative">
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
                          title={isYamlDir ? "Hermes mounts the entire 03_skills/ folder via external_dirs" : undefined}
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

        {/* Inline Unsaved Guard when switching between Playbook files */}
        {pendingFileSwitch && (
          <div
            className="px-10 py-2.5 border-b flex items-center justify-between gap-3 text-xs"
            style={{ backgroundColor: "var(--warn-soft)", borderColor: "var(--hairline)" }}
          >
            <span style={{ color: "var(--warn)" }}>
              Unsaved changes in <span className="font-mono font-medium">{selectedFile}</span>.
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPendingFileSwitch(null)}
                className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  const target = pendingFileSwitch;
                  await handleSave();
                  loadFileDirect(target);
                }}
                className="h-7 px-2.5 rounded-md btn-primary cursor-pointer"
              >
                Save &amp; switch
              </button>
              <button
                onClick={() => loadFileDirect(pendingFileSwitch)}
                className="h-7 px-2.5 rounded-md cursor-pointer text-white"
                style={{ backgroundColor: "var(--err)" }}
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Generous Editorial Writing / Preview Area */}
        <div className="flex-1 overflow-y-auto px-10 py-8">
          {mode === "preview" && isMarkdownFile ? (
            <MarkdownView
              content={content}
              stripFrontmatter
              onOpenWikilink={(target) => {
                const resolved = resolveWikilinkPath(target, knownPaths);
                if (resolved && onOpenVaultPath) {
                  onOpenVaultPath(resolved);
                } else {
                  onNotify(`Linked note not found: ${target}`);
                }
              }}
            />
          ) : (
            <textarea
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                updateDirty(true);
              }}
              spellCheck={false}
              className="w-full max-w-[74ch] min-h-[calc(100vh-200px)] bg-transparent font-mono text-[13px] leading-[1.7] focus:outline-none resize-none"
              style={{ color: "var(--ink)" }}
            />
          )}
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
