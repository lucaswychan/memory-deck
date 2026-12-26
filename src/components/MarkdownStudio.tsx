import React, { useEffect, useMemo, useRef, useState } from "react";
import type { GraphNode } from "../types";
import { MarkdownView } from "./MarkdownView";

export type StudioMode = "read" | "edit" | "split";

interface MarkdownStudioProps {
  value: string;
  onChange: (next: string) => void;
  mode: StudioMode;
  nodes: GraphNode[];
  knownPaths: string[];
  stripFrontmatter?: boolean;
  previewContent?: string;
  previewHeader?: React.ReactNode;
  onOpenWikilink?: (target: string, resolved: string | null) => void;
  onToggleCheckbox?: (bodyLineIndex: number, nextChecked: boolean) => void;
  autoFocus?: boolean;
  fullBleed?: boolean;
  placeholder?: string;
  editorRef?: React.RefObject<HTMLTextAreaElement | null>;
}

/**
 * Shared human-crafted Markdown Studio:
 * - Zero-latency `[[wikilink]]` autocomplete popover (↑/↓/↵/Tab/Esc)
 * - Smart Tab/Shift+Tab indentation & Markdown list continuation on Enter
 * - 3 modes: Read, Edit, and Side-by-Side Live Split Preview (⌘K V / ⌘⇧V)
 */
export function MarkdownStudio({
  value,
  onChange,
  mode,
  nodes,
  knownPaths,
  stripFrontmatter = true,
  previewContent,
  previewHeader,
  onOpenWikilink,
  onToggleCheckbox,
  autoFocus = false,
  fullBleed = false,
  placeholder = "Write in Markdown… type [[ to link any vault note",
  editorRef: externalRef,
}: MarkdownStudioProps) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const taRef = externalRef ?? internalRef;

  const [wikiTrigger, setWikiTrigger] = useState<{ start: number; query: string } | null>(null);
  const [wikiIdx, setWikiIdx] = useState(0);

  const wikiMatches = useMemo(() => {
    if (!wikiTrigger) return [];
    const q = wikiTrigger.query.trim().toLowerCase();
    const list = nodes.filter((n) => n.category !== "claim");
    if (!q) return list.slice(0, 8);
    return list
      .filter(
        (n) =>
          n.label.toLowerCase().includes(q) ||
          n.rel_path.toLowerCase().includes(q) ||
          n.category.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [wikiTrigger, nodes]);

  useEffect(() => {
    setWikiIdx(0);
  }, [wikiTrigger?.query]);

  useEffect(() => {
    if (mode === "read") setWikiTrigger(null);
  }, [mode]);

  const detectWikilinkTrigger = (text: string, caret: number) => {
    const before = text.slice(0, caret);
    const openIdx = before.lastIndexOf("[[");
    if (openIdx < 0) {
      setWikiTrigger(null);
      return;
    }
    const between = before.slice(openIdx + 2);
    if (between.includes("]]") || between.includes("\n") || between.length > 64) {
      setWikiTrigger(null);
      return;
    }
    setWikiTrigger({ start: openIdx, query: between });
  };

  const insertWikilink = (node: GraphNode) => {
    const el = taRef.current;
    if (!el || !wikiTrigger) return;
    const caret = el.selectionStart;
    const target = node.rel_path.replace(/\.md$/i, "");
    const suffix = value.slice(caret).startsWith("]]") ? "" : "]]";
    const insertion = `[[${target}${suffix}`;
    const next = value.slice(0, wikiTrigger.start) + insertion + value.slice(caret);
    const nextCaret = wikiTrigger.start + insertion.length + (suffix === "" ? 2 : 0);
    onChange(next);
    setWikiTrigger(null);
    window.requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = nextCaret;
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (wikiTrigger && wikiMatches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setWikiIdx((i) => (i + 1) % wikiMatches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setWikiIdx((i) => (i - 1 + wikiMatches.length) % wikiMatches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        insertWikilink(wikiMatches[wikiIdx] ?? wikiMatches[0]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setWikiTrigger(null);
        return;
      }
    }

    const el = e.currentTarget;
    if (e.key === "Tab") {
      e.preventDefault();
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        if (value.slice(lineStart, lineStart + 2) === "  ") {
          const next = value.slice(0, lineStart) + value.slice(lineStart + 2);
          onChange(next);
          window.requestAnimationFrame(() => {
            el.selectionStart = Math.max(lineStart, start - 2);
            el.selectionEnd = Math.max(lineStart, end - 2);
          });
        }
      } else {
        const next = value.slice(0, start) + "  " + value.slice(end);
        onChange(next);
        window.requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = start + 2;
        });
      }
      return;
    }

    // Smart Markdown list continuation on Enter
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      if (start === end) {
        const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
        const currentLine = value.slice(lineStart, start);
        const taskMatch = currentLine.match(/^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/);
        const bulletMatch = currentLine.match(/^(\s*[-*+]\s+)(.*)$/);
        const orderedMatch = currentLine.match(/^(\s*)(\d+)\.\s+(.*)$/);

        if (taskMatch) {
          e.preventDefault();
          if (!taskMatch[2].trim()) {
            const next = value.slice(0, lineStart) + value.slice(start);
            onChange(next);
            window.requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = lineStart;
            });
          } else {
            const indent = currentLine.match(/^(\s*[-*+]\s+)/)?.[1] ?? "- ";
            const insert = `\n${indent}[ ] `;
            const next = value.slice(0, start) + insert + value.slice(end);
            onChange(next);
            window.requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = start + insert.length;
            });
          }
          return;
        }
        if (bulletMatch) {
          e.preventDefault();
          if (!bulletMatch[2].trim()) {
            const next = value.slice(0, lineStart) + value.slice(start);
            onChange(next);
            window.requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = lineStart;
            });
          } else {
            const insert = `\n${bulletMatch[1]}`;
            const next = value.slice(0, start) + insert + value.slice(end);
            onChange(next);
            window.requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = start + insert.length;
            });
          }
          return;
        }
        if (orderedMatch) {
          e.preventDefault();
          if (!orderedMatch[3].trim()) {
            const next = value.slice(0, lineStart) + value.slice(start);
            onChange(next);
            window.requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = lineStart;
            });
          } else {
            const nextNum = Number(orderedMatch[2]) + 1;
            const insert = `\n${orderedMatch[1]}${nextNum}. `;
            const next = value.slice(0, start) + insert + value.slice(end);
            onChange(next);
            window.requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = start + insert.length;
            });
          }
        }
      }
    }
  };

  const renderEditor = (isSplit: boolean) => (
    <div className={`relative flex flex-col min-w-0 ${fullBleed ? "h-full flex-1" : "flex-1"}`}>
      <textarea
        ref={taRef}
        autoFocus={autoFocus}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          const next = e.target.value;
          onChange(next);
          detectWikilinkTrigger(next, e.target.selectionStart);
        }}
        onClick={(e) => detectWikilinkTrigger(value, e.currentTarget.selectionStart)}
        onKeyUp={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            detectWikilinkTrigger(value, e.currentTarget.selectionStart);
          }
        }}
        onKeyDown={handleKeyDown}
        spellCheck={false}
        className={
          fullBleed
            ? "flex-1 w-full h-full overflow-y-auto px-10 py-8 bg-transparent font-mono text-[13px] leading-[1.7] focus:outline-none focus:shadow-none resize-none"
            : `w-full ${isSplit ? "min-h-[62vh] h-full" : "min-h-[58vh]"} p-4 rounded-xl border font-mono text-[12.5px] leading-[1.7] resize-y`
        }
        style={
          fullBleed
            ? { color: "var(--ink)" }
            : {
                backgroundColor: "var(--surface-subtle)",
                borderColor: "var(--hairline-strong)",
                color: "var(--ink)",
              }
        }
      />

      {wikiTrigger && (
        <div
          className="absolute left-6 top-12 z-30 w-80 max-w-[90%] rounded-xl border overflow-hidden"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--hairline-strong)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          <div
            className="px-3 py-1.5 border-b flex items-center justify-between text-[11px]"
            style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}
          >
            <span>Link vault note</span>
            <span className="font-mono">↵ insert · esc</span>
          </div>
          {wikiMatches.length === 0 ? (
            <div className="px-3 py-3 text-xs" style={{ color: "var(--ink-3)" }}>
              No existing note matches &ldquo;{wikiTrigger.query}&rdquo;
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto p-1 space-y-0.5">
              {wikiMatches.map((n, idx) => (
                <button
                  key={n.rel_path}
                  type="button"
                  data-selected={idx === wikiIdx}
                  onMouseEnter={() => setWikiIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertWikilink(n);
                  }}
                  className="row-interactive w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer"
                >
                  <div
                    className="text-xs font-medium truncate"
                    style={{ color: idx === wikiIdx ? "var(--accent)" : "var(--ink)" }}
                  >
                    {n.label}
                  </div>
                  <div className="text-[10.5px] font-mono truncate" style={{ color: "var(--ink-3)" }}>
                    {n.rel_path}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderPreview = () => (
    <div className={fullBleed ? "flex-1 overflow-y-auto px-10 py-8 min-w-0" : "min-w-0 flex-1"}>
      <div className={fullBleed ? "max-w-[70ch] space-y-6" : "space-y-4"}>
        {previewHeader}
        <MarkdownView
          content={previewContent ?? value}
          stripFrontmatter={stripFrontmatter}
          knownPaths={knownPaths}
          onOpenWikilink={onOpenWikilink}
          onToggleCheckbox={onToggleCheckbox}
        />
      </div>
    </div>
  );

  if (mode === "read") {
    return renderPreview();
  }
  if (mode === "edit") {
    return renderEditor(false);
  }
  return (
    <div
      className={
        fullBleed
          ? "flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x overflow-hidden"
          : "grid grid-cols-1 lg:grid-cols-2 gap-6 items-start"
      }
      style={{ borderColor: "var(--hairline)" }}
    >
      {renderEditor(true)}
      <div
        className={
          fullBleed
            ? "h-full overflow-y-auto min-w-0"
            : "p-4 rounded-xl border min-h-[58vh] max-h-[72vh] overflow-y-auto min-w-0"
        }
        style={
          fullBleed
            ? undefined
            : { backgroundColor: "var(--surface)", borderColor: "var(--hairline)" }
        }
      >
        {renderPreview()}
      </div>
    </div>
  );
}
