/**
 * Lossless YAML frontmatter helpers for MemoryDeck iOS structured note editing.
 * Updates only edited fields (title, tags, status, confidence) while preserving
 * all other frontmatter metadata (`id`, `type`, `updated_by`, `evidence`, `superseded_by`).
 */

export interface EditableNoteParts {
  hasFrontmatter: boolean;
  title: string;
  tags: string[];
  status: string;
  confidence: string;
  body: string;
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    if (s.startsWith('"')) {
      try {
        return String(JSON.parse(s));
      } catch {
        return s.slice(1, -1);
      }
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function splitRawFrontmatter(raw: string): { fmLines: string[]; body: string } | null {
  const normalized = raw.replace(/\r\n/g, "\n");
  const stripped = normalized.startsWith("\uFEFF") ? normalized.slice(1) : normalized;
  if (!stripped.startsWith("---\n")) return null;
  const lines = stripped.split("\n");
  let closeIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx === -1) return null;
  const fmLines = lines.slice(1, closeIdx);
  const body = lines.slice(closeIdx + 1).join("\n").replace(/^\n+/, "");
  return { fmLines, body };
}

export function parseEditableNote(raw: string): EditableNoteParts {
  const split = splitRawFrontmatter(raw);
  if (!split) {
    return {
      hasFrontmatter: false,
      title: "",
      tags: [],
      status: "active",
      confidence: "",
      body: raw,
    };
  }

  let title = "";
  let status = "active";
  let confidence = "";
  const tags: string[] = [];

  for (let i = 0; i < split.fmLines.length; i++) {
    const line = split.fmLines[i];
    const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const val = m[2].trim();
    if (key === "title") {
      title = unquoteYamlScalar(val);
    } else if (key === "status") {
      status = unquoteYamlScalar(val).toLowerCase() || "active";
    } else if (key === "confidence") {
      confidence = unquoteYamlScalar(val).toLowerCase();
    } else if (key === "tags") {
      if (val.startsWith("[") && val.endsWith("]")) {
        const inner = val.slice(1, -1).trim();
        if (inner) {
          for (const part of inner.split(",")) {
            const clean = unquoteYamlScalar(part).replace(/^#/, "").trim();
            if (clean) tags.push(clean);
          }
        }
      } else if (!val) {
        // Multi-line YAML sequence (`- tag`)
        let j = i + 1;
        while (j < split.fmLines.length && /^\s+-\s+/.test(split.fmLines[j])) {
          const item = unquoteYamlScalar(split.fmLines[j].replace(/^\s+-\s+/, ""))
            .replace(/^#/, "")
            .trim();
          if (item) tags.push(item);
          j++;
        }
      }
    }
  }

  return {
    hasFrontmatter: true,
    title,
    tags,
    status,
    confidence,
    body: split.body,
  };
}

function formatYamlTagsLine(tags: string[]): string {
  const cleaned = tags
    .map((t) => t.trim().replace(/^#/, ""))
    .filter(Boolean);
  if (cleaned.length === 0) return "tags: []";
  return `tags: [${cleaned.map((t) => JSON.stringify(t)).join(", ")}]`;
}

export function applyStructuredFrontmatterEdits(
  originalRaw: string,
  patch: {
    title?: string;
    tags?: string[];
    status?: string;
    confidence?: string;
    body?: string;
  }
): string {
  const split = splitRawFrontmatter(originalRaw);
  if (!split) {
    return patch.body !== undefined ? patch.body : originalRaw;
  }

  const outLines: string[] = [];
  let wroteTitle = false;
  let wroteTags = false;
  let wroteStatus = false;
  let wroteConfidence = false;

  for (let i = 0; i < split.fmLines.length; i++) {
    const line = split.fmLines[i];
    const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) {
      outLines.push(line);
      continue;
    }
    const key = m[1];
    const val = m[2].trim();

    if (key === "title" && patch.title !== undefined) {
      outLines.push(`title: ${JSON.stringify(patch.title.trim())}`);
      wroteTitle = true;
      continue;
    }
    if (key === "tags" && patch.tags !== undefined) {
      outLines.push(formatYamlTagsLine(patch.tags));
      wroteTags = true;
      // Skip following multi-line YAML sequence items if original used block style
      if (!val) {
        while (i + 1 < split.fmLines.length && /^\s+-\s+/.test(split.fmLines[i + 1])) {
          i++;
        }
      }
      continue;
    }
    if (key === "status" && patch.status !== undefined) {
      outLines.push(`status: ${JSON.stringify(patch.status.trim() || "active")}`);
      wroteStatus = true;
      continue;
    }
    if (key === "confidence" && patch.confidence !== undefined) {
      if (patch.confidence.trim()) {
        outLines.push(`confidence: ${JSON.stringify(patch.confidence.trim())}`);
      }
      wroteConfidence = true;
      continue;
    }

    outLines.push(line);
  }

  if (patch.title !== undefined && !wroteTitle && patch.title.trim()) {
    outLines.push(`title: ${JSON.stringify(patch.title.trim())}`);
  }
  if (patch.tags !== undefined && !wroteTags) {
    outLines.push(formatYamlTagsLine(patch.tags));
  }
  if (patch.status !== undefined && !wroteStatus && patch.status.trim()) {
    outLines.push(`status: ${JSON.stringify(patch.status.trim())}`);
  }
  if (patch.confidence !== undefined && !wroteConfidence && patch.confidence.trim()) {
    outLines.push(`confidence: ${JSON.stringify(patch.confidence.trim())}`);
  }

  const nextBody = (patch.body !== undefined ? patch.body : split.body).replace(/^\n+/, "");
  return `---\n${outLines.join("\n")}\n---\n\n${nextBody}${nextBody.endsWith("\n") ? "" : "\n"}`;
}

export function appendQuickNoteMarkdown(originalRaw: string, noteText: string): string {
  const clean = noteText.trim();
  if (!clean) return originalRaw;
  const trimmedEnd = originalRaw.replace(/\s+$/, "");
  const stamp = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());
  const prefix = clean.startsWith("- ") || clean.startsWith("* ") || clean.startsWith("#") ? "" : "- ";
  const suffix = prefix === "- " ? ` *(${stamp} HKT)*` : "";
  return `${trimmedEnd}\n\n${prefix}${clean}${suffix}\n`;
}
