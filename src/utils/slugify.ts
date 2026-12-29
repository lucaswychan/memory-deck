function fnv1aHex(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function slugifyTitle(raw: string, maxLen = 56): string {
  const input = raw.trim();
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  if (cleaned) return cleaned;
  return input ? `note-${fnv1aHex(input)}` : "";
}

export function extractNoteTitle(raw: string, relPath: string): { title: string; bodyWithoutDupH1: string } {
  const norm = raw.replace(/\r\n/g, "\n");
  let fmTitle = "";
  let body = norm;
  if (norm.startsWith("---\n")) {
    const m = norm.slice(4).match(/\n---(?:\n|$)/);
    if (m && m.index !== undefined) {
      const fm = norm.slice(4, 4 + m.index);
      body = norm.slice(4 + m.index + m[0].length).replace(/^\n+/, "");
      for (const line of fm.split("\n")) {
        if (line.startsWith("title:")) {
          fmTitle = line.slice(6).trim().replace(/^["']|["']$/g, "");
          break;
        }
      }
    }
  }
  const trimmedBody = body.trimStart();
  const h1Match = trimmedBody.match(/^#\s+([^\n]+)(?:\r?\n|$)/);
  const title =
    fmTitle ||
    (h1Match ? h1Match[1].trim() : "") ||
    relPath.split("/").pop()?.replace(/\.md$/i, "") ||
    "Untitled";
  const bodyWithoutDupH1 =
    h1Match && h1Match[1].trim().toLowerCase() === title.trim().toLowerCase()
      ? trimmedBody.slice(h1Match[0].length).trimStart()
      : body;
  return { title, bodyWithoutDupH1 };
}

/** Toggle a `- [ ]` or `- [x]` checkbox at a given body line index inside full raw Markdown (preserving YAML frontmatter). */
export function toggleMarkdownCheckboxAtLine(raw: string, bodyLineIndex: number, nextChecked: boolean): string {
  const norm = raw.replace(/\r\n/g, "\n");
  let prefix = "";
  let body = norm;
  if (norm.startsWith("---\n")) {
    const m = norm.slice(4).match(/\n---(?:\n|$)/);
    if (m && m.index !== undefined) {
      const endOfClose = 4 + m.index + m[0].length;
      const afterClose = norm.slice(endOfClose);
      const leadingNewlines = afterClose.match(/^\n+/)?.[0] ?? "";
      prefix = norm.slice(0, endOfClose) + leadingNewlines;
      body = afterClose.slice(leadingNewlines.length);
    }
  }
  const lines = body.split("\n");
  if (bodyLineIndex < 0 || bodyLineIndex >= lines.length) return raw;
  const line = lines[bodyLineIndex];
  const updated = nextChecked
    ? line.replace(/^(\s*[-*+]\s+)\[ \]/, "$1[x]")
    : line.replace(/^(\s*[-*+]\s+)\[[xX]\]/, "$1[ ]");
  if (updated === line) return raw;
  lines[bodyLineIndex] = updated;
  return prefix + lines.join("\n");
}
