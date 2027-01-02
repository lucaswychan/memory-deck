import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GraphNode } from "../types";
import { matchesBinding } from "../utils/keybindings";
import { findTextRanges, getActiveSelectionForFind } from "../utils/noteFind";
import { MarkdownView } from "./MarkdownView";
import { NoteFindBar } from "./NoteFindBar";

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
  findDisabled?: boolean;
  initialFindQuery?: string | null;
  onConsumeInitialFindQuery?: () => void;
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
  placeholder = "Write in Markdown… type [[ to link any note",
  editorRef: externalRef,
  findDisabled = false,
  initialFindQuery = null,
  onConsumeInitialFindQuery,
}: MarkdownStudioProps) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const taRef = externalRef ?? internalRef;
  const backdropRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);

  const [wikiTrigger, setWikiTrigger] = useState<{ start: number; query: string } | null>(null);
  const [wikiIdx, setWikiIdx] = useState(0);

  // In-note Find (Cmd+F)
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findActiveIdx, setFindActiveIdx] = useState(0);
  const [previewMatchCount, setPreviewMatchCount] = useState(0);

  const editorMatches = useMemo(
    () => (findOpen && findQuery && mode !== "read" ? findTextRanges(value, findQuery, findCaseSensitive) : []),
    [findOpen, findQuery, findCaseSensitive, value, mode]
  );

  const totalMatches = mode === "read" ? previewMatchCount : editorMatches.length;
  const normalizedFindIdx =
    totalMatches > 0 ? ((findActiveIdx % totalMatches) + totalMatches) % totalMatches : 0;
  const activeEditorMatch =
    mode !== "read" && editorMatches.length > 0 ? editorMatches[normalizedFindIdx] : null;

  useEffect(() => {
    if (initialFindQuery && initialFindQuery.trim()) {
      setFindQuery(initialFindQuery.trim());
      setFindActiveIdx(0);
      setFindOpen(true);
      onConsumeInitialFindQuery?.();
    }
  }, [initialFindQuery, onConsumeInitialFindQuery]);

  const handleFindNext = useCallback(() => {
    if (totalMatches <= 0) return;
    setFindActiveIdx((i) => (i + 1) % totalMatches);
  }, [totalMatches]);

  const handleFindPrev = useCallback(() => {
    if (totalMatches <= 0) return;
    setFindActiveIdx((i) => (i - 1 + totalMatches) % totalMatches);
  }, [totalMatches]);

  const handleCloseFind = useCallback(() => {
    setFindOpen(false);
    if (mode !== "read" && taRef.current) {
      const ta = taRef.current;
      const targetMatch = activeEditorMatch;
      window.requestAnimationFrame(() => {
        ta.focus();
        if (targetMatch) {
          ta.setSelectionRange(targetMatch.start, targetMatch.end);
        }
      });
    }
  }, [mode, taRef, activeEditorMatch]);

  // Global Cmd+F / Cmd+G / Escape bindings for the active note studio
  useEffect(() => {
    if (findDisabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[data-modal="true"]')) return;

      if (matchesBinding(e, "find_in_note")) {
        e.preventDefault();
        const selected = getActiveSelectionForFind(mode !== "read" ? taRef.current : null);
        if (selected) {
          setFindQuery(selected);
          setFindActiveIdx(0);
        }
        setFindOpen(true);
        window.requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
        return;
      }

      if (!findOpen) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g" && totalMatches > 0) {
        e.preventDefault();
        if (e.shiftKey) handleFindPrev();
        else handleFindNext();
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        handleCloseFind();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [findDisabled, findOpen, mode, taRef, totalMatches, handleFindNext, handleFindPrev, handleCloseFind]);

  // Keep synced editor backdrop width and scroll aligned, and scroll active match into view
  useEffect(() => {
    if (!findOpen || !findQuery || mode === "read" || editorMatches.length === 0) return;
    const ta = taRef.current;
    const bd = backdropRef.current;
    if (!ta || !bd) return;

    const syncWidth = () => {
      bd.style.width = `${ta.clientWidth}px`;
      bd.scrollTop = ta.scrollTop;
      bd.scrollLeft = ta.scrollLeft;
    };
    syncWidth();

    const raf = window.requestAnimationFrame(() => {
      syncWidth();
      const activeMark = bd.querySelector<HTMLElement>('[data-find-active="true"]');
      if (activeMark) {
        const targetTop = Math.max(0, activeMark.offsetTop - ta.clientHeight * 0.42);
        ta.scrollTop = targetTop;
        bd.scrollTop = ta.scrollTop;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [findOpen, findQuery, findCaseSensitive, normalizedFindIdx, mode, value, editorMatches.length, taRef]);

  const editorBackdropNodes = useMemo(() => {
    if (!findOpen || !findQuery || mode === "read" || editorMatches.length === 0) return null;
    const out: React.ReactNode[] = [];
    let last = 0;
    for (let idx = 0; idx < editorMatches.length; idx++) {
      const m = editorMatches[idx];
      if (m.start > last) {
        out.push(value.slice(last, m.start));
      }
      out.push(
        <mark
          key={`eb-${idx}`}
          className="md-find-match"
          data-find-active={idx === normalizedFindIdx ? "true" : undefined}
        >
          {value.slice(m.start, m.end)}
        </mark>
      );
      last = m.end;
    }
    if (last < value.length) {
      out.push(value.slice(last));
    }
    // Preserve trailing newline height parity with native <textarea>
    if (value.endsWith("\n")) {
      out.push("\n");
    }
    return out;
  }, [findOpen, findQuery, mode, editorMatches, value, normalizedFindIdx]);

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

  const renderFindOverlay = () =>
    findOpen ? (
      <div
        className={
          fullBleed
            ? "absolute top-3 right-6 z-30"
            : "sticky top-2 z-30 flex justify-end mb-2 pointer-events-none"
        }
      >
        <div className="pointer-events-auto">
          <NoteFindBar
            query={findQuery}
            onQueryChange={(next) => {
              setFindQuery(next);
              setFindActiveIdx(0);
            }}
            caseSensitive={findCaseSensitive}
            onToggleCaseSensitive={() => {
              setFindCaseSensitive((v) => !v);
              setFindActiveIdx(0);
            }}
            matchCount={totalMatches}
            activeIndex={normalizedFindIdx}
            activeLine={activeEditorMatch?.line}
            onNext={handleFindNext}
            onPrev={handleFindPrev}
            onClose={handleCloseFind}
            inputRef={findInputRef}
          />
        </div>
      </div>
    ) : null;

  const renderEditor = (isSplit: boolean) => {
    const showBackdrop = Boolean(editorBackdropNodes);
    const sharedTextCls = fullBleed
      ? "px-10 py-8 font-mono text-[13px] leading-[1.7]"
      : "p-4 font-mono text-[12.5px] leading-[1.7]";

    return (
      <div
        className={`relative flex flex-col min-w-0 ${fullBleed ? "h-full flex-1" : "flex-1 rounded-xl border overflow-hidden"}`}
        style={
          fullBleed
            ? undefined
            : {
                backgroundColor: "var(--surface-subtle)",
                borderColor: "var(--hairline-strong)",
              }
        }
      >
        {showBackdrop && (
          <div
            ref={backdropRef}
            aria-hidden="true"
            className={`md-find-backdrop absolute inset-0 overflow-hidden whitespace-pre-wrap break-words ${sharedTextCls}`}
          >
            {editorBackdropNodes}
          </div>
        )}
        <textarea
          ref={taRef}
          autoFocus={autoFocus}
          value={value}
          placeholder={placeholder}
          onScroll={(e) => {
            if (backdropRef.current) {
              backdropRef.current.scrollTop = e.currentTarget.scrollTop;
              backdropRef.current.scrollLeft = e.currentTarget.scrollLeft;
            }
          }}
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
              ? "relative z-10 flex-1 w-full h-full overflow-y-auto px-10 py-8 bg-transparent font-mono text-[13px] leading-[1.7] focus:outline-none focus:shadow-none resize-none"
              : `relative z-10 w-full ${isSplit ? "min-h-[62vh] h-full" : "min-h-[58vh]"} p-4 bg-transparent font-mono text-[12.5px] leading-[1.7] focus:outline-none focus:shadow-none resize-y`
          }
          style={{ color: "var(--ink)" }}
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
            <span>Link note</span>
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
  };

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
          findQuery={findOpen ? findQuery : ""}
          findCaseSensitive={findCaseSensitive}
          activeMatchIndex={normalizedFindIdx}
          onMatchCountChange={setPreviewMatchCount}
        />
      </div>
    </div>
  );

  if (mode === "read") {
    return (
      <div className={fullBleed ? "relative flex-1 min-h-0 flex flex-col overflow-hidden" : "relative"}>
        {renderFindOverlay()}
        {renderPreview()}
      </div>
    );
  }
  if (mode === "edit") {
    return (
      <div className={fullBleed ? "relative flex-1 min-h-0 flex flex-col overflow-hidden" : "relative"}>
        {renderFindOverlay()}
        {renderEditor(false)}
      </div>
    );
  }
  return (
    <div className={fullBleed ? "relative flex-1 min-h-0 flex flex-col overflow-hidden" : "relative"}>
      {renderFindOverlay()}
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
    </div>
  );
}
