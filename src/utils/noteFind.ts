export interface TextFindMatch {
  start: number;
  end: number;
  line: number;
  col: number;
}

const MAX_FIND_MATCHES = 5000;

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeNumericQuery(query: string): string {
  return query.replace(/(?<=\d)[,_](?=\d)/g, "");
}

/**
 * Build a numeric-separator-tolerant regex when the query contains digits
 * (e.g., `32000` matches `32,000` / `32_000` / `32000`, and `32,000` matches `32000`).
 */
function buildNumericTolerantPattern(query: string): string | null {
  if (!/\d/.test(query)) return null;
  const compact = normalizeNumericQuery(query);
  if (!compact) return null;

  let pattern = "";
  for (let i = 0; i < compact.length; i++) {
    const ch = compact[i];
    pattern += escapeRegex(ch);
    if (
      ch >= "0" &&
      ch <= "9" &&
      i + 1 < compact.length &&
      compact[i + 1] >= "0" &&
      compact[i + 1] <= "9"
    ) {
      pattern += "[,_]?";
    }
  }
  return pattern;
}

/**
 * Build a safe global RegExp for in-note Find.
 * Uses exact literal matching first; if `sampleText` is provided and literal matching finds 0 hits
 * on a query containing digits (e.g. searching `32000` in a note containing `HK$32,000`),
 * falls back automatically to numeric-separator-tolerant matching.
 */
export function buildFindRegex(
  query: string,
  caseSensitive: boolean,
  sampleText?: string
): RegExp | null {
  if (!query) return null;
  const flags = caseSensitive ? "g" : "gi";
  const literalPattern = escapeRegex(query);
  const literalRe = new RegExp(literalPattern, flags);

  if (sampleText !== undefined && /\d/.test(query)) {
    literalRe.lastIndex = 0;
    if (!literalRe.test(sampleText)) {
      const numericPattern = buildNumericTolerantPattern(query);
      if (numericPattern && numericPattern !== literalPattern) {
        const numericRe = new RegExp(numericPattern, flags);
        if (numericRe.test(sampleText)) {
          numericRe.lastIndex = 0;
          return numericRe;
        }
      }
    }
    literalRe.lastIndex = 0;
  }

  return literalRe;
}

/** Compute exact character spans and 1-based line/column positions inside raw Markdown text. */
export function findTextRanges(
  text: string,
  query: string,
  caseSensitive: boolean
): TextFindMatch[] {
  const re = buildFindRegex(query, caseSensitive, text);
  if (!re) return [];

  const matches: TextFindMatch[] = [];
  let line = 1;
  let lineStart = 0;
  let cursor = 0;
  let m: RegExpExecArray | null;

  re.lastIndex = 0;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    const start = m.index;
    const end = start + m[0].length;
    while (cursor < start) {
      if (text.charCodeAt(cursor) === 10) {
        line += 1;
        lineStart = cursor + 1;
      }
      cursor += 1;
    }
    matches.push({
      start,
      end,
      line,
      col: start - lineStart + 1,
    });
    if (matches.length >= MAX_FIND_MATCHES) break;
  }

  return matches;
}

/** Extract a clean single-line selection (1..80 chars) to prefill Cmd+F like VS Code / macOS Notes. */
export function getActiveSelectionForFind(ta?: HTMLTextAreaElement | null): string | null {
  if (ta && document.activeElement === ta) {
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    if (end > start && end - start <= 80) {
      const sel = ta.value.slice(start, end);
      if (!sel.includes("\n") && sel.trim().length > 0) return sel;
    }
    return null;
  }
  const winSel = window.getSelection()?.toString() ?? "";
  if (winSel.length > 0 && winSel.length <= 80 && !winSel.includes("\n") && winSel.trim().length > 0) {
    return winSel;
  }
  return null;
}
