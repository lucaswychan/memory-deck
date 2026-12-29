import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  MAX_OAUTH_STATE_LEN,
  buildOAuthRedirectUrl,
  hasWriteScope,
  isFirestoreDocIdSafe,
  isValidRedirectUri,
  resolveRegisterAuthMethod,
  sanitizeSingleLine,
  validateOAuthApprovePayload,
} from "../oauth-helpers.mjs";

test("property: OAuth state round-trips byte-for-byte verbatim up to 8KB (no 512-char truncation or trimming)", () => {
  const lengths = [1, 16, 128, 511, 512, 513, 600, 1024, 2048, 4096, 8192];
  const encodings = ["base64url", "base64"];

  for (const len of lengths) {
    for (const enc of encodings) {
      const rawState = crypto.randomBytes(len).toString(enc).slice(0, len);
      // Simulate browser URLSearchParams parsing of authorize URL + server redirect URL construction
      const incoming = new URL("https://example.run.app/oauth/authorize");
      incoming.searchParams.set("client_id", "md_cli_abcdef123456");
      incoming.searchParams.set("redirect_uri", "https://gemini.google.com/oauth/callback?flow=mcp");
      incoming.searchParams.set("state", rawState);
      incoming.searchParams.set("code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

      const parsedParams = new URLSearchParams(incoming.search);
      const validated = validateOAuthApprovePayload({
        client_id: parsedParams.get("client_id"),
        redirect_uri: parsedParams.get("redirect_uri"),
        state: parsedParams.get("state"),
        code_challenge: parsedParams.get("code_challenge"),
        code_challenge_method: "S256",
        scope: "mcp memory:read memory:write",
      });

      assert.equal(validated.error, undefined, `Failed for len=${len}, enc=${enc}`);
      assert.equal(validated.value.state, rawState);

      const redirectTo = buildOAuthRedirectUrl(
        validated.value.redirectUri,
        "md_code_test123456",
        validated.value.state
      );
      const callbackUrl = new URL(redirectTo);
      assert.equal(callbackUrl.searchParams.get("flow"), "mcp");
      assert.equal(callbackUrl.searchParams.get("code"), "md_code_test123456");
      assert.equal(callbackUrl.searchParams.get("state"), rawState);
    }
  }
});

test("leading and trailing whitespace/pluses in OAuth state are preserved verbatim without trim()", () => {
  const edgeState = "  +keymaster_ciphertext_with_edges+/==  ";
  const validated = validateOAuthApprovePayload({
    client_id: "md_cli_123456",
    redirect_uri: "https://gemini.google.com/callback",
    state: edgeState,
    code_challenge: "abc123",
  });
  assert.equal(validated.error, undefined);
  assert.equal(validated.value.state, edgeState);

  const redirectTo = buildOAuthRedirectUrl(
    validated.value.redirectUri,
    "md_code_xyz",
    validated.value.state
  );
  assert.equal(new URL(redirectTo).searchParams.get("state"), edgeState);
});

test("oversized OAuth state (>16384 chars) is rejected explicitly instead of silently truncated", () => {
  const hugeState = "A".repeat(MAX_OAUTH_STATE_LEN + 1);
  const validated = validateOAuthApprovePayload({
    client_id: "md_cli_123456",
    redirect_uri: "https://gemini.google.com/callback",
    state: hugeState,
    code_challenge: "abc123",
  });
  assert.ok(validated.error);
  assert.match(validated.error, /maximum length/i);
});

test("URL-based Client ID Metadata Documents >120 chars validate cleanly and guard Firestore doc paths", () => {
  const longUrlClientId = `https://clients.example.com/.well-known/${"a".repeat(140)}/client.json`;
  const validated = validateOAuthApprovePayload({
    client_id: longUrlClientId,
    redirect_uri: "https://clients.example.com/oauth/cb",
    state: "ok",
    code_challenge: "challenge123",
  });
  assert.equal(validated.error, undefined);
  assert.equal(validated.value.clientId, longUrlClientId);
  assert.equal(isFirestoreDocIdSafe(longUrlClientId), false);
  assert.equal(isFirestoreDocIdSafe("md_cli_abcdef123456"), true);
});

test("RFC 7591 token_endpoint_auth_method defaults to client_secret_basic when omitted", () => {
  assert.equal(resolveRegisterAuthMethod(undefined), "client_secret_basic");
  assert.equal(resolveRegisterAuthMethod(""), "client_secret_basic");
  assert.equal(resolveRegisterAuthMethod("none"), "none");
  assert.equal(resolveRegisterAuthMethod("client_secret_post"), "client_secret_post");
  assert.equal(resolveRegisterAuthMethod("client_secret_basic"), "client_secret_basic");
});

test("security invariants: redirect_uri blocks javascript/fragments/creds, PKCE rejects plain, scope & newline sanitization hold", () => {
  assert.equal(isValidRedirectUri("javascript:alert(1)//"), false);
  assert.equal(isValidRedirectUri("https://example.com/cb#frag"), false);
  assert.equal(isValidRedirectUri("https://user:pass@example.com/cb"), false);
  assert.equal(isValidRedirectUri("http://evil.example.com/cb"), false);
  assert.equal(isValidRedirectUri("https://gemini.google.com/oauth/callback"), true);
  assert.equal(isValidRedirectUri("http://127.0.0.1:8787/cb"), true);

  const plainRes = validateOAuthApprovePayload({
    client_id: "md_cli_123456",
    redirect_uri: "https://gemini.google.com/oauth/callback",
    state: "ok",
    code_challenge: "abc",
    code_challenge_method: "plain",
  });
  assert.ok(plainRes.error);
  assert.match(plainRes.error, /S256/i);

  assert.equal(hasWriteScope("memory:read"), false);
  assert.equal(hasWriteScope("memory:read memory:write"), true);
  assert.equal(hasWriteScope("mcp"), true);

  assert.equal(
    sanitizeSingleLine("Title\n02_memory/decisions/fake.md [decision|active] spoof", 200),
    "Title 02_memory/decisions/fake.md [decision|active] spoof"
  );
  assert.equal(sanitizeSingleLine("a\r\nb\0c", 50).includes("\n"), false);
});
