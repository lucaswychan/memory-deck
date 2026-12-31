import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import {
  buildNotesManifest,
  buildOAuthRedirectUrl,
  hasWriteScope,
  isFirestoreDocIdSafe,
  isQuotaExceededError,
  isValidRedirectUri,
  normalizeStringList,
  resolveClientIp,
  resolveRegisterAuthMethod,
  sanitizeSingleLine,
  sanitizeSlugWithHash,
  validateOAuthApprovePayload,
} from "./oauth-helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "public");
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1";

const firebaseConfig = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "firebase-applet-config.json"), "utf8")
);

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const MCP_INSTRUCTIONS =
  "MemoryDeck shared memory: call memorydeck_find first; memorydeck_read(section|lines) for excerpts; memorydeck_write(confidence,evidence) and memorydeck_claim to persist.";

const MCP_TOOLS = [
  {
    name: "memorydeck_find",
    description:
      "Search or inspect shared memory. mode: search(default)|list|manifest|backlinks|status.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Query or path" },
        mode: {
          type: "string",
          enum: ["search", "list", "manifest", "backlinks", "status"],
        },
        k: { type: "integer", description: "Max hits (default 5)" },
        folder: { type: "string" },
        status: { type: "string", enum: ["active", "superseded"] },
      },
    },
  },
  {
    name: "memorydeck_read",
    description:
      "Read a note by path with optional section or line range (cap 2400 chars).",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        section: { type: "string", description: "Heading substring" },
        lines: { type: "string", description: "Line range e.g. 1-45" },
        max_chars: { type: "integer" },
      },
      required: ["path"],
    },
  },
  {
    name: "memorydeck_write",
    description:
      "Create (decision|fact|lesson -> 02_memory/, source -> 06_sources/, journal) or append (mode=append, path) a note.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["decision", "fact", "lesson", "source", "journal"],
        },
        mode: { type: "string", enum: ["create", "append"] },
        path: { type: "string", description: "Target path for append" },
        slug: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        agent: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        supersedes: { type: "string" },
        confidence: { type: "string", enum: ["confirmed", "hypothesis"] },
        evidence: { type: "string" },
      },
      required: ["body"],
    },
  },
  {
    name: "memorydeck_claim",
    description:
      "Atomic task locks in 04_progress/claims/. op: list|lock|release|rm.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["list", "lock", "release", "rm"] },
        id: { type: "string" },
        agent: { type: "string" },
        branch: { type: "string" },
        note: { type: "string" },
      },
      required: ["op"],
    },
  },
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const VALID_KINDS = new Set(["decision", "fact", "lesson", "source", "journal"]);
const VALID_CONFIDENCE = new Set(["confirmed", "hypothesis", "unspecified"]);
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_TOKENS_PER_USER = 25;

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value) {
  return crypto
    .createHash("sha256")
    .update(value)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function randomHex(bytes = 24) {
  return crypto.randomBytes(bytes).toString("hex");
}

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function clampString(val, maxLen, fallback = "") {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim().slice(0, maxLen);
  return trimmed || fallback;
}

function sanitizeSlug(raw, fallback = "note") {
  return sanitizeSlugWithHash(raw, fallback);
}

function sanitizeTaskId(raw) {
  return String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function sanitizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const t = item.trim().slice(0, 64);
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
      if (out.length >= 20) break;
    }
  }
  return out;
}

function isValidHostAuthority(host) {
  return (
    typeof host === "string" &&
    host.length > 0 &&
    host.length <= 255 &&
    /^[a-zA-Z0-9.:[\]-]+$/.test(host)
  );
}

function getRequestOrigin(req) {
  if (process.env.PUBLIC_ORIGIN) {
    try {
      const parsed = new URL(process.env.PUBLIC_ORIGIN);
      return { origin: parsed.origin, host: parsed.host };
    } catch {
      // fall through to Host header
    }
  }
  // Prefer Host header set by Cloud Run / reverse proxy rather than untrusted client X-Forwarded-Host
  const rawHost = String(req.headers.host || `localhost:${PORT}`)
    .split(",")[0]
    .trim();
  const host = isValidHostAuthority(rawHost) ? rawHost : `localhost:${PORT}`;
  const fwdProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  const proto =
    fwdProto === "https" || (!isLocal && process.env.K_SERVICE) ? "https" : "http";
  return { origin: `${proto}://${host}`, host };
}

function getClientIp(req) {
  return resolveClientIp(req, Boolean(process.env.K_SERVICE));
}

const rateBuckets = new Map();
function checkRateLimit(bucketKey, maxHits, windowMs) {
  const now = Date.now();
  if (rateBuckets.size > 4096) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const cur = rateBuckets.get(bucketKey);
  if (!cur || cur.resetAt <= now) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (cur.count >= maxHits) return false;
  cur.count += 1;
  return true;
}

const HUB_CSP =
  "default-src 'self'; script-src 'self' https://apis.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com; frame-src https://*.firebaseapp.com https://accounts.google.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function securityHeaders(extra = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "Content-Security-Policy": HUB_CSP,
    ...extra,
  };
}

function isSameOriginBrowserRequest(req, expectedOrigin) {
  const sfs = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (sfs === "cross-site") return false;
  const reqOrigin = String(req.headers.origin || "").trim();
  if (reqOrigin && reqOrigin !== expectedOrigin) return false;
  return true;
}

function sendSameOriginJson(req, res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(
    statusCode,
    securityHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      ...extraHeaders,
    })
  );
  res.end(req.method === "HEAD" ? undefined : body);
}

function corsHeaders(req, extra = {}) {
  const origin = req.headers.origin;
  const base = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id",
    "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
    ...extra,
  };
  if (origin) {
    base["Access-Control-Allow-Origin"] = origin;
    base["Vary"] = "Origin";
  } else {
    base["Access-Control-Allow-Origin"] = "*";
  }
  return securityHeaders(base);
}

function sendJson(req, res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(
    statusCode,
    corsHeaders(req, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      ...extraHeaders,
    })
  );
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendEmpty(req, res, statusCode, extraHeaders = {}) {
  res.writeHead(statusCode, corsHeaders(req, { "Cache-Control": "no-store", ...extraHeaders }));
  res.end();
}

async function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function extractBearerToken(req) {
  const header = String(req.headers.authorization || "").trim();
  if (!header.toLowerCase().startsWith("bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}

async function verifyFirebaseUser(req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(token, true);
    return {
      uid: decoded.uid,
      email: decoded.email || "",
      emailVerified: Boolean(decoded.email_verified),
      name: decoded.name || "",
    };
  } catch {
    return null;
  }
}

const TOKEN_CACHE_TTL_MS = 60 * 1000;
const LAST_USED_WRITE_COOLDOWN_MS = 15 * 60 * 1000;
const NOTES_CACHE_TTL_MS = 5 * 60 * 1000;
const tokenAuthCache = new Map();
const lastUsedWriteTracker = new Map();
const ownerNotesCache = new Map();

function invalidateTokenCache(tokenHashes) {
  for (const h of tokenHashes) {
    tokenAuthCache.delete(h);
    lastUsedWriteTracker.delete(h);
  }
}

function invalidateOwnerNotesCache(uid) {
  if (uid) ownerNotesCache.delete(uid);
}

async function authenticateMcpCaller(req) {
  const token = extractBearerToken(req);
  if (!token) return null;

  if (token.startsWith("mdk_") || token.startsWith("mdo_")) {
    const tokenHash = sha256Hex(token);
    const nowMs = Date.now();
    const cached = tokenAuthCache.get(tokenHash);
    if (cached && cached.expiresMs > nowMs && nowMs - cached.cachedAtMs < TOKEN_CACHE_TTL_MS) {
      return cached.caller;
    }

    const snap = await db.collection("mcp_tokens").doc(tokenHash).get();
    if (!snap.exists) return null;
    const data = snap.data();
    if (!data || data.revoked) return null;
    if (data.tokenKind !== "pat" && data.tokenKind !== "access") return null;
    const expiresMs = data.expiresAt?.toMillis?.() ?? 0;
    if (expiresMs <= nowMs) return null;

    const caller = {
      uid: data.ownerId,
      authMethod: data.tokenKind,
      clientName: data.name || "MCP Client",
      scope: String(data.scope || "mcp memory:read memory:write"),
    };
    if (tokenAuthCache.size >= 256) {
      const oldestKey = tokenAuthCache.keys().next().value;
      if (oldestKey) tokenAuthCache.delete(oldestKey);
    }
    tokenAuthCache.set(tokenHash, { caller, expiresMs, cachedAtMs: nowMs });

    // Debounce lastUsedAt writes (at most once per 15 min per token) to preserve Firestore quota
    const lastWrote = lastUsedWriteTracker.get(tokenHash) || 0;
    if (nowMs - lastWrote >= LAST_USED_WRITE_COOLDOWN_MS) {
      if (lastUsedWriteTracker.size >= 512) lastUsedWriteTracker.clear();
      lastUsedWriteTracker.set(tokenHash, nowMs);
      snap.ref.update({ lastUsedAt: Timestamp.now() }).catch(() => {});
    }
    return caller;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token, true);
    return {
      uid: decoded.uid,
      authMethod: "firebase_id_token",
      clientName: decoded.email || "Firebase User",
      scope: "mcp memory:read memory:write",
    };
  } catch {
    return null;
  }
}

function noteDocId(uid, relPath) {
  return `${uid}__${sha256Hex(relPath).slice(0, 24)}`;
}

function claimDocId(uid, taskId) {
  return `${uid}__${sha256Hex(taskId).slice(0, 24)}`;
}

function computeRelPath(kind, slug, agent) {
  const cleanSlug = sanitizeSlug(slug, "note");
  const cleanAgent = sanitizeSlug(agent || "agent", "agent").slice(0, 40);
  if (kind === "decision") return { folder: "02_memory", relPath: `02_memory/decisions/${cleanSlug}.md` };
  if (kind === "fact") return { folder: "02_memory", relPath: `02_memory/facts/${cleanSlug}.md` };
  if (kind === "lesson") return { folder: "02_memory", relPath: `02_memory/lessons/${cleanSlug}.md` };
  if (kind === "source") return { folder: "06_sources", relPath: `06_sources/${cleanSlug}.md` };
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "_");
  return {
    folder: "05_journals",
    relPath: `05_journals/cloud/${cleanAgent}/${dateStr}_${cleanSlug}.md`,
  };
}

function extractWikilinks(text) {
  const links = [];
  const regex = /\[\[([^\]|#]+)(?:[#|][^\]]+)?\]\]/g;
  let m;
  while ((m = regex.exec(String(text || ""))) !== null) {
    const target = m[1].trim();
    if (target) links.push(target);
  }
  return links;
}

function normalizePathKey(p) {
  return String(p || "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/\.md$/i, "")
    .toLowerCase();
}

function tokenizeQuery(q) {
  return String(q || "")
    .toLowerCase()
    .split(/[^a-z0-9_/-]+/)
    .filter((t) => t.length >= 2);
}

function buildSnippet(body, terms) {
  const flat = String(body || "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const lower = flat.toLowerCase();
  let bestIdx = -1;
  for (const t of terms) {
    const idx = lower.indexOf(t);
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
    }
  }
  if (bestIdx === -1) return flat.slice(0, 125);
  const start = Math.max(0, bestIdx - 28);
  const slice = flat.slice(start, start + 125).trim();
  return start > 0 ? `…${slice}` : slice;
}

function searchNotes(notes, rawQuery, limit, folderFilter, statusFilter) {
  const filtered = notes.filter((n) => {
    if (folderFilter && !n.relPath.startsWith(folderFilter)) return false;
    if (statusFilter && n.status !== statusFilter) return false;
    return true;
  });

  const terms = tokenizeQuery(rawQuery);
  if (terms.length === 0) {
    return filtered
      .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))
      .slice(0, limit)
      .map((n) => ({ note: n, score: 1, matchedAll: true, snippet: buildSnippet(n.body, []) }));
  }

  const scored = [];
  for (const n of filtered) {
    const titleL = n.title.toLowerCase();
    const tagsL = (n.tags || []).join(" ").toLowerCase();
    const pathL = n.relPath.toLowerCase();
    const bodyL = n.body.toLowerCase();

    let score = 0;
    let matchedCount = 0;
    for (const term of terms) {
      let termHits = 0;
      if (titleL.includes(term)) termHits += 5;
      if (tagsL.includes(term)) termHits += 3;
      if (pathL.includes(term)) termHits += 2;
      if (bodyL.includes(term)) {
        const occurrences = Math.min(5, bodyL.split(term).length - 1);
        termHits += occurrences;
      }
      if (termHits > 0) {
        matchedCount += 1;
        score += termHits;
      }
    }
    if (score > 0) {
      const matchedAll = matchedCount === terms.length;
      if (matchedAll) score += 10;
      if (n.status === "active") score += 0.5;
      scored.push({
        note: n,
        score,
        matchedAll,
        snippet: buildSnippet(n.body, terms),
      });
    }
  }

  const andHits = scored.filter((s) => s.matchedAll);
  const pool = andHits.length > 0 ? andHits : scored;
  pool.sort(
    (a, b) =>
      b.score - a.score || (b.note.updatedAtMs || 0) - (a.note.updatedAtMs || 0)
  );
  return pool.slice(0, limit);
}

function renderNoteMarkdown(n) {
  const lines = [
    "---",
    `title: ${JSON.stringify(sanitizeSingleLine(n.title, 200, "note"))}`,
    `kind: ${JSON.stringify(sanitizeSingleLine(n.kind, 20, "fact"))}`,
    `status: ${JSON.stringify(sanitizeSingleLine(n.status, 20, "active"))}`,
    `confidence: ${JSON.stringify(sanitizeSingleLine(n.confidence, 20, "unspecified"))}`,
    `agent: ${JSON.stringify(sanitizeSingleLine(n.agent, 80, "agent"))}`,
  ];
  if (n.tags && n.tags.length > 0) {
    lines.push(`tags: [${n.tags.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (n.evidence) lines.push(`evidence: ${JSON.stringify(n.evidence)}`);
  if (n.supersedes) lines.push(`supersedes: ${JSON.stringify(n.supersedes)}`);
  if (n.supersededBy) lines.push(`superseded_by: ${JSON.stringify(n.supersededBy)}`);
  lines.push("---", "", `# ${n.title}`, "", n.body || "");
  return lines.join("\n");
}

function extractSection(markdown, sectionSubstr) {
  const target = sectionSubstr.trim().toLowerCase();
  const lines = markdown.split("\n");
  let startIdx = -1;
  let headingLevel = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (m && m[2].toLowerCase().includes(target)) {
      startIdx = i;
      headingLevel = m[1].length;
      break;
    }
  }
  if (startIdx === -1) return null;

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s+/.exec(lines[i]);
    if (m && m[1].length <= headingLevel) {
      endIdx = i;
      break;
    }
  }
  return lines.slice(startIdx, endIdx).join("\n");
}

function extractLineRange(text, rangeSpec) {
  const m = /^(\d+)\s*-\s*(\d+)$/.exec(String(rangeSpec || "").trim());
  if (!m) return text;
  const start = Math.max(1, Number(m[1]));
  const end = Math.max(start, Number(m[2]));
  const lines = text.split("\n");
  return lines.slice(start - 1, end).join("\n");
}

function mapNoteDoc(doc, uid) {
  const d = doc.data();
  return {
    id: doc.id,
    ownerId: d.ownerId || uid,
    relPath: d.relPath || "",
    folder: d.folder || "02_memory",
    kind: d.kind || "fact",
    slug: d.slug || "",
    title: d.title || "",
    body: d.body || "",
    tags: Array.isArray(d.tags) ? d.tags : [],
    status: d.status || "active",
    confidence: d.confidence || "unspecified",
    evidence: d.evidence || "",
    agent: d.agent || "agent",
    supersededBy: d.supersededBy || "",
    supersedes: d.supersedes || "",
    updatedAtMs: d.updatedAt?.toMillis?.() ?? 0,
  };
}

async function listOwnerNotes(uid) {
  const nowMs = Date.now();
  const cached = ownerNotesCache.get(uid);
  if (cached && nowMs - cached.fetchedAtMs < NOTES_CACHE_TTL_MS) {
    return cached.notes;
  }
  const snap = await db.collection("notes").where("ownerId", "==", uid).get();
  const notes = snap.docs.map((doc) => mapNoteDoc(doc, uid));
  if (ownerNotesCache.size >= 64) {
    const oldestKey = ownerNotesCache.keys().next().value;
    if (oldestKey) ownerNotesCache.delete(oldestKey);
  }
  ownerNotesCache.set(uid, { notes, fetchedAtMs: nowMs });
  return notes;
}

async function getOwnerNoteByPath(uid, rawPath) {
  const cached = ownerNotesCache.get(uid);
  if (cached && Date.now() - cached.fetchedAtMs < NOTES_CACHE_TTL_MS) {
    return findMatchingNote(cached.notes, rawPath);
  }
  // Fast O(1) direct Firestore document read when caller passes a canonical relPath
  const cleanRel = String(rawPath || "").trim().replace(/^\/+/, "");
  if (cleanRel.endsWith(".md") && cleanRel.includes("/")) {
    const directSnap = await db.collection("notes").doc(noteDocId(uid, cleanRel)).get();
    if (directSnap.exists && directSnap.data()?.ownerId === uid) {
      return mapNoteDoc(directSnap, uid);
    }
  }
  const notes = await listOwnerNotes(uid);
  return findMatchingNote(notes, rawPath);
}

function findMatchingNote(notes, rawPath) {
  const targetNorm = normalizePathKey(rawPath);
  if (!targetNorm) return null;
  return (
    notes.find((n) => normalizePathKey(n.relPath) === targetNorm) ||
    notes.find((n) => normalizePathKey(n.slug) === targetNorm) ||
    notes.find((n) => normalizePathKey(n.relPath).endsWith(`/${targetNorm}`)) ||
    null
  );
}

async function handleMcpToolCall(caller, name, args = {}) {
  const uid = caller.uid;
  const canWrite = hasWriteScope(caller.scope);
  if (name === "memorydeck_find") {
    const mode = typeof args.mode === "string" ? args.mode : "search";
    const notes = await listOwnerNotes(uid);

    if (mode === "manifest") {
      const folderF = typeof args.folder === "string" ? args.folder.trim() : "";
      const statusF = typeof args.status === "string" ? args.status.trim() : "";
      const filtered = notes
        .filter((n) => (!folderF || n.relPath.startsWith(folderF)))
        .filter((n) => (!statusF || n.status === statusF))
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.relPath.localeCompare(b.relPath));
      return JSON.stringify(buildNotesManifest(filtered));
    }

    if (mode === "list") {
      const folderF = typeof args.folder === "string" ? args.folder.trim() : "";
      const statusF = typeof args.status === "string" ? args.status.trim() : "";
      const filtered = notes
        .filter((n) => (!folderF || n.relPath.startsWith(folderF)))
        .filter((n) => (!statusF || n.status === statusF))
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.relPath.localeCompare(b.relPath));

      if (filtered.length === 0) return "0 notes";
      return filtered
        .map((n) => {
          const sup = n.supersededBy ? ` -> ${n.supersededBy}` : "";
          const conf =
            n.confidence === "confirmed" ? "|✓" : n.confidence === "hypothesis" ? "|?" : "";
          return `${n.relPath} [${n.kind}|${n.status}${conf}] ${n.title}${sup}`;
        })
        .join("\n");
    }

    if (mode === "backlinks") {
      const rawTarget = String(args.q || args.rel_path || "").trim();
      const targetNote = findMatchingNote(notes, rawTarget);
      const targetPath = targetNote ? targetNote.relPath : rawTarget;
      const targetKeys = new Set([
        normalizePathKey(targetPath),
        ...(targetNote ? [normalizePathKey(targetNote.slug)] : []),
      ]);

      const incoming = [];
      for (const n of notes) {
        if (n.relPath === targetPath) continue;
        const links = extractWikilinks(n.body);
        if (links.some((l) => targetKeys.has(normalizePathKey(l)))) {
          incoming.push(n.relPath);
        }
      }
      const outgoing = targetNote ? extractWikilinks(targetNote.body) : [];
      const lines = [`path: ${targetPath}`];
      if (incoming.length > 0) lines.push(`in: ${incoming.join(", ")}`);
      if (outgoing.length > 0) lines.push(`out: ${outgoing.join(", ")}`);
      if (targetNote?.supersededBy) lines.push(`superseded_by: ${targetNote.supersededBy}`);
      if (targetNote?.supersedes) lines.push(`supersedes: ${targetNote.supersedes}`);
      return lines.join("\n");
    }

    if (mode === "status") {
      const claimsSnap = await db.collection("claims").where("ownerId", "==", uid).get();
      const activeClaims = claimsSnap.docs.filter((d) => d.data().status === "in_progress").length;
      const keySet = new Set();
      for (const n of notes) {
        keySet.add(normalizePathKey(n.relPath));
        keySet.add(normalizePathKey(n.slug));
      }
      let brokenLinks = 0;
      const linkedTargets = new Set();
      for (const n of notes) {
        for (const link of extractWikilinks(n.body)) {
          const norm = normalizePathKey(link);
          if (!keySet.has(norm)) brokenLinks += 1;
          else linkedTargets.add(norm);
        }
      }
      const orphans = notes.filter(
        (n) =>
          !linkedTargets.has(normalizePathKey(n.relPath)) &&
          !linkedTargets.has(normalizePathKey(n.slug)) &&
          extractWikilinks(n.body).length === 0
      ).length;
      const sources = notes.filter((n) => n.folder === "06_sources").length;
      return `notes:${notes.length} sources:${sources} active_claims:${activeClaims} broken:${brokenLinks} orphans:${orphans} mode:cloud-keyword`;
    }

    const q = String(args.q || args.query || "").trim();
    const k = Math.min(25, Math.max(1, Number(args.k ?? args.limit ?? 5) || 5));
    const folder = typeof args.folder === "string" ? args.folder.trim() : "";
    const status = typeof args.status === "string" ? args.status.trim() : "";
    const hits = searchNotes(notes, q, k, folder, status);

    if (hits.length === 0) return "search | 0 hits";
    const lines = [`search | ${hits.length} hits`];
    hits.forEach((h, i) => {
      const conf =
        h.note.confidence === "confirmed"
          ? "|✓"
          : h.note.confidence === "hypothesis"
          ? "|?"
          : "";
      lines.push(
        `${i + 1}. ${h.note.relPath} [k${conf}] ${h.note.title} — ${h.snippet}`
      );
    });
    return lines.join("\n");
  }

  if (name === "memorydeck_read") {
    const rawPath = String(args.path || args.rel_path || "").trim();
    if (!rawPath) throw new Error("Missing required parameter: path");
    const note = await getOwnerNoteByPath(uid, rawPath);
    if (!note) throw new Error(`Note not found: ${rawPath}`);

    let content = renderNoteMarkdown(note);
    if (typeof args.section === "string" && args.section.trim()) {
      const sec = extractSection(content, args.section);
      if (!sec) throw new Error(`Section '${args.section}' not found in ${note.relPath}`);
      content = sec;
    }
    if (typeof args.lines === "string" && args.lines.trim()) {
      content = extractLineRange(content, args.lines);
    }
    const maxChars = Math.min(12000, Math.max(200, Number(args.max_chars) || 2400));
    if (content.length > maxChars) {
      content = `${content.slice(0, maxChars)}\n... [truncated at ${maxChars} chars]`;
    }
    return content;
  }

  if (name === "memorydeck_write") {
    if (!canWrite) {
      throw new Error("Insufficient scope: memory:write or mcp scope required");
    }
    const writeMode = typeof args.mode === "string" ? args.mode : "create";
    const body = clampString(args.body ?? args.content ?? "", 50000);
    if (!body) throw new Error("Missing required parameter: body");

    const now = Timestamp.now();
    const confidenceRaw = clampString(args.confidence, 20, "unspecified");
    const confidence = VALID_CONFIDENCE.has(confidenceRaw) ? confidenceRaw : "unspecified";
    const evidence = sanitizeSingleLine(args.evidence, 2000, "");

    if (writeMode === "append") {
      const targetPath = String(args.path || args.rel_path || "").trim();
      if (!targetPath) throw new Error("Missing required parameter: path for append");
      const notes = await listOwnerNotes(uid);
      const existing = findMatchingNote(notes, targetPath);
      if (!existing) throw new Error(`Target note not found: ${targetPath}`);

      const nextBody = `${existing.body}\n\n${body}`.slice(0, 50000);
      const patch = { body: nextBody, updatedAt: now };
      if (args.confidence && VALID_CONFIDENCE.has(args.confidence)) {
        patch.confidence = args.confidence;
      }
      if (typeof args.evidence === "string" && args.evidence.trim()) {
        patch.evidence = evidence;
      }
      await db.collection("notes").doc(existing.id).update(patch);
      invalidateOwnerNotesCache(uid);
      return `ok appended ${existing.relPath}`;
    }

    const rawKind = clampString(args.kind ?? args.type, 20, "fact");
    const kind = VALID_KINDS.has(rawKind) ? rawKind : "fact";
    const slug = sanitizeSlug(args.slug ?? args.topic ?? args.title ?? "note", "note");
    const title = sanitizeSingleLine(args.title, 200) || slug;
    const agent = sanitizeSingleLine(args.agent ?? args.agent_id, 80, "agent");
    const tags = sanitizeTags(args.tags);
    const supersedesRaw = sanitizeSingleLine(args.supersedes, 260, "");

    const { folder, relPath } = computeRelPath(kind, slug, agent);
    const docId = noteDocId(uid, relPath);
    const docRef = db.collection("notes").doc(docId);

    let supersededRelPath = "";
    if (supersedesRaw) {
      const notes = await listOwnerNotes(uid);
      const oldNote = findMatchingNote(notes, supersedesRaw);
      if (oldNote && oldNote.id !== docId) {
        supersededRelPath = oldNote.relPath;
        await db.collection("notes").doc(oldNote.id).update({
          status: "superseded",
          supersededBy: relPath,
          updatedAt: now,
        });
      }
    }

    const prevSnap = await docRef.get();
    const createdAt = prevSnap.exists ? prevSnap.data().createdAt || now : now;
    await docRef.set({
      ownerId: uid,
      relPath,
      folder,
      kind,
      slug,
      title,
      body,
      tags,
      status: "active",
      confidence,
      evidence,
      agent,
      supersededBy: "",
      supersedes: supersededRelPath || supersedesRaw,
      createdAt,
      updatedAt: now,
    });
    invalidateOwnerNotesCache(uid);

    return supersededRelPath
      ? `ok ${relPath} (superseded ${supersededRelPath})`
      : `ok ${relPath}`;
  }

  if (name === "memorydeck_claim") {
    const op = clampString(args.op, 20, "list");
    const taskId = sanitizeTaskId(args.id ?? args.task_id ?? "");

    if (op !== "list" && !canWrite) {
      throw new Error("Insufficient scope: memory:write or mcp scope required");
    }

    if (op === "list") {
      const snap = await db.collection("claims").where("ownerId", "==", uid).get();
      if (snap.empty) return "0 claims";
      return snap.docs
        .map((d) => {
          const c = d.data();
          return `${c.taskId} [${c.status}] ${c.claimedByAgent}@${c.claimedOnMachine} ${c.branch}`;
        })
        .sort()
        .join("\n");
    }

    if (!taskId) throw new Error(`Missing required parameter: id for op=${op}`);
    const ref = db.collection("claims").doc(claimDocId(uid, taskId));
    const now = Timestamp.now();

    if (op === "lock") {
      const agent = clampString(args.agent ?? args.agent_id, 80, "agent");
      const branch = clampString(args.branch, 120, "main");
      const note = clampString(args.note ?? args.notes, 1000, "");

      const outcome = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) {
          const cur = snap.data();
          if (cur.status === "in_progress") {
            return {
              conflict: `locked by ${cur.claimedByAgent}@${cur.claimedOnMachine}`,
            };
          }
          tx.update(ref, {
            status: "in_progress",
            claimedByAgent: agent,
            claimedOnMachine: "cloud-mcp",
            branch,
            note,
            updatedAt: now,
          });
          return { ok: `locked 04_progress/claims/${taskId}.md` };
        }
        tx.set(ref, {
          ownerId: uid,
          taskId,
          status: "in_progress",
          claimedByAgent: agent,
          claimedOnMachine: "cloud-mcp",
          branch,
          note,
          createdAt: now,
          updatedAt: now,
        });
        return { ok: `locked 04_progress/claims/${taskId}.md` };
      });

      if (outcome.conflict) throw new Error(outcome.conflict);
      return outcome.ok;
    }

    if (op === "release") {
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== uid) {
        throw new Error(`Claim not found: ${taskId}`);
      }
      await ref.update({ status: "released", updatedAt: now });
      return `released ${taskId}`;
    }

    if (op === "rm") {
      const snap = await ref.get();
      if (!snap.exists || snap.data().ownerId !== uid) {
        throw new Error(`Claim not found: ${taskId}`);
      }
      await ref.delete();
      return `removed ${taskId}`;
    }

    throw new Error(`Unknown claim op '${op}'`);
  }

  throw new Error(`Unknown tool '${name}'`);
}

async function handleJsonRpcItem(caller, item) {
  if (!item || typeof item !== "object") {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }
  const hasId = Object.prototype.hasOwnProperty.call(item, "id");
  const id = item.id ?? null;
  const method = typeof item.method === "string" ? item.method : "";

  if (!hasId || method.startsWith("notifications/")) {
    return null;
  }

  if (method === "initialize") {
    const reqVer = item.params?.protocolVersion;
    const negotiated =
      reqVer === "2025-06-18" || reqVer === "2025-03-26" || reqVer === "2024-11-05"
        ? reqVer
        : "2025-03-26";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: negotiated,
        capabilities: { tools: {} },
        serverInfo: { name: "memorydeck-cloud-mcp", version: "1.0.0" },
        instructions: MCP_INSTRUCTIONS,
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }

  if (method === "tools/call") {
    const toolName = item.params?.name || "";
    const toolArgs = item.params?.arguments || {};
    try {
      const text = await handleMcpToolCall(caller, toolName, toolArgs);
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text }] },
      };
    } catch (err) {
      const msg = isQuotaExceededError(err)
        ? "Cloud MCP daily free-tier Firestore quota reached. Resets at midnight Pacific (16:00 HKT)."
        : err instanceof Error
        ? err.message
        : String(err);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: msg }],
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

async function getRegisteredOAuthClient(clientId) {
  if (!isFirestoreDocIdSafe(clientId)) return null;
  const snap = await db.collection("mcp_oauth_clients").doc(clientId).get();
  return snap.exists ? snap.data() : null;
}

async function handleOAuthRegister(req, res) {
  if (!checkRateLimit(`dcr:${getClientIp(req)}`, 10, 10 * 60 * 1000)) {
    return sendJson(req, res, 429, { error: "too_many_requests" });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 64 * 1024));
  } catch {
    return sendJson(req, res, 400, { error: "invalid_client_metadata" });
  }

  const clientName = sanitizeSingleLine(body.client_name, 120, "MCP Client");
  const rawUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  const redirectUris = rawUris
    .filter((u) => typeof u === "string" && u.length <= 4096 && isValidRedirectUri(u))
    .slice(0, 10);

  if (redirectUris.length === 0) {
    return sendJson(req, res, 400, {
      error: "invalid_redirect_uri",
      error_description: "At least one valid https:// or http://localhost redirect_uri is required.",
    });
  }

  const authMethod = resolveRegisterAuthMethod(body.token_endpoint_auth_method);
  const grantTypes = normalizeStringList(body.grant_types, [
    "authorization_code",
    "refresh_token",
  ]);
  const responseTypes = normalizeStringList(body.response_types, ["code"]);
  const scope = sanitizeSingleLine(body.scope, 1024, "");

  const clientId = `md_cli_${randomHex(12)}`;
  const clientSecret = authMethod === "none" ? "" : `md_sec_${randomHex(24)}`;
  const now = Timestamp.now();

  await db.collection("mcp_oauth_clients").doc(clientId).set({
    clientId,
    clientSecretHash: clientSecret ? sha256Hex(clientSecret) : "",
    clientName,
    redirectUris,
    tokenEndpointAuthMethod: authMethod,
    createdAt: now,
    expiresAt: Timestamp.fromMillis(Date.now() + 180 * 24 * 60 * 60 * 1000),
  });

  const resp = {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: authMethod,
  };
  if (scope) {
    resp.scope = scope;
  }
  if (clientSecret) {
    resp.client_secret = clientSecret;
    resp.client_secret_expires_at = 0;
  }
  return sendJson(req, res, 201, resp);
}

async function handleOAuthApprove(req, res, origin) {
  if (!isSameOriginBrowserRequest(req, origin)) {
    return sendSameOriginJson(req, res, 403, { error: "Cross-origin approval rejected." });
  }
  const user = await verifyFirebaseUser(req);
  if (!user) {
    return sendSameOriginJson(req, res, 401, { error: "Sign in with Google required to approve access." });
  }

  let body;
  try {
    body = JSON.parse(await readBody(req, 64 * 1024));
  } catch {
    return sendSameOriginJson(req, res, 400, { error: "Invalid JSON payload." });
  }

  const validated = validateOAuthApprovePayload(body);
  if (validated.error) {
    return sendSameOriginJson(req, res, 400, { error: validated.error });
  }
  const {
    clientId,
    redirectUri,
    state,
    codeChallenge,
    codeChallengeMethod,
    scope,
  } = validated.value;

  const client = await getRegisteredOAuthClient(clientId);
  if (!client) {
    return sendSameOriginJson(req, res, 400, { error: "Unknown OAuth client_id." });
  }
  if (!Array.isArray(client.redirectUris) || !client.redirectUris.includes(redirectUri)) {
    return sendSameOriginJson(req, res, 400, { error: "redirect_uri does not match registered client." });
  }
  if (!codeChallenge) {
    return sendSameOriginJson(req, res, 400, { error: "PKCE code_challenge (S256) is required." });
  }

  const rawCode = `md_code_${randomHex(24)}`;
  const codeHash = sha256Hex(rawCode);
  const now = Timestamp.now();
  const expiresAt = Timestamp.fromMillis(Date.now() + 5 * 60 * 1000);

  await db.collection("mcp_oauth_codes").doc(codeHash).set({
    ownerId: user.uid,
    clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    scope,
    used: false,
    createdAt: now,
    expiresAt,
  });

  const redirectTo = buildOAuthRedirectUrl(redirectUri, rawCode, state);
  return sendSameOriginJson(req, res, 200, { redirectTo });
}

function parseTokenRequestParams(rawBody, contentType) {
  if (String(contentType || "").includes("application/json")) {
    try {
      return JSON.parse(rawBody);
    } catch {
      return {};
    }
  }
  const params = new URLSearchParams(rawBody);
  const out = {};
  for (const [k, v] of params.entries()) out[k] = v;
  return out;
}

function extractBasicAuth(req) {
  const auth = String(req.headers.authorization || "");
  if (!auth.toLowerCase().startsWith("basic ")) return null;
  try {
    const decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    if (idx === -1) return null;
    return {
      clientId: decodeURIComponent(decoded.slice(0, idx)),
      clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

async function handleOAuthToken(req, res) {
  if (!checkRateLimit(`token:${getClientIp(req)}`, 30, 10 * 60 * 1000)) {
    return sendJson(req, res, 429, { error: "too_many_requests" });
  }
  let rawBody;
  try {
    rawBody = await readBody(req, 64 * 1024);
  } catch {
    return sendJson(req, res, 400, { error: "invalid_request" });
  }

  const params = parseTokenRequestParams(rawBody, req.headers["content-type"]);
  const basic = extractBasicAuth(req);
  const grantType = String(params.grant_type || "");
  const clientId = String(params.client_id || basic?.clientId || "").trim();
  const clientSecret = String(params.client_secret || basic?.clientSecret || "").trim();

  if (grantType === "authorization_code") {
    const code = String(params.code || "").trim();
    const redirectUri = String(params.redirect_uri || "").trim();
    const codeVerifier = String(params.code_verifier || "").trim();
    if (!code || !redirectUri) {
      return sendJson(req, res, 400, { error: "invalid_request" });
    }

    const codeRef = db.collection("mcp_oauth_codes").doc(sha256Hex(code));
    const codeData = await db.runTransaction(async (tx) => {
      const snap = await tx.get(codeRef);
      if (!snap.exists) return null;
      const d = snap.data();
      if (d.used || (d.expiresAt?.toMillis?.() ?? 0) <= Date.now()) return null;
      tx.update(codeRef, { used: true });
      return d;
    });

    if (!codeData) {
      return sendJson(req, res, 400, { error: "invalid_grant" });
    }
    if (clientId && codeData.clientId !== clientId) {
      return sendJson(req, res, 400, { error: "invalid_grant" });
    }
    if (codeData.redirectUri !== redirectUri) {
      return sendJson(req, res, 400, { error: "invalid_grant" });
    }

    const clientInfo = await getRegisteredOAuthClient(codeData.clientId);
    if (clientInfo?.clientSecretHash && clientInfo?.tokenEndpointAuthMethod !== "none") {
      if (
        clientId !== codeData.clientId ||
        !clientSecret ||
        !safeTimingEqual(sha256Hex(clientSecret), clientInfo.clientSecretHash)
      ) {
        return sendJson(req, res, 401, { error: "invalid_client" });
      }
    }

    if (!codeData.codeChallenge || !codeVerifier || codeVerifier.length < 43 || codeVerifier.length > 128) {
      return sendJson(req, res, 400, { error: "invalid_grant" });
    }
    const expectedChallenge = sha256Base64Url(codeVerifier);
    if (!safeTimingEqual(expectedChallenge, codeData.codeChallenge)) {
      return sendJson(req, res, 400, { error: "invalid_grant" });
    }

    const now = Timestamp.now();
    const grantId = randomHex(12);
    const accessToken = `mdo_${randomHex(24)}`;
    const refreshToken = `mdr_${randomHex(24)}`;
    const accessTtlSec = 30 * 24 * 60 * 60;
    const refreshTtlSec = 90 * 24 * 60 * 60;
    const label = sanitizeSingleLine(clientInfo?.clientName || codeData.clientId, 100, "OAuth MCP Client");

    await Promise.all([
      db.collection("mcp_tokens").doc(sha256Hex(accessToken)).set({
        ownerId: codeData.ownerId,
        grantId,
        name: label,
        prefix: `${accessToken.slice(0, 12)}...`,
        scope: codeData.scope,
        clientId: codeData.clientId,
        tokenKind: "access",
        revoked: false,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: Timestamp.fromMillis(Date.now() + accessTtlSec * 1000),
      }),
      db.collection("mcp_tokens").doc(sha256Hex(refreshToken)).set({
        ownerId: codeData.ownerId,
        grantId,
        name: `${label} (Refresh)`,
        prefix: `${refreshToken.slice(0, 12)}...`,
        scope: codeData.scope,
        clientId: codeData.clientId,
        tokenKind: "refresh",
        revoked: false,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: Timestamp.fromMillis(Date.now() + refreshTtlSec * 1000),
      }),
    ]);

    return sendJson(req, res, 200, {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: accessTtlSec,
      refresh_token: refreshToken,
      scope: codeData.scope,
    });
  }

  if (grantType === "refresh_token") {
    const refreshToken = String(params.refresh_token || "").trim();
    if (!refreshToken.startsWith("mdr_")) {
      return sendJson(req, res, 400, { error: "invalid_grant" });
    }
    const oldRefreshRef = db.collection("mcp_tokens").doc(sha256Hex(refreshToken));
    const snap = await oldRefreshRef.get();
    if (!snap.exists) return sendJson(req, res, 400, { error: "invalid_grant" });
    const d = snap.data();
    if (
      d.revoked ||
      d.tokenKind !== "refresh" ||
      (d.expiresAt?.toMillis?.() ?? 0) <= Date.now() ||
      (clientId && d.clientId !== clientId)
    ) {
      return sendJson(req, res, 400, { error: "invalid_grant" });
    }

    // Verify confidential client secret on refresh_token grant too (H1)
    const clientInfo = await getRegisteredOAuthClient(d.clientId);
    if (clientInfo?.clientSecretHash && clientInfo?.tokenEndpointAuthMethod !== "none") {
      if (
        clientId !== d.clientId ||
        !clientSecret ||
        !safeTimingEqual(sha256Hex(clientSecret), clientInfo.clientSecretHash)
      ) {
        return sendJson(req, res, 401, { error: "invalid_client" });
      }
    }

    const now = Timestamp.now();
    const grantId = d.grantId || randomHex(12);
    const accessToken = `mdo_${randomHex(24)}`;
    const nextRefreshToken = `mdr_${randomHex(24)}`;
    const accessTtlSec = 30 * 24 * 60 * 60;
    const refreshTtlSec = 90 * 24 * 60 * 60;
    const label = sanitizeSingleLine(d.name.replace(/\s*\(Refresh\)$/, ""), 100, "OAuth MCP Client");

    await Promise.all([
      oldRefreshRef.delete(),
      db.collection("mcp_tokens").doc(sha256Hex(accessToken)).set({
        ownerId: d.ownerId,
        grantId,
        name: label,
        prefix: `${accessToken.slice(0, 12)}...`,
        scope: d.scope,
        clientId: d.clientId,
        tokenKind: "access",
        revoked: false,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: Timestamp.fromMillis(Date.now() + accessTtlSec * 1000),
      }),
      db.collection("mcp_tokens").doc(sha256Hex(nextRefreshToken)).set({
        ownerId: d.ownerId,
        grantId,
        name: `${label} (Refresh)`,
        prefix: `${nextRefreshToken.slice(0, 12)}...`,
        scope: d.scope,
        clientId: d.clientId,
        tokenKind: "refresh",
        revoked: false,
        createdAt: now,
        lastUsedAt: now,
        expiresAt: Timestamp.fromMillis(Date.now() + refreshTtlSec * 1000),
      }),
    ]);

    return sendJson(req, res, 200, {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: accessTtlSec,
      refresh_token: nextRefreshToken,
      scope: d.scope,
    });
  }

  return sendJson(req, res, 400, { error: "unsupported_grant_type" });
}

async function handleApiTokens(req, res, pathname, origin) {
  if (!isSameOriginBrowserRequest(req, origin)) {
    return sendSameOriginJson(req, res, 403, { error: "Cross-origin token API request rejected." });
  }
  const user = await verifyFirebaseUser(req);
  if (!user) {
    return sendSameOriginJson(req, res, 401, { error: "Sign in with Google required." });
  }

  if (pathname === "/api/tokens" && req.method === "GET") {
    const snap = await db.collection("mcp_tokens").where("ownerId", "==", user.uid).get();
    const tokens = snap.docs
      .map((doc) => {
        const d = doc.data();
        return {
          id: doc.id,
          name: d.name,
          prefix: d.prefix,
          scope: d.scope,
          tokenKind: d.tokenKind,
          revoked: Boolean(d.revoked),
          createdAt: d.createdAt?.toDate?.()?.toISOString?.() || null,
          lastUsedAt: d.lastUsedAt?.toDate?.()?.toISOString?.() || null,
          expiresAt: d.expiresAt?.toDate?.()?.toISOString?.() || null,
        };
      })
      .filter((t) => !t.revoked)
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

    return sendSameOriginJson(req, res, 200, { tokens });
  }

  if (pathname === "/api/tokens" && req.method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req, 16 * 1024));
    } catch {
      return sendSameOriginJson(req, res, 400, { error: "Invalid JSON body." });
    }

    const name = sanitizeSingleLine(body.name, 100);
    if (!name) {
      return sendSameOriginJson(req, res, 400, { error: "Token name is required." });
    }
    const ttlDays = Math.min(365, Math.max(1, Number(body.ttlDays) || 90));

    const existing = await db.collection("mcp_tokens").where("ownerId", "==", user.uid).get();
    const activeCount = existing.docs.filter((d) => !d.data().revoked && d.data().tokenKind === "pat").length;
    if (activeCount >= MAX_TOKENS_PER_USER) {
      return sendSameOriginJson(req, res, 400, {
        error: `Maximum of ${MAX_TOKENS_PER_USER} active tokens reached. Revoke an unused token first.`,
      });
    }

    const rawToken = `mdk_${randomHex(24)}`;
    const tokenHash = sha256Hex(rawToken);
    const now = Timestamp.now();
    const expiresAt = Timestamp.fromMillis(Date.now() + ttlDays * 24 * 60 * 60 * 1000);

    await db.collection("mcp_tokens").doc(tokenHash).set({
      ownerId: user.uid,
      name,
      prefix: `${rawToken.slice(0, 12)}...`,
      scope: "mcp memory:read memory:write",
      clientId: "manual",
      tokenKind: "pat",
      revoked: false,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
    });

    return sendSameOriginJson(req, res, 201, {
      id: tokenHash,
      token: rawToken,
      name,
      prefix: `${rawToken.slice(0, 12)}...`,
      expiresAt: expiresAt.toDate().toISOString(),
    });
  }

  if (pathname.startsWith("/api/tokens/") && req.method === "DELETE") {
    const tokenId = decodeURIComponent(pathname.slice("/api/tokens/".length)).trim();
    if (!/^[a-f0-9]{64}$/.test(tokenId)) {
      return sendSameOriginJson(req, res, 400, { error: "Invalid token ID." });
    }
    const ref = db.collection("mcp_tokens").doc(tokenId);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerId !== user.uid) {
      return sendSameOriginJson(req, res, 404, { error: "Token not found." });
    }
    const data = snap.data();
    const deletes = [ref.delete()];
    const evictedHashes = [tokenId];
    // Also revoke sibling access/refresh tokens belonging to the same OAuth grant
    if (data.grantId) {
      const siblings = await db
        .collection("mcp_tokens")
        .where("ownerId", "==", user.uid)
        .where("grantId", "==", data.grantId)
        .get();
      for (const doc of siblings.docs) {
        if (doc.id !== tokenId) {
          deletes.push(doc.ref.delete());
          evictedHashes.push(doc.id);
        }
      }
    }
    await Promise.all(deletes);
    invalidateTokenCache(evictedHashes);
    return sendSameOriginJson(req, res, 200, { revoked: true, id: tokenId });
  }

  return sendSameOriginJson(req, res, 405, { error: "Method not allowed." });
}

function serveStaticFile(req, res, relFile) {
  const fullPath = path.resolve(PUBLIC_DIR, relFile);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== PUBLIC_DIR) {
    res.writeHead(404, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Not Found");
    return;
  }
  let stat;
  try {
    stat = fs.statSync(fullPath);
    if (!stat.isFile()) throw new Error("not file");
  } catch {
    res.writeHead(404, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Not Found");
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const cacheControl =
    ext === ".html" ? "public, max-age=60, must-revalidate" : "public, max-age=3600";

  res.writeHead(
    200,
    securityHeaders({
      "Content-Type": contentType,
      "Content-Length": stat.size,
      "Cache-Control": cacheControl,
    })
  );
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      return sendEmpty(req, res, 204);
    }

    const parsedUrl = new URL(req.url || "/", "http://localhost");
    const pathname = parsedUrl.pathname;
    const { origin, host } = getRequestOrigin(req);

    if (pathname === "/health" || pathname === "/healthz") {
      return sendJson(req, res, 200, { ok: true, service: "memorydeck-cloud-mcp" });
    }

    if (
      (pathname === "/.well-known/oauth-protected-resource" ||
        pathname === "/.well-known/oauth-protected-resource/mcp") &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      return sendJson(req, res, 200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        scopes_supported: ["memory:read", "memory:write", "mcp"],
      });
    }

    if (
      (pathname === "/.well-known/oauth-authorization-server" ||
        pathname === "/.well-known/oauth-authorization-server/mcp" ||
        pathname === "/.well-known/openid-configuration") &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      return sendJson(req, res, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: [
          "none",
          "client_secret_post",
          "client_secret_basic",
        ],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["memory:read", "memory:write", "mcp"],
        client_id_metadata_document_supported: false,
      });
    }

    if (pathname === "/.well-known/poppy.json" && (req.method === "GET" || req.method === "HEAD")) {
      return sendJson(req, res, 200, {
        protocol_version: "1.0",
        organization: { name: "MemoryDeck", domain: host },
        auth: {
          issuer: origin,
          authorization_servers: [origin],
          direct: { scopes: ["memory:read", "memory:write", "mcp"] },
        },
        apis: [
          {
            type: "mcp",
            url: `${origin}/mcp`,
            description:
              "MemoryDeck shared memory bank (memorydeck_find, memorydeck_read, memorydeck_write, memorydeck_claim)",
          },
        ],
      });
    }

    if (pathname === "/oauth/register" && req.method === "POST") {
      return await handleOAuthRegister(req, res);
    }

    if (pathname === "/oauth/approve" && req.method === "POST") {
      return await handleOAuthApprove(req, res, origin);
    }

    if (pathname === "/oauth/token" && req.method === "POST") {
      return await handleOAuthToken(req, res);
    }

    if (pathname === "/oauth/authorize" && (req.method === "GET" || req.method === "HEAD")) {
      return serveStaticFile(req, res, "index.html");
    }

    if (pathname === "/api/tokens" || pathname.startsWith("/api/tokens/")) {
      return await handleApiTokens(req, res, pathname, origin);
    }

    if (pathname === "/mcp") {
      if (req.method === "GET") {
        return sendJson(
          req,
          res,
          405,
          { error: "SSE stream not offered; send POST JSON-RPC 2.0 requests to /mcp." },
          { Allow: "POST, DELETE, OPTIONS" }
        );
      }

      const caller = await authenticateMcpCaller(req);
      if (!caller) {
        return sendJson(
          req,
          res,
          401,
          { error: "Unauthorized. Provide a valid Bearer token or authorize via OAuth 2.1." },
          {
            "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
          }
        );
      }

      if (req.method === "DELETE") {
        return sendEmpty(req, res, 204);
      }

      if (req.method !== "POST") {
        return sendJson(
          req,
          res,
          405,
          { error: "Method not allowed." },
          { Allow: "POST, DELETE, OPTIONS" }
        );
      }

      let payload;
      try {
        const raw = await readBody(req, MAX_BODY_BYTES);
        payload = JSON.parse(raw);
      } catch (err) {
        if (err?.message === "BODY_TOO_LARGE") {
          return sendJson(req, res, 413, { error: "Payload too large." });
        }
        return sendJson(req, res, 400, { error: "Invalid JSON body." });
      }

      if (Array.isArray(payload)) {
        if (payload.length > 16) {
          return sendJson(req, res, 400, { error: "JSON-RPC batch size exceeds maximum (16)." });
        }
        const replies = [];
        for (const item of payload) {
          const reply = await handleJsonRpcItem(caller, item);
          if (reply) replies.push(reply);
        }
        if (replies.length === 0) return sendEmpty(req, res, 202);
        return sendJson(req, res, 200, replies);
      }

      const reply = await handleJsonRpcItem(caller, payload);
      if (!reply) return sendEmpty(req, res, 202);
      return sendJson(req, res, 200, reply);
    }

    if (req.method === "GET" || req.method === "HEAD") {
      if (pathname === "/" || pathname === "/index.html") {
        return serveStaticFile(req, res, "index.html");
      }
      if (pathname === "/app.bundle.js" || pathname === "/styles.css") {
        return serveStaticFile(req, res, pathname.slice(1));
      }
    }

    res.writeHead(404, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Not Found");
  } catch (err) {
    console.error("Unhandled request error:", err);
    if (!res.headersSent) {
      if (isQuotaExceededError(err)) {
        sendJson(
          req,
          res,
          429,
          {
            error:
              "Cloud MCP daily free-tier Firestore quota reached. Resets at midnight Pacific (16:00 HKT).",
          },
          { "Retry-After": "300" }
        );
      } else {
        sendJson(req, res, 500, { error: "Internal Server Error" });
      }
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MemoryDeck Cloud MCP listening on http://localhost:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
