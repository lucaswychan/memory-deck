import crypto from "node:crypto";

export const MAX_OAUTH_STATE_LEN = 16384;
export const MAX_OAUTH_CLIENT_ID_LEN = 2048;
export const MAX_OAUTH_REDIRECT_URI_LEN = 4096;
export const MAX_OAUTH_SCOPE_LEN = 1024;
export const MAX_OAUTH_CODE_CHALLENGE_LEN = 256;

const ALLOWED_AUTH_METHODS = new Set([
  "none",
  "client_secret_post",
  "client_secret_basic",
]);

export function isValidRedirectUri(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.hash !== "" || parsed.username !== "" || parsed.password !== "") {
      return false;
    }
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "[::1]")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function sanitizeSingleLine(val, maxLen, fallback = "") {
  if (typeof val !== "string") return fallback;
  const cleaned = val
    .replace(/[\r\n\0]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

export function hasWriteScope(scopeStr) {
  const scopes = String(scopeStr || "")
    .split(/\s+/)
    .filter(Boolean);
  return scopes.includes("memory:write") || scopes.includes("mcp");
}

export function isFirestoreDocIdSafe(id) {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 512 &&
    !id.includes("/") &&
    id !== "." &&
    id !== ".."
  );
}

export function resolveRegisterAuthMethod(requestedMethod) {
  if (typeof requestedMethod === "string" && requestedMethod.length > 0) {
    return ALLOWED_AUTH_METHODS.has(requestedMethod) ? requestedMethod : "client_secret_basic";
  }
  // RFC 7591 Section 2 default when token_endpoint_auth_method is omitted
  return "client_secret_basic";
}

export function normalizeStringList(raw, fallback, maxItems = 10, maxItemLen = 128) {
  if (!Array.isArray(raw)) return fallback;
  const cleaned = raw
    .filter((v) => typeof v === "string" && v.trim().length > 0 && v.length <= maxItemLen)
    .map((v) => v.trim())
    .slice(0, maxItems);
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Validate OAuth /oauth/approve inputs WITHOUT silently truncating or mutating
 * cryptographic parameters like `state` (which Google Gemini populates with an
 * encrypted Keymaster AEAD ciphertext that routinely exceeds 512 characters).
 */
export function validateOAuthApprovePayload(body) {
  if (!body || typeof body !== "object") {
    return { error: "Invalid JSON payload." };
  }

  const clientId = typeof body.client_id === "string" ? body.client_id.trim() : "";
  if (!clientId || clientId.length > MAX_OAUTH_CLIENT_ID_LEN) {
    return { error: "Invalid client_id." };
  }

  const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri.trim() : "";
  if (
    !redirectUri ||
    redirectUri.length > MAX_OAUTH_REDIRECT_URI_LEN ||
    !isValidRedirectUri(redirectUri)
  ) {
    return { error: "Invalid redirect_uri." };
  }

  // RFC 6749 Section 4.1.2: MUST preserve `state` byte-for-byte verbatim (never trim or slice!)
  if (body.state !== undefined && body.state !== null && typeof body.state !== "string") {
    return { error: "Invalid OAuth state parameter." };
  }
  const state = typeof body.state === "string" ? body.state : "";
  if (state.length > MAX_OAUTH_STATE_LEN) {
    return {
      error: `OAuth state parameter exceeds maximum length (${MAX_OAUTH_STATE_LEN}).`,
    };
  }

  const codeChallenge =
    typeof body.code_challenge === "string" ? body.code_challenge.trim() : "";
  if (codeChallenge.length > MAX_OAUTH_CODE_CHALLENGE_LEN) {
    return { error: "Invalid PKCE code_challenge." };
  }
  const rawMethod =
    typeof body.code_challenge_method === "string"
      ? body.code_challenge_method.trim()
      : "";
  if (rawMethod && rawMethod.toUpperCase() !== "S256") {
    return { error: "Only PKCE S256 code_challenge_method is supported." };
  }
  const codeChallengeMethod = "S256";

  const rawScope = typeof body.scope === "string" ? body.scope.trim() : "";
  if (rawScope.length > MAX_OAUTH_SCOPE_LEN) {
    return { error: "Requested scope exceeds maximum length." };
  }
  const scope = rawScope || "mcp memory:read memory:write";

  return {
    value: {
      clientId,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod,
      scope,
    },
  };
}

export function buildOAuthRedirectUrl(redirectUri, code, state) {
  const target = new URL(redirectUri);
  target.searchParams.set("code", code);
  if (state) {
    target.searchParams.set("state", state);
  }
  return target.toString();
}

/**
 * Resolve the real client IP without trusting attacker-prepended X-Forwarded-For values.
 * Google Cloud Run appends the verified client IP to the END of X-Forwarded-For.
 */
export function resolveClientIp(req, isCloudRun = Boolean(process.env.K_SERVICE)) {
  if (isCloudRun) {
    const xff = String(req?.headers?.["x-forwarded-for"] || "");
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req?.socket?.remoteAddress || "unknown";
}

/**
 * Convert arbitrary titles (including CJK / non-ASCII) into a deterministic filesystem-safe slug
 * without colliding on a static `"note"` filename.
 */
export function sanitizeSlugWithHash(raw, fallback = "note") {
  const input = String(raw || "").trim();
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  if (cleaned) return cleaned;
  if (input) {
    const hash = crypto.createHash("sha256").update(input).digest("hex").slice(0, 8);
    return `note-${hash}`;
  }
  return fallback;
}

/**
 * Strip leading duplicate `# Title` and normalize CRLF so Cloud MCP hashes match
 * MemoryDeck desktop's Rust `normalize_note_body_for_sync` + `canonical_content_hash` byte-for-byte.
 */
export function normalizeBodyForSync(rawBody, title = "") {
  let normalized = String(rawBody || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  const titleNorm = String(title || "").trim().toLowerCase();
  // Loop so normalization is strictly idempotent even if a caller embedded duplicate `# Title` headings
  while (normalized) {
    const nlIdx = normalized.indexOf("\n");
    if (nlIdx !== -1) {
      const firstLine = normalized.slice(0, nlIdx).trim();
      if (firstLine.startsWith("# ") && firstLine.slice(2).trim().toLowerCase() === titleNorm) {
        normalized = normalized.slice(nlIdx + 1).trim();
        continue;
      }
    } else if (
      normalized.startsWith("# ") &&
      normalized.slice(2).trim().toLowerCase() === titleNorm
    ) {
      return "";
    }
    break;
  }
  return normalized;
}

export function canonicalBodyHash(rawBody, title = "") {
  const norm = normalizeBodyForSync(rawBody, title);
  return crypto.createHash("sha256").update(norm, "utf8").digest("hex");
}

export function buildNotesManifest(notes) {
  return (Array.isArray(notes) ? notes : []).map((n) => ({
    relPath: String(n.relPath || ""),
    kind: String(n.kind || "fact"),
    status: String(n.status || "active"),
    title: String(n.title || ""),
    updatedAtMs: Number(n.updatedAtMs || 0),
    bodyHash: canonicalBodyHash(n.body || "", n.title || ""),
  }));
}

/**
 * Detect Firestore / Google Cloud quota exhaustion (gRPC code 8 RESOURCE_EXHAUSTED or HTTP 429)
 * so Cloud MCP returns a clear HTTP 429 instead of an opaque HTTP 500.
 */
export function isQuotaExceededError(err) {
  if (!err) return false;
  if (err.code === 8 || err.code === "RESOURCE_EXHAUSTED" || err.status === 429) {
    return true;
  }
  const msg = String(err.message || err.details || err || "").toLowerCase();
  return (
    msg.includes("resource_exhausted") ||
    msg.includes("quota exceeded") ||
    msg.includes("quota limit")
  );
}
