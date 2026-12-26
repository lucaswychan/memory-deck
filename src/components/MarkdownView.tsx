import React, { useState } from "react";
import { Check, Copy } from "lucide-react";
import { api } from "../api";

function isTauriDesktop(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export interface ParsedFrontmatter {
  meta: Record<string, string>;
  tags: string[];
  body: string;
}

/**
 * Cleanly parses YAML frontmatter (scalars + YAML list `tags:`) and returns the clean Markdown body.
 * Requires a real closing `---` line so horizontal rules inside Markdown are never mistaken for frontmatter.
 */
export function splitFrontmatter(raw: string): ParsedFrontmatter {
  const norm = raw.replace(/\r\n/g, "\n");
  if (!norm.startsWith("---\n")) {
    return { meta: {}, tags: [], body: norm };
  }
  const rest = norm.slice(4);
  const closeMatch = rest.match(/\n---(?:\n|$)/);
  if (!closeMatch || closeMatch.index === undefined) {
    return { meta: {}, tags: [], body: norm };
  }
  const fmBlock = rest.slice(0, closeMatch.index);
  const body = rest.slice(closeMatch.index + closeMatch[0].length).replace(/^\n+/, "");

  const meta: Record<string, string> = {};
  const tags: string[] = [];
  let inTagsList = false;

  for (const line of fmBlock.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (inTagsList && /^\s+-\s+/.test(line)) {
      const tag = trimmed.replace(/^-\s+/, "").replace(/^["']|["']$/g, "").trim();
      if (tag) tags.push(tag);
      continue;
    }

    inTagsList = false;
    const colonIdx = line.indexOf(":");
    if (colonIdx > 0 && !line.startsWith(" ")) {
      const k = line.slice(0, colonIdx).trim();
      const rawVal = line.slice(colonIdx + 1).trim();
      if (k === "tags") {
        if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
          rawVal
            .slice(1, -1)
            .split(",")
            .map((t) => t.trim().replace(/^["']|["']$/g, ""))
            .filter(Boolean)
            .forEach((t) => tags.push(t));
        } else if (!rawVal) {
          inTagsList = true;
        } else {
          tags.push(rawVal.replace(/^["']|["']$/g, ""));
        }
      } else {
        const cleaned = rawVal.replace(/^["']|["']$/g, "").trim();
        if (cleaned) meta[k] = cleaned;
      }
    }
  }

  return { meta, tags, body };
}

/** Resolve an Obsidian wikilink target like `01_context/system_patterns` or `ADR-001` against known vault paths. */
export function resolveWikilinkPath(target: string, knownPaths: string[]): string | null {
  const clean = target.split("#")[0].trim().replace(/^\.?\//, "");
  if (!clean) return null;
  const withMd = clean.endsWith(".md") ? clean : `${clean}.md`;
  const lowerClean = clean.toLowerCase();
  const lowerMd = withMd.toLowerCase();

  for (const p of knownPaths) {
    const pl = p.toLowerCase();
    if (pl === lowerMd || pl === lowerClean) return p;
  }
  const strippedPrefix = lowerClean.replace(/^(adr|fact|lesson|src)-/, "");
  for (const p of knownPaths) {
    const pl = p.toLowerCase();
    const base = pl.split("/").pop() ?? pl;
    const stem = base.replace(/\.md$/, "");
    if (
      base === lowerMd ||
      stem === lowerClean ||
      stem.startsWith(`${lowerClean}-`) ||
      (strippedPrefix !== lowerClean && (stem === strippedPrefix || stem.startsWith(`${strippedPrefix}-`)))
    ) {
      return p;
    }
  }
  return null;
}

interface MarkdownViewProps {
  content: string;
  stripFrontmatter?: boolean;
  knownPaths?: string[];
  onOpenWikilink?: (target: string, resolved: string | null) => void;
  onToggleCheckbox?: (bodyLineIndex: number, nextChecked: boolean) => void;
  className?: string;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Fallback for WKWebView clipboard restrictions
      const ta = document.createElement("textarea");
      ta.value = code;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div
      className="my-3 rounded-lg border overflow-hidden select-text"
      style={{ backgroundColor: "var(--surface-subtle)", borderColor: "var(--hairline)" }}
    >
      <div
        className="px-3 py-1.5 border-b flex items-center justify-between text-[11px]"
        style={{ borderColor: "var(--hairline)", color: "var(--ink-3)" }}
      >
        <span className="font-mono">{lang || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded btn-ghost cursor-pointer text-[11px]"
        >
          {copied ? <Check className="w-3 h-3" style={{ color: "var(--ok)" }} /> : <Copy className="w-3 h-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre
        className="p-3.5 overflow-x-auto text-[12px] leading-[1.55] font-mono m-0"
        style={{ color: "var(--ink)" }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

/**
 * Recursive inline Markdown compiler:
 * Handles inline `code`, `[[wikilink|alias]]`, `[label](url)`, `***bold italic***`,
 * `**bold**`, `__bold__`, `*italic*`, `_italic_`, and `~~strikethrough~~` cleanly with zero raw markers.
 */
function renderInline(
  text: string,
  onOpenWikilink?: (target: string, resolved: string | null) => void,
  knownPaths?: string[],
  keyPrefix = "in"
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern =
    /(`[^`\n]+`|\[\[[^\]]+\]\]|\[[^\]]+\]\((?:https?:\/\/|mailto:|file:\/\/)[^)\s]+\)|\*\*\*[^*\n]+?\*\*\*|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\*(?!\s)[^*\n]+?(?<!\s)\*|\b_(?!\s)[^_\n]+?(?<!\s)_\b)/g;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded text-[12px] font-mono"
          style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("[[") && token.endsWith("]]")) {
      const inner = token.slice(2, -2);
      const [rawTarget, alias] = inner.split("|");
      const target = rawTarget.trim();
      const label = (alias ?? rawTarget.split("/").pop() ?? rawTarget).trim();
      const resolved = knownPaths ? resolveWikilinkPath(target, knownPaths) : "__unchecked__";
      const isBroken = Boolean(knownPaths && resolved === null);
      const linkStyle = isBroken
        ? {
            backgroundColor: "var(--warn-soft)",
            color: "var(--warn)",
            borderBottom: "1px dashed var(--warn)",
          }
        : { backgroundColor: "var(--accent-soft)", color: "var(--accent)" };

      if (onOpenWikilink) {
        nodes.push(
          <button
            key={key}
            type="button"
            onClick={() => onOpenWikilink(target, resolved === "__unchecked__" ? null : resolved)}
            className="inline px-1 py-0.5 rounded text-[12.5px] font-medium hover:underline cursor-pointer"
            style={linkStyle}
            title={isBroken ? `Missing note: ${target}` : `Open ${target}`}
          >
            {label}
          </button>
        );
      } else {
        nodes.push(
          <span
            key={key}
            className="px-1 py-0.5 rounded text-[12.5px] font-medium"
            style={linkStyle}
          >
            {label}
          </span>
        );
      }
    } else if (token.startsWith("[")) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        const href = linkMatch[2];
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (isTauriDesktop() && (href.startsWith("http://") || href.startsWith("https://") || href.startsWith("mailto:"))) {
                e.preventDefault();
                void api.openExternalUrl(href);
              }
            }}
            className="underline decoration-1 underline-offset-2 cursor-pointer"
            style={{ color: "var(--accent)" }}
          >
            {renderInline(linkMatch[1], onOpenWikilink, knownPaths, key)}
          </a>
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith("***") && token.endsWith("***")) {
      nodes.push(
        <strong key={key} className="font-semibold italic" style={{ color: "var(--ink)" }}>
          {renderInline(token.slice(3, -3), onOpenWikilink, knownPaths, key)}
        </strong>
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(
        <strong key={key} className="font-semibold" style={{ color: "var(--ink)" }}>
          {renderInline(token.slice(2, -2), onOpenWikilink, knownPaths, key)}
        </strong>
      );
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(
        <del key={key} style={{ color: "var(--ink-3)" }}>
          {renderInline(token.slice(2, -2), onOpenWikilink, knownPaths, key)}
        </del>
      );
    } else if (
      (token.startsWith("*") && token.endsWith("*")) ||
      (token.startsWith("_") && token.endsWith("_"))
    ) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(token.slice(1, -1), onOpenWikilink, knownPaths, key)}
        </em>
      );
    } else {
      nodes.push(token);
    }

    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!t.includes("|")) return false;
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(t);
}

/**
 * Full GFM + Obsidian Markdown viewer with clean Quiet Paper typography and full text selection.
 */
export function MarkdownView({
  content,
  stripFrontmatter = false,
  knownPaths,
  onOpenWikilink,
  onToggleCheckbox,
  className = "",
}: MarkdownViewProps) {
  const raw = stripFrontmatter ? splitFrontmatter(content).body : content.replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 1. Fenced code block (``` or ~~~)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2].trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      blocks.push(<CodeBlock key={`code-${i}`} lang={lang} code={codeLines.join("\n")} />);
      continue;
    }

    // 2. Horizontal rule (---, ***, ___)
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(
        <hr key={`hr-${i}`} className="my-4 border-0 border-t" style={{ borderColor: "var(--hairline)" }} />
      );
      i++;
      continue;
    }

    // 3. Headings (h1..h6)
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const text = hMatch[2].trim();
      const cls =
        level === 1
          ? "text-[19px] font-semibold pt-2 pb-1"
          : level === 2
          ? "text-[15.5px] font-semibold pt-4 pb-0.5"
          : level === 3
          ? "text-[14px] font-semibold pt-3"
          : "text-[13px] font-semibold pt-2.5";
      blocks.push(
        <div key={`h-${i}`} className={cls} style={{ color: "var(--ink)" }}>
          {renderInline(text, onOpenWikilink, knownPaths, `h-${i}`)}
        </div>
      );
      i++;
      continue;
    }

    // 4. Blockquote & Obsidian Callouts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`)
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      const calloutMatch = quoteLines[0]?.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO)\]\s*(.*)$/i);
      if (calloutMatch) {
        const kind = calloutMatch[1].toUpperCase();
        const customTitle = calloutMatch[2].trim();
        const titleLabel =
          customTitle || kind.charAt(0) + kind.slice(1).toLowerCase();
        const tone =
          kind === "WARNING"
            ? { bg: "var(--warn-soft)", border: "var(--warn)", title: "var(--warn)" }
            : kind === "CAUTION"
            ? { bg: "var(--err-soft)", border: "var(--err)", title: "var(--err)" }
            : kind === "TIP"
            ? { bg: "var(--ok-soft)", border: "var(--ok)", title: "var(--ok)" }
            : { bg: "var(--accent-soft)", border: "var(--accent)", title: "var(--accent)" };
        const bodyLines = quoteLines.slice(1);
        blocks.push(
          <div
            key={`co-${i}`}
            className="my-3 pl-3.5 pr-3.5 py-2.5 rounded-lg border-l-2 space-y-1 text-[13px]"
            style={{ backgroundColor: tone.bg, borderColor: tone.border }}
          >
            <div className="text-[12px] font-semibold" style={{ color: tone.title }}>
              {titleLabel}
            </div>
            {bodyLines.map((ql, qIdx) =>
              ql ? (
                <p key={qIdx} style={{ color: "var(--ink-2)" }}>
                  {renderInline(ql, onOpenWikilink, knownPaths, `co-${i}-${qIdx}`)}
                </p>
              ) : (
                <div key={qIdx} className="h-1" />
              )
            )}
          </div>
        );
      } else {
        blocks.push(
          <blockquote
            key={`bq-${i}`}
            className="my-2.5 pl-3.5 py-1 border-l-2 space-y-1 text-[13px] italic"
            style={{ borderColor: "var(--hairline-strong)", color: "var(--ink-2)" }}
          >
            {quoteLines.map((ql, qIdx) =>
              ql ? (
                <p key={qIdx}>{renderInline(ql, onOpenWikilink, knownPaths, `bq-${i}-${qIdx}`)}</p>
              ) : (
                <div key={qIdx} className="h-1" />
              )
            )}
          </blockquote>
        );
      }
      continue;
    }

    // 5. GFM Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = parseTableRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && !lines[i].trim().startsWith("#")) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-3 overflow-x-auto rounded-lg border"
          style={{ borderColor: "var(--hairline)" }}
        >
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead>
              <tr style={{ backgroundColor: "var(--surface-subtle)" }}>
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    className="px-3 py-2 font-semibold border-b"
                    style={{ borderColor: "var(--hairline)", color: "var(--ink)" }}
                  >
                    {renderInline(h, onOpenWikilink, knownPaths, `th-${i}-${hi}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className="border-b last:border-b-0" style={{ borderColor: "var(--hairline)" }}>
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-3 py-2 align-top" style={{ color: "var(--ink-2)" }}>
                      {renderInline(row[ci] ?? "", onOpenWikilink, knownPaths, `td-${i}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // 6. Unordered / Interactive Task / Ordered list block
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const items: {
        lineIndex: number;
        indent: number;
        marker: string;
        checked: boolean | null;
        text: string;
      }[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (!m) break;
        const indent = Math.min(3, Math.floor(m[1].length / 2));
        let itemText = m[3];
        let checked: boolean | null = null;
        if (itemText.startsWith("[x] ") || itemText.startsWith("[X] ")) {
          checked = true;
          itemText = itemText.slice(4);
        } else if (itemText.startsWith("[ ] ")) {
          checked = false;
          itemText = itemText.slice(4);
        }
        items.push({
          lineIndex: i,
          indent,
          marker: /^\d+\.$/.test(m[2]) ? m[2] : "•",
          checked,
          text: itemText,
        });
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-2 space-y-1.5 list-none p-0">
          {items.map((it, idx) => (
            <li
              key={idx}
              className="flex items-start gap-2"
              style={{ paddingLeft: `${it.indent * 16}px`, color: "var(--ink-2)" }}
            >
              {it.checked !== null ? (
                onToggleCheckbox ? (
                  <button
                    type="button"
                    aria-label={it.checked ? "Mark task incomplete" : "Mark task complete"}
                    onClick={() => onToggleCheckbox(it.lineIndex, !it.checked)}
                    className="mt-1 w-3.5 h-3.5 rounded border inline-flex items-center justify-center shrink-0 text-[10px] cursor-pointer transition-colors"
                    style={{
                      borderColor: it.checked ? "var(--accent)" : "var(--hairline-strong)",
                      backgroundColor: it.checked ? "var(--accent)" : "transparent",
                      color: "#fff",
                    }}
                  >
                    {it.checked ? "✓" : ""}
                  </button>
                ) : (
                  <span
                    className="mt-1 w-3.5 h-3.5 rounded border inline-flex items-center justify-center shrink-0 text-[10px]"
                    style={{
                      borderColor: it.checked ? "var(--accent)" : "var(--hairline-strong)",
                      backgroundColor: it.checked ? "var(--accent)" : "transparent",
                      color: "#fff",
                    }}
                  >
                    {it.checked ? "✓" : ""}
                  </span>
                )
              ) : (
                <span className="shrink-0 select-none" style={{ color: "var(--ink-3)", minWidth: "12px" }}>
                  {it.marker}
                </span>
              )}
              <span
                className={`min-w-0 flex-1 ${it.checked ? "line-through opacity-65" : ""}`}
              >
                {renderInline(it.text, onOpenWikilink, knownPaths, `li-${i}-${idx}`)}
              </span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 7. Standard paragraph (merge consecutive plain lines until blank/block token)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(`{3,}|~{3,})/.test(lines[i].trim()) &&
      !/^#{1,6}\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !/^\s*([-*+]|\d+\.)\s+/.test(lines[i]) &&
      !(lines[i].trim().includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(
      <p key={`p-${i}`} className="my-2" style={{ color: "var(--ink-2)" }}>
        {renderInline(paraLines.join(" "), onOpenWikilink, knownPaths, `p-${i}`)}
      </p>
    );
  }

  return (
    <div
      className={`select-text text-[13.5px] leading-[1.68] max-w-[68ch] ${className}`}
      style={{ color: "var(--ink)" }}
    >
      {blocks.length > 0 ? (
        blocks
      ) : (
        <p className="text-xs" style={{ color: "var(--ink-3)" }}>
          Empty note
        </p>
      )}
    </div>
  );
}
