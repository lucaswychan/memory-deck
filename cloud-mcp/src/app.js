import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "firebase/auth";
import {
  getFirestore,
  collection,
  doc,
  query,
  where,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  Timestamp,
} from "firebase/firestore";
import firebaseConfig from "../firebase-applet-config.json";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const auth = getAuth(app);

const OperationType = {
  CREATE: "create",
  UPDATE: "update",
  DELETE: "delete",
  LIST: "list",
  GET: "get",
  WRITE: "write",
};

function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  showBanner(errInfo.error, "error");
  throw new Error(JSON.stringify(errInfo));
}

const state = {
  user: null,
  notes: [],
  claims: [],
  tokens: [],
  selectedNoteId: null,
  filterFolder: "all",
  filterQuery: "",
  activeClientTab: "gemini",
  unsubNotes: null,
  unsubClaims: null,
  latestIssuedToken: null,
};

const mcpEndpointUrl = `${window.location.origin}/mcp`;

function el(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showBanner(message, kind = "info") {
  const banner = el("status-banner");
  if (!banner) return;
  banner.className = `banner banner-${kind}`;
  banner.textContent = message;
  banner.hidden = false;
  if (kind !== "error") {
    clearTimeout(showBanner._timer);
    showBanner._timer = setTimeout(() => {
      banner.hidden = true;
    }, 6000);
  }
}

function showStandaloneAuthFallback(reason) {
  const box = el("auth-fallback");
  if (!box) return;
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === "127.0.0.1") {
    standaloneUrl.hostname = "localhost";
  }
  box.innerHTML = `${escapeHtml(reason)} <a href="${escapeHtml(
    standaloneUrl.toString()
  )}" target="_blank" rel="noopener noreferrer">Open in Browser to Sign In</a>`;
  box.hidden = false;
}

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;

  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === "127.0.0.1") {
    standaloneUrl.hostname = "localhost";
    window.location.replace(standaloneUrl.toString());
    return null;
  }

  if (window.self !== window.top) {
    showStandaloneAuthFallback(
      "Embedded previews block sign-in popups."
    );
  }

  try {
    const provider = new GoogleAuthProvider();
    const cred = await signInWithPopup(auth, provider);
    const box = el("auth-fallback");
    if (box) box.hidden = true;
    return cred.user;
  } catch (err) {
    const code = err?.code || "";
    if (
      code === "auth/popup-blocked" ||
      code === "auth/popup-closed-by-user" ||
      code === "auth/cancelled-popup-request" ||
      code === "auth/unauthorized-domain"
    ) {
      showStandaloneAuthFallback(
        code === "auth/unauthorized-domain"
          ? "This host is still propagating sign-in authorization (try reloading in a minute or open directly):"
          : "Sign-in popup could not complete here."
      );
    } else {
      showBanner(`Sign-in failed: ${err?.message || code}`, "error");
    }
    return null;
  }
}

function fnv1aHex(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function sanitizeSlug(raw) {
  const input = String(raw || "").trim();
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  if (cleaned) return cleaned;
  return input ? `note-${fnv1aHex(input)}` : "note";
}

function computeRelPath(kind, slug) {
  const clean = sanitizeSlug(slug);
  if (kind === "decision") return { folder: "02_memory", relPath: `02_memory/decisions/${clean}.md` };
  if (kind === "fact") return { folder: "02_memory", relPath: `02_memory/facts/${clean}.md` };
  if (kind === "lesson") return { folder: "02_memory", relPath: `02_memory/lessons/${clean}.md` };
  if (kind === "source") return { folder: "06_sources", relPath: `06_sources/${clean}.md` };
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "_");
  return { folder: "05_journals", relPath: `05_journals/web/user/${dateStr}_${clean}.md` };
}

async function sha256Short(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
}

async function apiFetch(path, options = {}) {
  const user = await ensureSignedIn();
  if (!user) return null;
  const idToken = await user.getIdToken();
  const res = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function renderAuthControls() {
  const container = el("auth-controls");
  if (!container) return;
  if (!state.user) {
    container.innerHTML = `<button id="btn-signin" class="btn btn-primary" type="button">Sign in with Google</button>`;
    el("btn-signin").addEventListener("click", () => {
      ensureSignedIn();
    });
    return;
  }
  const label = state.user.displayName || state.user.email || "Signed in";
  container.innerHTML = `
    <span class="user-pill">${escapeHtml(label)}</span>
    <button id="btn-signout" class="btn btn-ghost" type="button">Sign out</button>
  `;
  el("btn-signout").addEventListener("click", async () => {
    await signOut(auth);
    showBanner("Signed out.", "info");
  });
}

function getClientSnippet(tab) {
  const tokenPlaceholder = state.latestIssuedToken || "YOUR_MEMORYDECK_TOKEN";
  if (tab === "gemini") {
    return `# Gemini Web & Mobile App (OAuth 2.1 — no token needed)
1. Open Gemini -> Settings -> Connected Apps -> Custom apps -> Add
2. Endpoint URL:
   ${mcpEndpointUrl}
3. Complete the Google Sign-In consent screen in your browser.

# Or Gemini CLI (~/.gemini/settings.json):
{
  "mcpServers": {
    "memorydeck": {
      "httpUrl": "${mcpEndpointUrl}",
      "headers": {
        "Authorization": "Bearer ${tokenPlaceholder}"
      }
    }
  }
}`;
  }
  if (tab === "antigravity") {
    return `// ~/.gemini/config/mcp_config.json (Google Antigravity)
{
  "mcpServers": {
    "memorydeck": {
      "serverUrl": "${mcpEndpointUrl}",
      "headers": {
        "Authorization": "Bearer ${tokenPlaceholder}"
      }
    }
  }
}`;
  }
  if (tab === "claude") {
    return `# Claude Code CLI
claude mcp add --transport http memorydeck ${mcpEndpointUrl} \\
  --header "Authorization: Bearer ${tokenPlaceholder}"

# Or Claude Web / Desktop Custom Connector:
# Endpoint URL: ${mcpEndpointUrl} (supports OAuth 2.1 PKCE)`;
  }
  if (tab === "codex") {
    return `# ~/.codex/config.toml (OpenAI Codex)
[mcp_servers.memorydeck]
url = "${mcpEndpointUrl}"
http_headers = { Authorization = "Bearer ${tokenPlaceholder}" }`;
  }
  return `// ~/.cursor/mcp.json (Cursor & compatible clients)
{
  "mcpServers": {
    "memorydeck": {
      "url": "${mcpEndpointUrl}",
      "headers": {
        "Authorization": "Bearer ${tokenPlaceholder}"
      }
    }
  }
}`;
}

function renderClientSnippet() {
  const codeEl = el("client-snippet");
  if (codeEl) {
    codeEl.textContent = getClientSnippet(state.activeClientTab);
  }
  document.querySelectorAll("[data-client-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.clientTab === state.activeClientTab);
  });
}

function renderTokens() {
  const listEl = el("tokens-list");
  if (!listEl) return;
  if (!state.user) {
    listEl.innerHTML = `<p class="muted">Sign in with Google or create a token above to connect IDE and CLI agents.</p>`;
    return;
  }
  if (state.tokens.length === 0) {
    listEl.innerHTML = `<p class="muted">No active access tokens yet. Create one for Antigravity, Claude Code, Codex, Cursor, or Gemini CLI.</p>`;
    return;
  }
  listEl.innerHTML = state.tokens
    .map(
      (t) => `
      <div class="token-row">
        <div>
          <div class="token-name">${escapeHtml(t.name)} <span class="badge">${escapeHtml(t.tokenKind)}</span></div>
          <div class="token-meta"><code>${escapeHtml(t.prefix)}</code> · expires ${escapeHtml(
            (t.expiresAt || "").slice(0, 10)
          )}</div>
        </div>
        <button class="btn btn-danger btn-sm" data-revoke-token="${escapeHtml(t.id)}" type="button">Revoke</button>
      </div>
    `
    )
    .join("");

  listEl.querySelectorAll("[data-revoke-token]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await apiFetch(`/api/tokens/${encodeURIComponent(btn.dataset.revokeToken)}`, {
          method: "DELETE",
        });
        showBanner("Access token revoked.", "info");
        await refreshTokens();
      } catch (err) {
        showBanner(err.message, "error");
      }
    });
  });
}

async function refreshTokens() {
  if (!state.user) {
    state.tokens = [];
    renderTokens();
    return;
  }
  try {
    const data = await apiFetch("/api/tokens", { method: "GET" });
    state.tokens = data?.tokens || [];
    renderTokens();
  } catch (err) {
    showBanner(err.message, "error");
  }
}

function renderNotes() {
  const listEl = el("notes-list");
  const countEl = el("notes-count");
  if (!listEl) return;

  const q = state.filterQuery.toLowerCase();
  const visible = state.notes
    .filter((n) => state.filterFolder === "all" || n.folder === state.filterFolder)
    .filter((n) => {
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.relPath.toLowerCase().includes(q) ||
        n.body.toLowerCase().includes(q) ||
        (n.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    })
    .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));

  if (countEl) countEl.textContent = String(visible.length);

  if (!state.user) {
    listEl.innerHTML = `<p class="muted">Sign in with Google or save your first note to load your personal cloud memory vault.</p>`;
    return;
  }

  if (visible.length === 0) {
    listEl.innerHTML = `<p class="muted">No matching notes yet. Create a decision, fact, lesson, or source using the form or via any connected MCP agent.</p>`;
    return;
  }

  listEl.innerHTML = visible
    .map(
      (n) => `
      <article class="note-card">
        <div class="note-card-head">
          <div>
            <div class="note-title">${escapeHtml(n.title)}</div>
            <div class="note-path"><code>${escapeHtml(n.relPath)}</code></div>
          </div>
          <div class="note-badges">
            <span class="badge">${escapeHtml(n.kind)}</span>
            <span class="badge badge-${escapeHtml(n.status)}">${escapeHtml(n.status)}</span>
            ${
              n.confidence && n.confidence !== "unspecified"
                ? `<span class="badge">${escapeHtml(n.confidence)}</span>`
                : ""
            }
          </div>
        </div>
        <p class="note-body">${escapeHtml(n.body.slice(0, 320))}${
          n.body.length > 320 ? "…" : ""
        }</p>
        <div class="note-card-foot">
          <div class="tag-list">${(n.tags || [])
            .map((t) => `<span class="tag">#${escapeHtml(t)}</span>`)
            .join("")}</div>
          <button class="btn btn-ghost btn-sm" data-delete-note="${escapeHtml(
            n.id
          )}" type="button">Delete</button>
        </div>
      </article>
    `
    )
    .join("");

  listEl.querySelectorAll("[data-delete-note]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.deleteNote;
      try {
        await deleteDoc(doc(db, "notes", id));
        showBanner("Note deleted.", "info");
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `notes/${id}`);
      }
    });
  });
}

function renderClaims() {
  const listEl = el("claims-list");
  if (!listEl) return;
  if (!state.user) {
    listEl.innerHTML = `<p class="muted">Sign in or lock a task to coordinate work across connected agents.</p>`;
    return;
  }
  if (state.claims.length === 0) {
    listEl.innerHTML = `<p class="muted">No active task claims.</p>`;
    return;
  }
  listEl.innerHTML = state.claims
    .map(
      (c) => `
      <div class="claim-row">
        <div>
          <div class="claim-title"><code>${escapeHtml(c.taskId)}</code> <span class="badge badge-${escapeHtml(
            c.status
          )}">${escapeHtml(c.status)}</span></div>
          <div class="token-meta">${escapeHtml(c.claimedByAgent)} · branch <code>${escapeHtml(
            c.branch
          )}</code>${c.note ? ` · ${escapeHtml(c.note)}` : ""}</div>
        </div>
        <div class="row-actions">
          ${
            c.status === "in_progress"
              ? `<button class="btn btn-ghost btn-sm" data-release-claim="${escapeHtml(
                  c.id
                )}" type="button">Release</button>`
              : ""
          }
          <button class="btn btn-danger btn-sm" data-remove-claim="${escapeHtml(
            c.id
          )}" type="button">Remove</button>
        </div>
      </div>
    `
    )
    .join("");

  listEl.querySelectorAll("[data-release-claim]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.releaseClaim;
      try {
        await updateDoc(doc(db, "claims", id), {
          status: "released",
          updatedAt: Timestamp.now(),
        });
        showBanner("Claim released.", "info");
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `claims/${id}`);
      }
    });
  });

  listEl.querySelectorAll("[data-remove-claim]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.removeClaim;
      try {
        await deleteDoc(doc(db, "claims", id));
        showBanner("Claim removed.", "info");
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `claims/${id}`);
      }
    });
  });
}

function attachUserListeners(user) {
  state.unsubNotes?.();
  state.unsubClaims?.();
  state.unsubNotes = null;
  state.unsubClaims = null;

  if (!user) {
    state.notes = [];
    state.claims = [];
    renderNotes();
    renderClaims();
    return;
  }

  const notesQuery = query(collection(db, "notes"), where("ownerId", "==", user.uid));
  state.unsubNotes = onSnapshot(
    notesQuery,
    (snap) => {
      state.notes = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ...data,
          updatedAtMs: data.updatedAt?.toMillis?.() ?? 0,
        };
      });
      renderNotes();
    },
    (err) => handleFirestoreError(err, OperationType.LIST, "notes")
  );

  const claimsQuery = query(collection(db, "claims"), where("ownerId", "==", user.uid));
  state.unsubClaims = onSnapshot(
    claimsQuery,
    (snap) => {
      state.claims = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(a.taskId).localeCompare(String(b.taskId)));
      renderClaims();
    },
    (err) => handleFirestoreError(err, OperationType.LIST, "claims")
  );
}

function setupOAuthConsentView() {
  const params = new URLSearchParams(window.location.search);
  const clientId = params.get("client_id") || "";
  const redirectUri = params.get("redirect_uri") || "";
  const stateParam = params.get("state") || "";
  const scope = params.get("scope") || "mcp memory:read memory:write";
  const codeChallenge = params.get("code_challenge") || "";
  const codeChallengeMethod = params.get("code_challenge_method") || "S256";

  el("dashboard-view").hidden = true;
  el("oauth-view").hidden = false;
  el("oauth-client-id").textContent = clientId || "(missing client_id)";
  el("oauth-redirect-uri").textContent = redirectUri || "(missing redirect_uri)";
  el("oauth-scope").textContent = scope;

  el("btn-oauth-approve").addEventListener("click", async () => {
    const user = await ensureSignedIn();
    if (!user) return;
    try {
      const result = await apiFetch("/oauth/approve", {
        method: "POST",
        body: JSON.stringify({
          client_id: clientId,
          redirect_uri: redirectUri,
          state: stateParam,
          scope,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
        }),
      });
      if (result?.redirectTo) {
        const dest = new URL(result.redirectTo);
        const isSafeRedirect =
          dest.protocol === "https:" ||
          (dest.protocol === "http:" &&
            (dest.hostname === "localhost" ||
              dest.hostname === "127.0.0.1" ||
              dest.hostname === "[::1]"));
        if (!isSafeRedirect) {
          throw new Error("Blocked unsafe redirect_uri protocol.");
        }
        window.location.assign(dest.toString());
      }
    } catch (err) {
      showBanner(err.message, "error");
    }
  });

  el("btn-oauth-deny").addEventListener("click", () => {
    // Never redirect to an unverified query redirect_uri on Deny (blocks DOM XSS & Open Redirect)
    showBanner("Authorization cancelled. You may close this tab.", "info");
    const approveBtn = el("btn-oauth-approve");
    const denyBtn = el("btn-oauth-deny");
    if (approveBtn) approveBtn.disabled = true;
    if (denyBtn) denyBtn.disabled = true;
  });
}

function wireDashboardEvents() {
  el("endpoint-url").textContent = mcpEndpointUrl;

  el("btn-copy-endpoint").addEventListener("click", async () => {
    await navigator.clipboard.writeText(mcpEndpointUrl);
    showBanner("Copied MCP endpoint URL.", "info");
  });

  el("btn-copy-snippet").addEventListener("click", async () => {
    await navigator.clipboard.writeText(getClientSnippet(state.activeClientTab));
    showBanner("Copied client configuration snippet.", "info");
  });

  document.querySelectorAll("[data-client-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeClientTab = btn.dataset.clientTab;
      renderClientSnippet();
    });
  });

  el("token-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nameInput = el("token-name");
    const name = nameInput.value.trim();
    if (!name) return;
    try {
      const created = await apiFetch("/api/tokens", {
        method: "POST",
        body: JSON.stringify({ name, ttlDays: 90 }),
      });
      if (!created) return;
      state.latestIssuedToken = created.token;
      nameInput.value = "";
      const reveal = el("new-token-box");
      reveal.hidden = false;
      el("new-token-value").textContent = created.token;
      renderClientSnippet();
      await refreshTokens();
      showBanner("New access token created. Copy it now—it will not be shown again.", "info");
    } catch (err) {
      showBanner(err.message, "error");
    }
  });

  el("btn-copy-new-token").addEventListener("click", async () => {
    const val = el("new-token-value").textContent;
    if (val) {
      await navigator.clipboard.writeText(val);
      showBanner("Copied access token.", "info");
    }
  });

  el("note-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const user = await ensureSignedIn();
    if (!user) return;

    const kind = el("note-kind").value;
    const title = el("note-title").value.trim().slice(0, 200);
    const body = el("note-body").value.trim().slice(0, 50000);
    const tags = Array.from(
      new Set(
        el("note-tags")
          .value.split(",")
          .map((t) => t.trim().slice(0, 64))
          .filter(Boolean)
      )
    ).slice(0, 20);
    const confidence = el("note-confidence").value;
    const evidence = el("note-evidence").value.trim().slice(0, 2000);

    if (!title || !body) {
      showBanner("Title and body are required.", "error");
      return;
    }

    const slug = sanitizeSlug(title);
    const { folder, relPath } = computeRelPath(kind, slug);
    const hash = await sha256Short(relPath);
    const docId = `${user.uid}__${hash}`;
    const existing = state.notes.find((n) => n.id === docId);
    const now = Timestamp.now();

    try {
      await setDoc(doc(db, "notes", docId), {
        ownerId: user.uid,
        relPath,
        folder,
        kind,
        slug,
        title,
        body,
        tags,
        status: existing?.status || "active",
        confidence,
        evidence,
        agent: "web",
        supersededBy: existing?.supersededBy || "",
        supersedes: existing?.supersedes || "",
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });
      el("note-title").value = "";
      el("note-body").value = "";
      el("note-tags").value = "";
      el("note-evidence").value = "";
      showBanner(`Saved ${relPath}.`, "info");
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `notes/${docId}`);
    }
  });

  el("claim-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const user = await ensureSignedIn();
    if (!user) return;

    const rawId = el("claim-id").value.trim();
    const taskId = rawId
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120);
    const branch = el("claim-branch").value.trim().slice(0, 120) || "main";
    const note = el("claim-note").value.trim().slice(0, 1000);
    if (!taskId) {
      showBanner("Enter a valid task ID.", "error");
      return;
    }

    const hash = await sha256Short(taskId);
    const docId = `${user.uid}__${hash}`;
    const existing = state.claims.find((c) => c.id === docId);
    const now = Timestamp.now();
    try {
      await setDoc(doc(db, "claims", docId), {
        ownerId: user.uid,
        taskId,
        status: "in_progress",
        claimedByAgent: "web",
        claimedOnMachine: "browser",
        branch,
        note,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });
      el("claim-id").value = "";
      el("claim-note").value = "";
      showBanner(`Locked task ${taskId}.`, "info");
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `claims/${docId}`);
    }
  });

  el("vault-search").addEventListener("input", (ev) => {
    state.filterQuery = ev.target.value;
    renderNotes();
  });

  el("vault-folder").addEventListener("change", (ev) => {
    state.filterFolder = ev.target.value;
    renderNotes();
  });

  el("btn-test-mcp").addEventListener("click", async () => {
    const out = el("mcp-test-output");
    out.textContent = "Calling POST /mcp (tools/list + status)...";
    try {
      const listResp = await apiFetch("/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      if (!listResp) {
        out.textContent = "Sign in to run a live MCP request.";
        return;
      }
      const statusResp = await apiFetch("/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "memorydeck_find", arguments: { mode: "status" } },
        }),
      });
      out.textContent = JSON.stringify({ tools_list: listResp, vault_status: statusResp }, null, 2);
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    }
  });
}

function init() {
  renderClientSnippet();
  if (window.location.pathname === "/oauth/authorize") {
    setupOAuthConsentView();
  } else {
    wireDashboardEvents();
  }

  onAuthStateChanged(auth, (user) => {
    state.user = user;
    renderAuthControls();
    attachUserListeners(user);
    if (window.location.pathname !== "/oauth/authorize") {
      refreshTokens();
    }
  });
}

init();
