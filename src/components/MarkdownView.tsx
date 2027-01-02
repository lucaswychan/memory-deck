import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api } from "../api";
import { hasLatexMath, matchInlineMathAt, renderLatexToHtml } from "../utils/latex";
import { buildFindRegex } from "../utils/noteFind";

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
        const cleaned = rawVal
          .replace(/^["']|["']$/g, "")
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, "\\")
          .trim();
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
  findQuery?: string;
  findCaseSensitive?: boolean;
  activeMatchIndex?: number;
  onMatchCountChange?: (count: number) => void;
  className?: string;
}

function CodeBlock({
  lang,
  code,
  renderedCode,
}: {
  lang: string;
  code: string;
  renderedCode?: React.ReactNode;
}) {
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
        <code>{renderedCode ?? code}</code>
      </pre>
    </div>
  );
}

function MathBlock({ tex }: { tex: string }) {
  const html = renderLatexToHtml(tex, true);
  if (!html) return null;
  return (
    <div
      className="md-math-block select-text"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function MathInline({ tex, displayMode = false }: { tex: string; displayMode?: boolean }) {
  const html = renderLatexToHtml(tex, displayMode);
  if (!html) return null;
  if (displayMode) {
    return (
      <span
        className="md-math-block block select-text"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <span
      className="md-math-inline select-text"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

const PLACEHOLDER_RE = /\uE000(\d+)\uE001/g;

/**
 * Stage 1 inline tokenizer: extracts inline code spans, inline LaTeX math (`$...$`, `\(...\)`,
 * `$$...$$`, `\[...\]`), and escaped `\$` into Private-Use placeholders BEFORE Markdown emphasis
 * runs. This guarantees `_` and `*` inside equations (like `$\sigma_u$`, `$H_{\text{inv}}$`,
 * `$a * b$`) never collide with italic/bold markers, and equations inside `**bold**` compile cleanly.
 */
function protectCodeAndMath(
  text: string,
  keyPrefix: string
): { masked: string; slots: React.ReactNode[] } {
  if (!text.includes("`") && !hasLatexMath(text)) {
    return { masked: text, slots: [] };
  }
  const slots: React.ReactNode[] = [];
  let out = "";
  let i = 0;
  const len = text.length;

  while (i < len) {
    // 1. Inline code span (`...`) takes highest precedence so `$x$` inside backticks stays literal
    if (text[i] === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > i + 1 && !text.slice(i + 1, close).includes("\n")) {
        const idx = slots.length;
        slots.push(
          <code
            key={`${keyPrefix}-c-${idx}`}
            className="px-1.5 py-0.5 rounded text-[12px] font-mono"
            style={{ backgroundColor: "var(--surface-subtle)", color: "var(--ink)" }}
          >
            {text.slice(i + 1, close)}
          </code>
        );
        out += `\uE000${idx}\uE001`;
        i = close + 1;
        continue;
      }
    }

    // 2. Escaped currency `\$` -> literal `$`
    if (text[i] === "\\" && text[i + 1] === "$") {
      const idx = slots.length;
      slots.push("$");
      out += `\uE000${idx}\uE001`;
      i += 2;
      continue;
    }

    // 3. Inline LaTeX (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`)
    if (text[i] === "$" || text[i] === "\\") {
      const m = matchInlineMathAt(text, i);
      if (m) {
        const idx = slots.length;
        slots.push(
          <MathInline
            key={`${keyPrefix}-m-${idx}`}
            tex={m.tex}
            displayMode={m.displayMode}
          />
        );
        out += `\uE000${idx}\uE001`;
        i = m.end;
        continue;
      }
    }

    out += text[i];
    i++;
  }

  return { masked: out, slots };
}

function restorePlaceholders(text: string, slots: React.ReactNode[], keyPrefix: string): React.ReactNode[] {
  if (slots.length === 0 || !text.includes("\uE000")) return [text];
  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((m = PLACEHOLDER_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const slotIdx = Number(m[1]);
    out.push(<React.Fragment key={`${keyPrefix}-r-${slotIdx}-${m.index}`}>{slots[slotIdx]}</React.Fragment>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Recursive inline Markdown + LaTeX compiler:
 * Handles inline `code`, LaTeX `$...$` / `\(...\)`, `[[wikilink|alias]]`, `[label](url)`,
 * `***bold italic***`, `**bold**`, `__bold__`, `*italic*`, `_italic_`, and `~~strikethrough~~`.
 */
function renderInline(
  text: string,
  onOpenWikilink?: (target: string, resolved: string | null) => void,
  knownPaths?: string[],
  keyPrefix = "in",
  inheritedSlots?: React.ReactNode[]
): React.ReactNode[] {
  const { masked, slots } = inheritedSlots
    ? { masked: text, slots: inheritedSlots }
    : protectCodeAndMath(text, keyPrefix);

  const nodes: React.ReactNode[] = [];
  const pattern =
    /(\[\[[^\]]+\]\]|\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)|\*\*\*[^*\n]+?\*\*\*|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\*(?!\s)[^*\n]+?(?<!\s)\*|\b_(?!\s)[^_\n]+?(?<!\s)_\b)/g;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(masked)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(...restorePlaceholders(masked.slice(lastIdx, match.index), slots, `${keyPrefix}-t-${idx}`));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (token.startsWith("[[") && token.endsWith("]]")) {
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
            {renderInline(linkMatch[1], onOpenWikilink, knownPaths, key, slots)}
          </a>
        );
      } else {
        nodes.push(...restorePlaceholders(token, slots, key));
      }
    } else if (token.startsWith("***") && token.endsWith("***")) {
      nodes.push(
        <strong key={key} className="font-semibold italic" style={{ color: "var(--ink)" }}>
          {renderInline(token.slice(3, -3), onOpenWikilink, knownPaths, key, slots)}
        </strong>
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(
        <strong key={key} className="font-semibold" style={{ color: "var(--ink)" }}>
          {renderInline(token.slice(2, -2), onOpenWikilink, knownPaths, key, slots)}
        </strong>
      );
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(
        <del key={key} style={{ color: "var(--ink-3)" }}>
          {renderInline(token.slice(2, -2), onOpenWikilink, knownPaths, key, slots)}
        </del>
      );
    } else if (
      (token.startsWith("*") && token.endsWith("*")) ||
      (token.startsWith("_") && token.endsWith("_"))
    ) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(token.slice(1, -1), onOpenWikilink, knownPaths, key, slots)}
        </em>
      );
    } else {
      nodes.push(...restorePlaceholders(token, slots, key));
    }

    lastIdx = match.index + token.length;
  }

  if (lastIdx < masked.length) {
    nodes.push(...restorePlaceholders(masked.slice(lastIdx), slots, `${keyPrefix}-end`));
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

const MAX_RENDERED_HIGHLIGHTS = 5000;

function highlightTextString(
  text: string,
  regex: RegExp,
  activeIdx: number,
  counter: { count: number },
  keyPrefix: string
): React.ReactNode {
  if (!text || counter.count >= MAX_RENDERED_HIGHLIGHTS) return text;
  regex.lastIndex = 0;
  let m = regex.exec(text);
  if (!m) return text;

  const out: React.ReactNode[] = [];
  let last = 0;
  while (m !== null && counter.count < MAX_RENDERED_HIGHLIGHTS) {
    if (m[0].length === 0) {
      regex.lastIndex += 1;
      m = regex.exec(text);
      continue;
    }
    if (m.index > last) {
      out.push(text.slice(last, m.index));
    }
    const idx = counter.count++;
    out.push(
      <mark
        key={`${keyPrefix}-fm-${idx}`}
        className="md-find-match"
        data-find-idx={idx}
        data-find-active={idx === activeIdx ? "true" : undefined}
      >
        {m[0]}
      </mark>
    );
    last = m.index + m[0].length;
    m = regex.exec(text);
  }
  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

function highlightReactNode(
  node: React.ReactNode,
  regex: RegExp,
  activeIdx: number,
  counter: { count: number },
  keyPrefix: string
): React.ReactNode {
  if (node === null || node === undefined || typeof node === "boolean") {
    return node;
  }
  if (typeof node === "string") {
    return highlightTextString(node, regex, activeIdx, counter, keyPrefix);
  }
  if (typeof node === "number") {
    return highlightTextString(String(node), regex, activeIdx, counter, keyPrefix);
  }
  if (Array.isArray(node)) {
    return node.map((child, i) =>
      highlightReactNode(child, regex, activeIdx, counter, `${keyPrefix}-${i}`)
    );
  }
  if (React.isValidElement(node)) {
    if (node.type === MathBlock || node.type === MathInline) {
      return node;
    }
    if (node.type === CodeBlock) {
      const props = node.props as { lang: string; code: string };
      const renderedCode = highlightTextString(
        props.code,
        regex,
        activeIdx,
        counter,
        `${keyPrefix}-cb`
      );
      return React.cloneElement(
        node as React.ReactElement<{ renderedCode?: React.ReactNode }>,
        { renderedCode }
      );
    }
    const props = node.props as { children?: React.ReactNode };
    if (props && props.children !== undefined) {
      const nextChildren = highlightReactNode(
        props.children,
        regex,
        activeIdx,
        counter,
        `${keyPrefix}-c`
      );
      if (nextChildren !== props.children) {
        return React.cloneElement(
          node as React.ReactElement<{ children?: React.ReactNode }>,
          undefined,
          nextChildren
        );
      }
    }
  }
  return node;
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
  findQuery = "",
  findCaseSensitive = false,
  activeMatchIndex = 0,
  onMatchCountChange,
  className = "",
}: MarkdownViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const raw = stripFrontmatter ? splitFrontmatter(content).body : content.replace(/\r\n/g, "\n");
  const findRegex = useMemo(
    () => (findQuery ? buildFindRegex(findQuery, findCaseSensitive, raw) : null),
    [findQuery, findCaseSensitive, raw]
  );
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
      if (lang.toLowerCase() === "math") {
        blocks.push(<MathBlock key={`math-f-${i}`} tex={codeLines.join("\n")} />);
      } else {
        blocks.push(<CodeBlock key={`code-${i}`} lang={lang} code={codeLines.join("\n")} />);
      }
      continue;
    }

    // 1b. Display LaTeX math block (`$$ ... $$` or `\[ ... \]`, single-line or multi-line)
    if (trimmed.startsWith("$$")) {
      const rest = trimmed.slice(2);
      if (rest.endsWith("$$") && rest.length >= 2) {
        const tex = rest.slice(0, -2).trim();
        if (tex) blocks.push(<MathBlock key={`math-d-${i}`} tex={tex} />);
        i++;
        continue;
      }
      const mathLines: string[] = [];
      if (rest.trim()) mathLines.push(rest);
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (curTrim === "$$") {
          i++;
          break;
        }
        const closePos = cur.lastIndexOf("$$");
        if (closePos >= 0 && cur.slice(closePos + 2).trim() === "") {
          if (cur.slice(0, closePos).trim()) mathLines.push(cur.slice(0, closePos));
          i++;
          break;
        }
        mathLines.push(cur);
        i++;
      }
      const tex = mathLines.join("\n").trim();
      if (tex) blocks.push(<MathBlock key={`math-dm-${i}`} tex={tex} />);
      continue;
    }

    if (trimmed.startsWith("\\[")) {
      const rest = trimmed.slice(2);
      if (rest.endsWith("\\]") && rest.length >= 2) {
        const tex = rest.slice(0, -2).trim();
        if (tex) blocks.push(<MathBlock key={`math-b-${i}`} tex={tex} />);
        i++;
        continue;
      }
      const mathLines: string[] = [];
      if (rest.trim()) mathLines.push(rest);
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (curTrim === "\\]") {
          i++;
          break;
        }
        const closePos = cur.lastIndexOf("\\]");
        if (closePos >= 0 && cur.slice(closePos + 2).trim() === "") {
          if (cur.slice(0, closePos).trim()) mathLines.push(cur.slice(0, closePos));
          i++;
          break;
        }
        mathLines.push(cur);
        i++;
      }
      const tex = mathLines.join("\n").trim();
      if (tex) blocks.push(<MathBlock key={`math-bm-${i}`} tex={tex} />);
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
                      borderColor: it.checked ? "var(--accent-solid)" : "var(--hairline-strong)",
                      backgroundColor: it.checked ? "var(--accent-solid)" : "transparent",
                      color: "#fff",
                    }}
                  >
                    {it.checked ? "✓" : ""}
                  </button>
                ) : (
                  <span
                    className="mt-1 w-3.5 h-3.5 rounded border inline-flex items-center justify-center shrink-0 text-[10px]"
                    style={{
                      borderColor: it.checked ? "var(--accent-solid)" : "var(--hairline-strong)",
                      backgroundColor: it.checked ? "var(--accent-solid)" : "transparent",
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
      !lines[i].trim().startsWith("$$") &&
      !lines[i].trim().startsWith("\\[") &&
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

  // Two-pass count normalization guarantees the active match is always highlighted when matches exist
  let renderedBlocks: React.ReactNode = blocks;
  let matchCount = 0;
  if (findRegex && blocks.length > 0) {
    const countProbe = { count: 0 };
    highlightReactNode(blocks, findRegex, -1, countProbe, "probe");
    matchCount = countProbe.count;
    if (matchCount > 0) {
      const normalizedActive = ((activeMatchIndex % matchCount) + matchCount) % matchCount;
      const renderCounter = { count: 0 };
      renderedBlocks = highlightReactNode(
        blocks,
        findRegex,
        normalizedActive,
        renderCounter,
        "md"
      );
    }
  }

  useEffect(() => {
    onMatchCountChange?.(matchCount);
  }, [matchCount, onMatchCountChange]);

  useEffect(() => {
    if (!findQuery || matchCount === 0) return;
    const raf = window.requestAnimationFrame(() => {
      const activeEl = containerRef.current?.querySelector<HTMLElement>('[data-find-active="true"]');
      activeEl?.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [findQuery, findCaseSensitive, activeMatchIndex, matchCount]);

  return (
    <div
      ref={containerRef}
      className={`select-text text-[13.5px] leading-[1.68] max-w-[68ch] ${className}`}
      style={{ color: "var(--ink)" }}
    >
      {blocks.length > 0 ? (
        renderedBlocks
      ) : (
        <p className="text-xs" style={{ color: "var(--ink-3)" }}>
          Empty note
        </p>
      )}
    </div>
  );
}
