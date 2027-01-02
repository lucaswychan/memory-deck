import React from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

interface NoteFindBarProps {
  query: string;
  onQueryChange: (next: string) => void;
  caseSensitive: boolean;
  onToggleCaseSensitive: () => void;
  matchCount: number;
  activeIndex: number;
  activeLine?: number;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  className?: string;
}

/**
 * Floating Liquid Glass Find bar for in-note search (⌘F, Enter / ⇧Enter, ⌘G / ⌘⇧G, Esc).
 */
export function NoteFindBar({
  query,
  onQueryChange,
  caseSensitive,
  onToggleCaseSensitive,
  matchCount,
  activeIndex,
  activeLine,
  onNext,
  onPrev,
  onClose,
  inputRef,
  className = "",
}: NoteFindBarProps) {
  const hasQuery = query.length > 0;
  const displayIdx = matchCount > 0 ? ((activeIndex % matchCount) + matchCount) % matchCount + 1 : 0;

  return (
    <div
      role="search"
      aria-label="Find in current note"
      onClick={(e) => e.stopPropagation()}
      className={`glass-panel glass-bevel rounded-xl px-2.5 py-1.5 flex items-center gap-1.5 ${className}`}
    >
      <Search className="w-3.5 h-3.5 shrink-0 ml-0.5" style={{ color: "var(--ink-3)" }} />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            if (matchCount > 0) {
              if (e.shiftKey) onPrev();
              else onNext();
            }
            return;
          }
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
            e.preventDefault();
            if (matchCount > 0) {
              if (e.shiftKey) onPrev();
              else onNext();
            }
          }
        }}
        placeholder="Find in note…"
        spellCheck={false}
        className="w-44 sm:w-52 bg-transparent text-xs focus:outline-none focus:shadow-none"
        style={{ color: "var(--ink)" }}
      />

      {hasQuery && (
        <span
          className="text-[11px] font-mono tabular shrink-0 px-1"
          style={{ color: matchCount > 0 ? "var(--ink-2)" : "var(--err)" }}
        >
          {matchCount > 0
            ? activeLine
              ? `${displayIdx}/${matchCount} · L${activeLine}`
              : `${displayIdx}/${matchCount}`
            : "0/0"}
        </span>
      )}

      <button
        type="button"
        aria-pressed={caseSensitive}
        onClick={onToggleCaseSensitive}
        title="Match case"
        className="h-6 px-1.5 rounded-md text-[11px] font-mono font-semibold cursor-pointer transition-colors shrink-0"
        style={
          caseSensitive
            ? { backgroundColor: "var(--accent-soft)", color: "var(--accent)" }
            : { color: "var(--ink-3)" }
        }
      >
        Aa
      </button>

      <div className="h-3.5 w-px mx-0.5 shrink-0" style={{ backgroundColor: "var(--hairline-strong)" }} />

      <button
        type="button"
        disabled={matchCount === 0}
        onClick={onPrev}
        title="Previous match (⇧↵)"
        className="p-1 rounded-md btn-ghost cursor-pointer disabled:opacity-35 disabled:cursor-default shrink-0"
        style={{ color: "var(--ink-2)" }}
      >
        <ChevronUp className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        disabled={matchCount === 0}
        onClick={onNext}
        title="Next match (↵)"
        className="p-1 rounded-md btn-ghost cursor-pointer disabled:opacity-35 disabled:cursor-default shrink-0"
        style={{ color: "var(--ink-2)" }}
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onClose}
        title="Close (Esc)"
        className="p-1 rounded-md btn-ghost cursor-pointer shrink-0"
        style={{ color: "var(--ink-3)" }}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

/**
 * Render search snippets containing `[matched]` bracket markers from SQLite FTS5 / exact body search
 * with clean inline highlight chips instead of raw square brackets.
 */
export function SnippetText({
  snippet,
  className = "",
  style,
}: {
  snippet: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  if (!snippet) return null;
  const parts: React.ReactNode[] = [];
  const re = /\[([^\[\]]{1,80})\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = re.exec(snippet)) !== null) {
    if (m.index > last) {
      parts.push(snippet.slice(last, m.index));
    }
    parts.push(
      <mark key={idx++} className="md-snippet-mark">
        {m[1]}
      </mark>
    );
    last = m.index + m[0].length;
  }
  if (last < snippet.length) {
    parts.push(snippet.slice(last));
  }

  return (
    <span className={className} style={style}>
      {parts.length > 0 ? parts : snippet}
    </span>
  );
}
