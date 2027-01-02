import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronDown, Plus, Save, Trash2, Wrench, X } from "lucide-react";
import { api } from "../api";
import type { DashboardSnapshot, ToastAction } from "../types";
import { StatusDot } from "./AgentIcon";
import { resolveWikilinkPath } from "./MarkdownView";
import { MarkdownStudio, type StudioMode } from "./MarkdownStudio";
import { LiquidGlassTrack } from "./LiquidGlassTrack";
import { toggleMarkdownCheckboxAtLine } from "../utils/slugify";
import { matchesBinding, useKeybindings } from "../utils/keybindings";

interface SkillsRulesViewProps {
  snapshot: DashboardSnapshot;
  requestedFile?: string | null;
  onConsumeRequestedFile?: () => void;
  initialFindQuery?: string | null;
  onConsumeInitialFindQuery?: () => void;
  requestedCreateSkill?: boolean;
  onConsumeCreateSkill?: () => void;
  paletteOpen?: boolean;
  vaultRevision?: number;
  lastChangedPaths?: string[];
  onDirtyChange?: (dirty: boolean) => void;
  onOpenVaultPath?: (relPath: string) => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, action?: ToastAction) => void;
}

interface ClientFrontmatterLint {
  error: string | null;
  canAutoQuoteDesc: boolean;
  name: string;
  description: string;
}

function lintSkillFrontmatter(raw: string): ClientFrontmatterLint {
  const norm = raw.replace(/\r\n/g, "\n");
  if (!norm.startsWith("---\n")) {
    return {
      error: "Missing YAML frontmatter block (must start and end with ---)",
      canAutoQuoteDesc: false,
      name: "",
      description: "",
    };
  }
  const rest = norm.slice(4);
  const closeIdx = rest.indexOf("\n---\n");
  const endIdx = closeIdx >= 0 ? closeIdx : rest.endsWith("\n---") ? rest.length - 4 : -1;
  if (endIdx < 0) {
    return {
      error: "YAML frontmatter block is missing a closing --- line",
      canAutoQuoteDesc: false,
      name: "",
      description: "",
    };
  }
  const yaml = rest.slice(0, endIdx);
  const yamlLines = yaml.split("\n");
  let name = "";
  let description = "";
  let unquotedColonInDesc = false;

  for (let i = 0; i < yamlLines.length; i++) {
    const line = yamlLines[i];
    // Match ONLY top-level keys (ignore indented nested YAML keys like `metadata:\n  name: ...`)
    if (/^\s/.test(line)) continue;

    if (line.startsWith("name:")) {
      name = line.slice(5).trim().replace(/^["']|["']$/g, "");
    } else if (line.startsWith("description:")) {
      const val = line.slice(12).trim();
      // Collect any indented continuation lines belonging to description
      const contLines: string[] = [];
      let j = i + 1;
      while (j < yamlLines.length && (/^\s+/.test(yamlLines[j]) || yamlLines[j].trim() === "")) {
        if (yamlLines[j].trim() !== "") contLines.push(yamlLines[j].trim());
        j++;
      }
      const isBlockScalar = /^[>|][+-]?\d*$/.test(val);
      const isDoubleQuotedStart = val.startsWith('"');
      const isSingleQuotedStart = val.startsWith("'");

      if (isBlockScalar || (val === "" && contLines.length > 0)) {
        description = contLines.join(" ").trim();
      } else if (isDoubleQuotedStart || isSingleQuotedStart) {
        const full = [val, ...contLines].join(" ");
        const q = isDoubleQuotedStart ? '"' : "'";
        description =
          full.endsWith(q) && full.length >= 2
            ? full.slice(1, -1).replace(/\\"/g, '"')
            : full.slice(1);
      } else {
        // Single-line unquoted scalar only: flag unquoted `: ` safely
        if (contLines.length === 0 && val.includes(": ")) {
          unquotedColonInDesc = true;
        }
        description = [val, ...contLines].join(" ").trim();
      }
      i = j - 1;
    }
  }

  if (unquotedColonInDesc) {
    return {
      error:
        'Invalid YAML frontmatter: description contains ": " without quotes. Wrap it in double quotes.',
      canAutoQuoteDesc: true,
      name,
      description,
    };
  }
  if (!name) {
    return {
      error: "Frontmatter missing required 'name' field",
      canAutoQuoteDesc: false,
      name,
      description,
    };
  }
  if (!description) {
    return {
      error: "Frontmatter missing required 'description' field",
      canAutoQuoteDesc: false,
      name,
      description,
    };
  }
  return { error: null, canAutoQuoteDesc: false, name, description };
}

function autoQuoteDescriptionInMarkdown(raw: string): string {
  const norm = raw.replace(/\r\n/g, "\n");
  if (!norm.startsWith("---\n")) return raw;
  const rest = norm.slice(4);
  const closeIdx = rest.indexOf("\n---\n");
  const endIdx = closeIdx >= 0 ? closeIdx : rest.endsWith("\n---") ? rest.length - 4 : -1;
  if (endIdx < 0) return raw;
  const yaml = rest.slice(0, endIdx);
  const after = rest.slice(endIdx);
  const yamlLines = yaml.split("\n");
  const fixedYaml = yamlLines
    .map((line, idx) => {
      if (/^\s/.test(line)) return line;
      const m = line.match(/^(description:\s*)(.+)$/);
      if (!m) return line;
      const val = m[2].trim();
      const nextLine = yamlLines[idx + 1] ?? "";
      // Never touch block scalars, already-quoted strings, or multiline continuations
      if (
        val.startsWith('"') ||
        val.startsWith("'") ||
        /^[>|][+-]?\d*$/.test(val) ||
        /^\s+\S/.test(nextLine)
      ) {
        return line;
      }
      return `${m[1]}${JSON.stringify(val)}`;
    })
    .join("\n");
  return `---\n${fixedYaml}${after}`;
}

export function SkillsRulesView({
  snapshot,
  requestedFile,
  onConsumeRequestedFile,
  initialFindQuery,
  onConsumeInitialFindQuery,
  requestedCreateSkill,
  onConsumeCreateSkill,
  paletteOpen = false,
  vaultRevision = 0,
  lastChangedPaths = [],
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
  const [mode, setMode] = useState<StudioMode>("edit");
  const [pendingFileSwitch, setPendingFileSwitch] = useState<string | null>(null);
  const [diskChangedNotice, setDiskChangedNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const lastSelfSaveRef = useRef<number>(0);
  const loadReqRef = useRef(0);
  const kb = useKeybindings();

  const [showNewSkill, setShowNewSkill] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newBody, setNewBody] = useState("");
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [confirmDeleteSkill, setConfirmDeleteSkill] = useState(false);
  const [deletingSkill, setDeletingSkill] = useState(false);

  const popoverRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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

  useEffect(() => {
    return () => onDirtyChange?.(false);
  }, [onDirtyChange]);

  const loadFileDirect = useCallback(
    async (relPath: string) => {
      const reqId = ++loadReqRef.current;
      setSelectedFile(relPath);
      setShowAgentMenu(false);
      setConfirmDeleteSkill(false);
      setPendingFileSwitch(null);
      setDiskChangedNotice(null);
      setLoadError(null);
      if (relPath.endsWith(".yaml") || relPath.endsWith(".yml")) {
        setMode("edit");
      }
      try {
        const txt = await api.readVaultFile(relPath);
        if (loadReqRef.current === reqId) {
          setContent(txt);
          setLoadError(null);
          updateDirty(false);
        }
      } catch (e) {
        if (loadReqRef.current === reqId) {
          setContent("");
          setLoadError(`Could not load ${relPath}: ${String(e)}`);
          updateDirty(false);
        }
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

  useEffect(() => {
    if (requestedCreateSkill) {
      setShowNewSkill(true);
      onConsumeCreateSkill?.();
    }
  }, [requestedCreateSkill, onConsumeCreateSkill]);

  // Real-time external reload when an AI agent edits the open file on disk
  useEffect(() => {
    if (!vaultRevision || !selectedFile) return;
    if (Date.now() - lastSelfSaveRef.current < 1600) return;
    if (!lastChangedPaths.includes(selectedFile)) return;
    let cancelled = false;
    api
      .readVaultFile(selectedFile)
      .then((diskTxt) => {
        if (cancelled) return;
        if (diskTxt === content) return;
        if (!dirty) {
          setContent(diskTxt);
          setDiskChangedNotice(null);
        } else {
          setDiskChangedNotice(diskTxt);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [vaultRevision, lastChangedPaths, selectedFile, dirty, content]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (loadError || !dirty || saving) return true;
    setSaving(true);
    try {
      lastSelfSaveRef.current = Date.now();
      await api.writeVaultFile(selectedFile, content);
      updateDirty(false);
      setDiskChangedNotice(null);
      await onRefresh();
      onNotify(`Saved ${selectedFile}`);
      return true;
    } catch (e) {
      onNotify(`Could not save: ${String(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }, [dirty, saving, selectedFile, content, updateDirty, onRefresh, onNotify]);

  const handleToggleCheckbox = useCallback(
    async (bodyLineIdx: number, nextChecked: boolean) => {
      const updated = toggleMarkdownCheckboxAtLine(content, bodyLineIdx, nextChecked);
      if (updated === content) return;
      setContent(updated);
      try {
        lastSelfSaveRef.current = Date.now();
        await api.writeVaultFile(selectedFile, updated);
        updateDirty(false);
        await onRefresh();
      } catch (e) {
        updateDirty(true);
        onNotify(`Could not save checkbox: ${String(e)}`);
      }
    },
    [content, selectedFile, updateDirty, onRefresh, onNotify]
  );

  const isMarkdownFile = selectedFile.endsWith(".md");
  const isSkillFile = selectedFile.startsWith("03_skills/") && selectedFile.endsWith("/SKILL.md");
  const activeSkill = snapshot.skills.find((s) => s.rel_path === selectedFile) ?? null;

  // Customizable shortcuts: Save, Toggle Edit/Preview, Live Split Preview, Delete Skill, Esc dismiss
  useEffect(() => {
    if (paletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (matchesBinding(e, "save") && !showNewSkill) {
        e.preventDefault();
        void handleSave();
      } else if (matchesBinding(e, "toggle_split") && isMarkdownFile && !showNewSkill) {
        e.preventDefault();
        setMode((m) => (m === "split" ? "edit" : "split"));
      } else if (matchesBinding(e, "toggle_preview") && isMarkdownFile && !showNewSkill) {
        e.preventDefault();
        setMode((m) => (m === "edit" ? "read" : "edit"));
      } else if (matchesBinding(e, "delete_note") && activeSkill && !showNewSkill && !dirty) {
        const el = document.activeElement as HTMLElement | null;
        const tag = (el?.tagName ?? "").toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || el?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setShowAgentMenu(false);
        setConfirmDeleteSkill(true);
      } else if (e.key === "Escape") {
        if (showNewSkill && !creatingSkill) {
          e.preventDefault();
          setShowNewSkill(false);
        } else if (confirmDeleteSkill && !deletingSkill) {
          e.preventDefault();
          setConfirmDeleteSkill(false);
        } else if (showAgentMenu) {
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
  }, [
    paletteOpen,
    handleSave,
    isMarkdownFile,
    activeSkill,
    dirty,
    showNewSkill,
    creatingSkill,
    confirmDeleteSkill,
    deletingSkill,
    showAgentMenu,
    pendingFileSwitch,
  ]);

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

  const enabledAgents = snapshot.manifest.agents.filter((a) => a.enabled);
  const hermesEnabled = snapshot.agents.some((a) => a.id === "hermes" && a.enabled);

  // Live frontmatter validation for SKILL.md files (updates immediately while typing)
  const liveLint = useMemo(() => {
    if (!isSkillFile || !content) return null;
    return lintSkillFrontmatter(content);
  }, [isSkillFile, content]);

  const activeError =
    isSkillFile && dirty
      ? liveLint?.error ?? null
      : liveLint?.error ?? activeSkill?.validation.errors[0] ?? null;
  const activeWarning =
    !activeError && activeSkill && activeSkill.validation.warnings.length > 0
      ? activeSkill.validation.warnings[0]
      : null;

  const handleToggleSkill = async (skillName: string, agentId: string | null, nextEnabled: boolean) => {
    try {
      await api.toggleSkill(skillName, agentId, nextEnabled);
      await onRefresh();
      onNotify(`${nextEnabled ? "Enabled" : "Disabled"} ${skillName}`);
    } catch (e) {
      onNotify(`Could not update skill: ${String(e)}`);
    }
  };

  const handleAutoQuoteFix = async () => {
    const fixed = autoQuoteDescriptionInMarkdown(content);
    setContent(fixed);
    setSaving(true);
    try {
      lastSelfSaveRef.current = Date.now();
      await api.writeVaultFile(selectedFile, fixed);
      updateDirty(false);
      await onRefresh();
      onNotify(`Fixed YAML quotes in ${selectedFile}`);
    } catch (e) {
      updateDirty(true);
      onNotify(`Could not save fix: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSlug.trim() || !newDesc.trim()) return;
    setCreatingSkill(true);
    try {
      const rel = await api.createSkill(newSlug.trim(), newDesc.trim(), newBody.trim());
      setNewSlug("");
      setNewDesc("");
      setNewBody("");
      setShowNewSkill(false);
      await onRefresh();
      if (dirty) {
        setPendingFileSwitch(rel);
      } else {
        await loadFileDirect(rel);
        setMode("edit");
      }
      onNotify(`Created and synced ${rel}`);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setCreatingSkill(false);
    }
  };

  const handleDeleteSkill = async () => {
    if (!activeSkill || deletingSkill) return;
    const targetDir = activeSkill.dir_name;
    const targetRel = activeSkill.rel_path;
    setDeletingSkill(true);
    try {
      const backupId = await api.deleteSkill(targetDir);
      setConfirmDeleteSkill(false);
      setShowAgentMenu(false);
      const remaining = snapshot.skills.filter((s) => s.dir_name !== targetDir);
      const nextFile = remaining[0]?.rel_path ?? "AGENTS.md";
      await onRefresh();
      await loadFileDirect(nextFile);
      onNotify(`Deleted skill ${targetDir}`, {
        label: "Undo",
        onClick: () => {
          void api
            .restoreBackup(backupId)
            .then(() => onRefresh())
            .then(() => loadFileDirect(targetRel))
            .then(() => onNotify(`Restored skill ${targetDir}`))
            .catch((err) => onNotify(`Could not restore skill: ${String(err)}`));
        },
      });
    } catch (err) {
      onNotify(`Could not delete skill: ${String(err)}`);
    } finally {
      setDeletingSkill(false);
    }
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = content.slice(0, start) + "  " + content.slice(end);
      setContent(next);
      updateDirty(true);
      window.requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  const lines = content.split("\n").length;
  const estTokens = Math.ceil(content.length / 4);
  const b = snapshot.budgets;

  const activeCountForSkill = activeSkill
    ? enabledAgents.filter((a) => activeSkill.agent_enabled[a.id]).length
    : 0;

  const normalizedSlugPreview = newSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left Document Rail */}
      <aside
        className="glass-pane-list w-[228px] shrink-0 border-r overflow-y-auto px-3 pt-8 pb-10 space-y-6"
        style={{ borderColor: "var(--hairline)" }}
      >
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1.5 text-[11px] font-medium" style={{ color: "var(--ink-3)" }}>
            Core files
          </div>
          {[
            { path: "AGENTS.md", tag: "Rules" },
            { path: "USER.md", tag: "Profile" },
            { path: "MEMORY.md", tag: "Facts" },
            { path: "04_progress/active_context.md", tag: "Focus" },
            { path: "01_context/system_patterns.md", tag: "Patterns" },
            { path: "registry/agents.manifest.yaml", tag: "Registry" },
          ].map(({ path: f, tag }) => {
            const sel = selectedFile === f;
            return (
              <button
                key={f}
                onClick={() => requestFileSwitch(f)}
                data-selected={sel}
                className="row-interactive w-full h-8 px-2.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] cursor-pointer"
                style={{
                  color: sel ? "var(--accent)" : "var(--ink)",
                  fontWeight: sel ? 560 : 420,
                }}
              >
                <span className="truncate font-mono">{f.split("/").pop()}</span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[10.5px] font-sans" style={{ color: "var(--ink-3)" }}>
                    {tag}
                  </span>
                  {sel && dirty && (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: "var(--accent)" }}
                      title="Unsaved changes"
                    />
                  )}
                </span>
              </button>
            );
          })}
        </div>

        <div className="space-y-0.5">
          <div className="px-2.5 pb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium tabular" style={{ color: "var(--ink-3)" }}>
              Skills ({snapshot.skills.length})
            </span>
            <button
              type="button"
              onClick={() => setShowNewSkill(true)}
              title={`Create new skill${kb.compact("new_item") ? ` (${kb.compact("new_item")})` : ""}`}
              className="p-1 -mr-1 rounded btn-ghost cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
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
      <div className="glass-pane-detail flex-1 flex flex-col min-w-0">
        {/* Minimal Editor Header */}
        <div
          className="px-10 pt-8 pb-3 border-b flex flex-wrap items-center justify-between gap-3 relative shrink-0"
          style={{ borderColor: "var(--hairline)" }}
        >
          <div className="min-w-0">
            <h1 className="text-[16px] font-semibold font-mono truncate select-text" style={{ color: "var(--ink)" }}>
              {selectedFile}
            </h1>
            {activeWarning && (
              <div className="text-xs mt-0.5" style={{ color: "var(--warn)" }}>
                {activeWarning}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isMarkdownFile && (
              <LiquidGlassTrack
                orientation="horizontal"
                variant="pill"
                ariaLabel="Editor view mode"
                title={`Edit / Split${kb.compact("toggle_split") ? ` (${kb.compact("toggle_split")})` : ""} / Preview${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`}
                value={mode}
                liveSelect
                onChange={setMode}
                className="liquid-glass-track inline-flex p-0.5 rounded-full text-xs"
                itemClassName="h-6 px-2.5 rounded-full font-medium transition-colors"
                itemStyle={({ highlighted }) => ({
                  color: highlighted ? "var(--accent)" : "var(--ink-2)",
                })}
                options={[
                  { id: "edit", title: `Edit Markdown${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Edit" },
                  { id: "split", title: `Live side by side preview${kb.compact("toggle_split") ? ` (${kb.compact("toggle_split")})` : ""}`, content: () => "Split" },
                  { id: "read", title: `Preview Markdown${kb.compact("toggle_preview") ? ` (${kb.compact("toggle_preview")})` : ""}`, content: () => "Preview" },
                ]}
              />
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
                  <div className="glass-panel glass-bevel absolute right-0 mt-1.5 w-56 max-h-72 overflow-y-auto rounded-2xl p-2 z-30 space-y-1 text-xs">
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

            {activeSkill &&
              (confirmDeleteSkill ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={deletingSkill}
                    onClick={() => setConfirmDeleteSkill(false)}
                    className="h-7 px-2.5 rounded-md btn-subtle text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deletingSkill}
                    onClick={() => void handleDeleteSkill()}
                    className="h-7 px-2.5 rounded-md text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                    style={{ backgroundColor: "var(--err-solid)" }}
                  >
                    {deletingSkill ? "Deleting…" : "Delete skill"}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setShowAgentMenu(false);
                    setConfirmDeleteSkill(true);
                  }}
                  title={`Delete skill${kb.compact("delete_note") ? ` (${kb.compact("delete_note")})` : ""}`}
                  aria-label="Delete skill"
                  className="h-7 w-7 rounded-md btn-ghost inline-flex items-center justify-center cursor-pointer"
                  style={{ color: "var(--ink-3)" }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ))}

            <button
              onClick={handleSave}
              disabled={Boolean(loadError) || !dirty || saving}
              className="h-7 px-3 rounded-md text-xs font-medium btn-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-35"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? "Saving…" : dirty ? "Save" : "Saved"}</span>
            </button>
          </div>
        </div>

        {/* Actionable YAML Diagnostic Banner with 1-Click Quote Fix */}
        {activeError && (
          <div
            className="px-10 py-2.5 border-b flex flex-wrap items-center justify-between gap-3 text-xs shrink-0"
            style={{ backgroundColor: "var(--err-soft)", borderColor: "var(--hairline)", color: "var(--err)" }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="break-words font-medium">{activeError}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {liveLint?.canAutoQuoteDesc && (
                <button
                  type="button"
                  onClick={handleAutoQuoteFix}
                  disabled={saving}
                  className="h-7 px-2.5 rounded-md text-white font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: "var(--err-solid)" }}
                >
                  <Wrench className="w-3 h-3" />
                  <span>Quote description &amp; fix</span>
                </button>
              )}
              {mode === "read" && (
                <button
                  type="button"
                  onClick={() => {
                    setMode("edit");
                    window.requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                  className="h-7 px-2.5 rounded-md btn-subtle font-medium cursor-pointer"
                >
                  Switch to Edit
                </button>
              )}
            </div>
          </div>
        )}

        {/* Inline Unsaved Guard when switching between Playbook files */}
        {pendingFileSwitch && (
          <div
            className="px-10 py-2.5 border-b flex items-center justify-between gap-3 text-xs shrink-0"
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
                  const savedOk = await handleSave();
                  if (savedOk) {
                    loadFileDirect(target);
                  }
                }}
                className="h-7 px-2.5 rounded-md btn-primary cursor-pointer"
              >
                Save &amp; switch
              </button>
              <button
                onClick={() => loadFileDirect(pendingFileSwitch)}
                className="h-7 px-2.5 rounded-md cursor-pointer text-white"
                style={{ backgroundColor: "var(--err-solid)" }}
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* External Disk Modification Guard when an agent edits an open dirty file */}
        {diskChangedNotice !== null && (
          <div
            className="px-10 py-2.5 border-b flex items-center justify-between gap-3 text-xs shrink-0"
            style={{ backgroundColor: "var(--accent-soft)", borderColor: "var(--hairline)" }}
          >
            <span style={{ color: "var(--accent)" }}>
              <span className="font-mono font-medium">{selectedFile}</span> was updated on disk while you were editing.
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setDiskChangedNotice(null)}
                className="h-7 px-2.5 rounded-md btn-subtle cursor-pointer"
              >
                Keep mine
              </button>
              <button
                type="button"
                onClick={() => {
                  setContent(diskChangedNotice);
                  updateDirty(false);
                  setDiskChangedNotice(null);
                  onNotify(`Reloaded ${selectedFile} from disk`);
                }}
                className="h-7 px-2.5 rounded-md btn-primary cursor-pointer"
              >
                Reload from disk
              </button>
            </div>
          </div>
        )}

        {/* Shared Editorial Writing / Live Split / Preview Studio */}
        {loadError ? (
          <div className="flex-1 flex items-center justify-center px-10 py-12">
            <div
              className="max-w-md rounded-xl border p-4 text-xs space-y-2"
              style={{
                backgroundColor: "var(--err-soft)",
                borderColor: "var(--hairline)",
                color: "var(--err)",
              }}
            >
              <div className="font-semibold">Unable to read file</div>
              <div className="font-mono break-words">{loadError}</div>
              <button
                type="button"
                onClick={() => void loadFileDirect(selectedFile)}
                className="h-7 px-3 rounded-md btn-subtle font-medium cursor-pointer"
              >
                Retry
              </button>
            </div>
          </div>
        ) : isMarkdownFile ? (
          <MarkdownStudio
            value={content}
            onChange={(next) => {
              setContent(next);
              updateDirty(true);
            }}
            mode={mode}
            nodes={snapshot.knowledge_graph.nodes}
            knownPaths={knownPaths}
            stripFrontmatter
            fullBleed
            editorRef={textareaRef}
            findDisabled={paletteOpen}
            initialFindQuery={Boolean(requestedFile) ? null : initialFindQuery}
            onConsumeInitialFindQuery={onConsumeInitialFindQuery}
            onToggleCheckbox={handleToggleCheckbox}
            previewHeader={
              isSkillFile && liveLint && !liveLint.error ? (
                <div
                  className="p-4 rounded-xl space-y-1.5 text-xs"
                  style={{ backgroundColor: "var(--surface-subtle)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold" style={{ color: "var(--ink)" }}>
                      {liveLint.name}
                    </span>
                    <span className="text-[11px] tabular" style={{ color: "var(--ink-3)" }}>
                      {liveLint.description.length} / 1,024 chars
                    </span>
                  </div>
                  <p className="leading-relaxed select-text" style={{ color: "var(--ink-2)" }}>
                    {liveLint.description}
                  </p>
                </div>
              ) : undefined
            }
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
            ref={textareaRef}
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              updateDirty(true);
            }}
            onKeyDown={handleTextareaKeyDown}
            spellCheck={false}
            className="flex-1 w-full h-full overflow-y-auto px-10 py-8 bg-transparent font-mono text-[13px] leading-[1.7] focus:outline-none focus:shadow-none resize-none"
            style={{ color: "var(--ink)" }}
          />
        )}

        {/* Quiet Context-Aware Bottom Status Line */}
        <div
          className="px-10 py-2 border-t flex items-center justify-between text-[11.5px] tabular shrink-0"
          style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}
        >
          <span>
            {lines} lines, ~{estTokens} tokens
          </span>
          {hermesEnabled && selectedFile === "MEMORY.md" ? (
            <span style={{ color: b.hermes_memory_over_budget ? "var(--err)" : "var(--ink-2)" }}>
              Hermes compact summary: {b.hermes_memory_chars} / {b.hermes_memory_limit} chars
            </span>
          ) : hermesEnabled && selectedFile === "USER.md" ? (
            <span style={{ color: b.hermes_user_over_budget ? "var(--err)" : "var(--ink-2)" }}>
              Hermes compact summary: {b.hermes_user_chars} / {b.hermes_user_limit} chars
            </span>
          ) : (
            <span>
              {dirty
                ? isMarkdownFile
                  ? ["Unsaved", kb.compact("toggle_preview") && `${kb.compact("toggle_preview")} preview`, kb.compact("toggle_split") && `${kb.compact("toggle_split")} split`, kb.compact("save") && `${kb.compact("save")} save`].filter(Boolean).join(" · ")
                  : ["Unsaved", kb.compact("save") && `${kb.compact("save")} to save`].filter(Boolean).join(" · ")
                : mode === "read" && isMarkdownFile
                ? [kb.compact("toggle_preview") && `${kb.compact("toggle_preview")} edit`, kb.compact("toggle_split") && `${kb.compact("toggle_split")} split`].filter(Boolean).join(" · ")
                : isMarkdownFile
                ? ["[[ link", kb.compact("toggle_preview") && `${kb.compact("toggle_preview")} preview`, kb.compact("toggle_split") && `${kb.compact("toggle_split")} split`, kb.compact("save") && `${kb.compact("save")} save`].filter(Boolean).join(" · ")
                : kb.compact("save") ? `${kb.compact("save")} to save` : ""}
            </span>
          )}
        </div>
      </div>

      {/* Create New Skill Modal */}
      {showNewSkill && (
        <div
          data-modal="true"
          onClick={() => {
            if (!creatingSkill) setShowNewSkill(false);
          }}
          className="glass-modal-veil fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel glass-bevel w-full max-w-lg rounded-2xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ borderColor: "var(--hairline)" }}>
              <h3 className="text-sm font-semibold" style={{ color: "var(--ink)" }}>
                Create new skill
              </h3>
              <button
                type="button"
                aria-label="Close"
                disabled={creatingSkill}
                onClick={() => setShowNewSkill(false)}
                className="p-1 rounded btn-ghost cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateSkill} className="p-5 space-y-3.5 text-xs">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-medium" style={{ color: "var(--ink-2)" }}>
                    Skill name (slug)
                  </label>
                  {normalizedSlugPreview && (
                    <span className="font-mono text-[11px]" style={{ color: "var(--ink-3)" }}>
                      03_skills/{normalizedSlugPreview}/SKILL.md
                    </span>
                  )}
                </div>
                <input
                  autoFocus
                  value={newSlug}
                  onChange={(e) => setNewSlug(e.target.value)}
                  placeholder="paper-digest"
                  required
                  className="w-full h-8 px-2.5 rounded-md border font-mono"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-medium" style={{ color: "var(--ink-2)" }}>
                    Trigger description
                  </label>
                  <span className="tabular text-[11px]" style={{ color: "var(--ink-3)" }}>
                    {newDesc.length} / 1,024
                  </span>
                </div>
                <input
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="When agents should invoke this skill (colons are quoted safely)"
                  required
                  className="w-full h-8 px-2.5 rounded-md border"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
              </div>
              <div>
                <label className="block mb-1 font-medium" style={{ color: "var(--ink-2)" }}>
                  Instructions (optional, Markdown)
                </label>
                <textarea
                  value={newBody}
                  onChange={(e) => setNewBody(e.target.value)}
                  rows={5}
                  placeholder="Leave blank to seed a clean starter skill…"
                  className="w-full p-2.5 rounded-md border font-mono"
                  style={{
                    backgroundColor: "var(--surface-subtle)",
                    borderColor: "var(--hairline)",
                    color: "var(--ink)",
                  }}
                />
              </div>
              <div className="pt-2 border-t flex justify-end gap-2" style={{ borderColor: "var(--hairline)" }}>
                <button
                  type="button"
                  disabled={creatingSkill}
                  onClick={() => setShowNewSkill(false)}
                  className="h-8 px-3 rounded-md btn-subtle cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingSkill}
                  className="h-8 px-4 rounded-md btn-primary font-medium cursor-pointer disabled:opacity-50"
                >
                  {creatingSkill ? "Creating…" : "Create & Sync Skill"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
