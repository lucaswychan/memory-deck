import katex from "katex";
import "katex/dist/katex.min.css";

const MAX_CACHE_ENTRIES = 512;
const renderCache = new Map<string, string>();

/** Ultra-fast check so notes without LaTeX delimiters pay zero math-parsing overhead. */
export function hasLatexMath(text: string): boolean {
  return text.includes("$") || text.includes("\\(") || text.includes("\\[");
}

/**
 * Render a LaTeX expression to safe KaTeX HTML with an LRU cache.
 * Uses `trust: false` (XSS-safe) and `throwOnError: false` so half-typed formulas
 * in live Split Preview degrade gracefully without breaking the view.
 */
export function renderLatexToHtml(tex: string, displayMode: boolean): string {
  const trimmed = tex.trim();
  if (!trimmed) return "";
  const cacheKey = `${displayMode ? "D" : "I"}:${trimmed}`;
  const cached = renderCache.get(cacheKey);
  if (cached !== undefined) {
    renderCache.delete(cacheKey);
    renderCache.set(cacheKey, cached);
    return cached;
  }

  let html: string;
  try {
    html = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
      maxExpand: 200,
      maxSize: 20,
      errorColor: "#be2424",
    });
  } catch {
    const escaped = trimmed
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    html = `<code class="font-mono text-xs">${escaped}</code>`;
  }

  if (renderCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = renderCache.keys().next().value;
    if (oldest !== undefined) renderCache.delete(oldest);
  }
  renderCache.set(cacheKey, html);
  return html;
}

export interface InlineMathMatch {
  start: number;
  end: number;
  tex: string;
  displayMode: boolean;
}

function isEscaped(text: string, index: number): boolean {
  let bs = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) bs++;
  return bs % 2 === 1;
}

/**
 * Match inline LaTeX starting strictly at `pos`:
 * - `\(...\)` (inline math)
 * - `\[...\]` (inline-embedded display math)
 * - `$$...$$` (inline-embedded display math)
 * - `$...$` (Pandoc/GitHub-safe inline math that never misfires on currency like `$0.60–$2.98`, `HK$30k`, or `$10 and $20`)
 */
export function matchInlineMathAt(text: string, pos: number): InlineMathMatch | null {
  const len = text.length;
  if (pos >= len) return null;

  // 1. `\(...\)`
  if (text[pos] === "\\" && text[pos + 1] === "(" && !isEscaped(text, pos)) {
    let i = pos + 2;
    while (i < len - 1) {
      if (text[i] === "\n") return null;
      if (text[i] === "\\" && text[i + 1] === ")" && !isEscaped(text, i)) {
        const tex = text.slice(pos + 2, i).trim();
        if (!tex) return null;
        return { start: pos, end: i + 2, tex, displayMode: false };
      }
      i++;
    }
    return null;
  }

  // 2. `\[...\]`
  if (text[pos] === "\\" && text[pos + 1] === "[" && !isEscaped(text, pos)) {
    let i = pos + 2;
    while (i < len - 1) {
      if (text[i] === "\\" && text[i + 1] === "]" && !isEscaped(text, i)) {
        const tex = text.slice(pos + 2, i).trim();
        if (!tex) return null;
        return { start: pos, end: i + 2, tex, displayMode: true };
      }
      i++;
    }
    return null;
  }

  if (text[pos] !== "$" || isEscaped(text, pos)) return null;

  // 3. Inline `$$...$$`
  if (text[pos + 1] === "$") {
    let i = pos + 2;
    while (i < len - 1) {
      if (text[i] === "$" && text[i + 1] === "$" && !isEscaped(text, i)) {
        const tex = text.slice(pos + 2, i).trim();
        if (!tex) return null;
        return { start: pos, end: i + 2, tex, displayMode: true };
      }
      i++;
    }
    return null;
  }

  // 4. Strict Pandoc / GFM `$ ... $` (currency-safe!)
  const prevChar = pos > 0 ? text[pos - 1] : "";
  const nextChar = pos + 1 < len ? text[pos + 1] : "";
  // Opening `$` cannot be followed by whitespace or newline or `$`
  if (!nextChar || /\s/.test(nextChar) || nextChar === "$") return null;
  // Reject currency prefixes like `HK$30k`, `US$50`, `S$100` or trailing numeric `50$`
  if (/[0-9]/.test(prevChar)) return null;
  if (/[A-Za-z]/.test(prevChar) && /[0-9]/.test(nextChar)) return null;

  let i = pos + 1;
  while (i < len) {
    const ch = text[i];
    if (ch === "\n") return null;
    if (ch === "$" && !isEscaped(text, i)) {
      const beforeClose = text[i - 1];
      const afterClose = i + 1 < len ? text[i + 1] : "";
      // Closing `$` cannot be preceded by whitespace, nor followed by a digit (blocks `$0.60–$2.98` & `$10/$20`) or another `$`
      if (/\s/.test(beforeClose) || /[0-9]/.test(afterClose) || afterClose === "$") {
        return null;
      }
      const tex = text.slice(pos + 1, i);
      if (!tex.trim()) return null;
      return { start: pos, end: i + 1, tex, displayMode: false };
    }
    i++;
  }
  return null;
}
