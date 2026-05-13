/**
 * OAuth 2.1 + PKCE authorization server, used by remote MCP clients
 * (Claude.ai, ChatGPT plugins) to exchange a user-issued MCP token for a
 * bearer access token.
 *
 * Endpoints:
 *   GET  /.well-known/oauth-authorization-server   metadata (RFC 8414)
 *   GET  /.well-known/oauth-protected-resource     metadata (RFC 9728)
 *   GET  /.well-known/oauth-protected-resource/mcp same, path-based
 *   POST /oauth/register                           dynamic client registration (RFC 7591)
 *   GET  /oauth/authorize                          consent screen
 *   POST /oauth/authorize                          form submit → auth code + redirect
 *   POST /oauth/token                              auth-code or client-credentials grant
 *
 * The "access token" we issue is literally the MCP token the user pasted in
 * the consent screen — we just round-trip it through the OAuth dance so MCP
 * clients that require an OAuth flow can use it.
 *
 * Capability gate: the entire flow is no-op'd to 501 on desktop where the
 * `oauth` capability is off.
 */
import { eq, lt } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { Elysia, t } from "elysia";
import { CapabilityDisabledError } from "@fieldbase/shared/capabilities";
import { capabilities } from "../config.ts";
import { getDb, isReady as dbReady } from "../db/index.ts";
import { oauthAuthCodes, oauthClients } from "../db/schema.ts";
import { validateMcpToken } from "../services/mcp-token.service.ts";

const AUTH_CODE_TTL_MS = 10 * 60_000;
const CLEANUP_INTERVAL_MS = 5 * 60_000;

// Periodically purge expired auth codes. The timer is a no-op when the table
// is empty; we still skip scheduling entirely on desktop (oauth capability off)
// and only start it when the DB is ready.
function schedulePurge(): void {
  const handle = setInterval(() => {
    if (!dbReady()) return;
    void getDb()
      .delete(oauthAuthCodes)
      .where(lt(oauthAuthCodes.expiresAt, new Date().toISOString()))
      .catch((err: unknown) => {
        console.error("[oauth] Failed to purge expired auth codes:", err);
      });
  }, CLEANUP_INTERVAL_MS);
  // Bun's Timer has unref() — don't block process exit on the cleanup interval.
  (handle as unknown as { unref?: () => void }).unref?.();
}
if (capabilities.oauth) schedulePurge();

function getBaseUrl(request: Request): string {
  return process.env["PUBLIC_URL"] ?? new URL(request.url).origin;
}

function base64url(buffer: ArrayBufferLike): string {
  return Buffer.from(buffer as ArrayBuffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function verifyCodeChallenge(verifier: string, challenge: string, method: string): boolean {
  if (method !== "S256") return false;
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(verifier);
  const digest = hasher.digest();
  return base64url(digest.buffer) === challenge;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function authorizePage(
  baseUrl: string,
  clientId: string,
  redirectUri: string,
  state: string,
  codeChallenge: string,
  codeChallengeMethod: string,
  error?: string
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Authorize – Fieldbase</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 32px; max-width: 420px; width: 100%; }
    h1 { font-size: 20px; font-weight: 600; margin-bottom: 4px; }
    .subtitle { color: #94a3b8; font-size: 14px; margin-bottom: 24px; }
    .client { background: #334155; border-radius: 8px; padding: 12px; margin-bottom: 20px; font-size: 13px; color: #cbd5e1; word-break: break-all; }
    label { display: block; font-size: 13px; font-weight: 500; color: #94a3b8; margin-bottom: 6px; }
    input[type="password"] { width: 100%; padding: 10px 12px; background: #0f172a; border: 1px solid #475569; border-radius: 8px; color: #e2e8f0; font-size: 14px; font-family: monospace; outline: none; }
    input:focus { border-color: #3b82f6; box-shadow: 0 0 0 2px rgba(59,130,246,0.3); }
    .actions { display: flex; gap: 12px; margin-top: 20px; }
    button { flex: 1; padding: 10px; border: none; border-radius: 8px; font-size: 14px; font-weight: 500; cursor: pointer; }
    .approve { background: #3b82f6; color: white; }
    .approve:hover { background: #2563eb; }
    .deny { background: #334155; color: #94a3b8; }
    .deny:hover { background: #475569; }
    .error { background: #7f1d1d; border: 1px solid #991b1b; color: #fecaca; padding: 10px; border-radius: 8px; font-size: 13px; margin-bottom: 16px; }
    .help { font-size: 12px; color: #64748b; margin-top: 16px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize Access</h1>
    <p class="subtitle">An application wants to access Fieldbase on your behalf.</p>
    <div class="client"><strong>Client:</strong> ${escapeHtml(clientId)}</div>
    ${error !== undefined ? `<div class="error">${escapeHtml(error)}</div>` : ""}
    <form method="POST" action="${baseUrl}/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
      <label for="mcp_token">Your MCP Token</label>
      <input type="password" id="mcp_token" name="mcp_token" placeholder="fb_..." required autocomplete="off" />
      <div class="actions">
        <button type="button" class="deny" onclick="window.close()">Deny</button>
        <button type="submit" class="approve">Authorize</button>
      </div>
    </form>
    <p class="help">Create an MCP token in Settings &rarr; MCP Integration</p>
  </div>
</body>
</html>`;
}

async function parseBody(request: Request): Promise<Record<string, string>> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(await request.text());
    const out: Record<string, string> = {};
    for (const [k, v] of params) out[k] = v;
    return out;
  }
  if (contentType.includes("application/json")) {
    return (await request.json()) as Record<string, string>;
  }
  try {
    const params = new URLSearchParams(await request.text());
    const out: Record<string, string> = {};
    for (const [k, v] of params) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

function requireOauth(): void {
  if (!capabilities.oauth) {
    throw new CapabilityDisabledError("oauth", { deployment: "desktop" });
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const oauthRoutes = new Elysia({ name: "oauth" })
  .get("/.well-known/oauth-protected-resource", ({ request }) => {
    const base = getBaseUrl(request);
    return {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ["header"],
    };
  })
  .get("/.well-known/oauth-protected-resource/mcp", ({ request }) => {
    const base = getBaseUrl(request);
    return {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ["header"],
    };
  })
  .get("/.well-known/oauth-authorization-server", ({ request }) => {
    const base = getBaseUrl(request);
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "client_credentials"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
      scopes_supported: ["mcp"],
    };
  })
  .post(
    "/oauth/register",
    async ({ body }) => {
      requireOauth();
      const redirectUris = body.redirect_uris;
      if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
        return jsonResponse(
          { error: "invalid_client_metadata", error_description: "redirect_uris required" },
          400
        );
      }
      const clientId = `client_${randomBytes(16).toString("hex")}`;
      const clientSecret = `secret_${randomBytes(32).toString("hex")}`;
      await getDb()
        .insert(oauthClients)
        .values({
          clientId,
          clientSecret,
          redirectUris,
          clientName: body.client_name ?? "Unknown Client",
        });
      return {
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uris: redirectUris,
        client_name: body.client_name ?? "Unknown Client",
        grant_types: ["authorization_code", "client_credentials"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_post",
      };
    },
    {
      body: t.Object({
        redirect_uris: t.Array(t.String()),
        client_name: t.Optional(t.String()),
      }),
    }
  )
  .get("/oauth/authorize", ({ query, set, request }) => {
    requireOauth();
    if (query.response_type !== "code") {
      set.status = 400;
      return "unsupported_response_type";
    }
    if (
      query.client_id === undefined ||
      query.client_id === "" ||
      query.redirect_uri === undefined ||
      query.redirect_uri === "" ||
      query.code_challenge === undefined ||
      query.code_challenge === ""
    ) {
      set.status = 400;
      return "Missing required parameters: client_id, redirect_uri, code_challenge";
    }
    set.headers["content-type"] = "text/html";
    return authorizePage(
      getBaseUrl(request),
      query.client_id,
      query.redirect_uri,
      query.state ?? "",
      query.code_challenge,
      query.code_challenge_method ?? "S256"
    );
  })
  .post("/oauth/authorize", async ({ request }) => {
    requireOauth();
    const body = await parseBody(request);
    const baseUrl = getBaseUrl(request);
    const {
      client_id,
      redirect_uri,
      state,
      code_challenge,
      code_challenge_method,
      mcp_token,
    } = body;

    if (
      mcp_token === undefined ||
      mcp_token === "" ||
      client_id === undefined ||
      client_id === "" ||
      redirect_uri === undefined ||
      redirect_uri === "" ||
      code_challenge === undefined ||
      code_challenge === ""
    ) {
      return new Response(
        authorizePage(
          baseUrl,
          client_id ?? "unknown",
          redirect_uri ?? "",
          state ?? "",
          code_challenge ?? "",
          code_challenge_method ?? "S256",
          "Missing required fields"
        ),
        { status: 400, headers: { "Content-Type": "text/html" } }
      );
    }

    const userId = await validateMcpToken(mcp_token);
    if (userId === null) {
      return new Response(
        authorizePage(
          baseUrl,
          client_id,
          redirect_uri,
          state ?? "",
          code_challenge,
          code_challenge_method ?? "S256",
          "Invalid or revoked MCP token. Please check and try again."
        ),
        { status: 400, headers: { "Content-Type": "text/html" } }
      );
    }

    const code = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString();
    await getDb()
      .insert(oauthAuthCodes)
      .values({
        code,
        clientId: client_id,
        mcpToken: mcp_token,
        codeChallenge: code_challenge,
        codeChallengeMethod: code_challenge_method ?? "S256",
        redirectUri: redirect_uri,
        expiresAt,
      });

    const url = new URL(redirect_uri);
    url.searchParams.set("code", code);
    if (state !== undefined && state !== "") url.searchParams.set("state", state);
    return new Response(null, { status: 302, headers: { Location: url.toString() } });
  })
  .post("/oauth/token", async ({ request }) => {
    requireOauth();
    const body = await parseBody(request);
    const { grant_type, code, code_verifier, client_id, client_secret, redirect_uri } = body;

    if (grant_type === "client_credentials") {
      if (client_secret === undefined || client_secret === "") {
        return jsonResponse(
          { error: "invalid_request", error_description: "client_secret required" },
          400
        );
      }
      const userId = await validateMcpToken(client_secret);
      if (userId === null) {
        return jsonResponse(
          { error: "invalid_client", error_description: "Invalid client_secret (MCP token)" },
          401
        );
      }
      return jsonResponse({
        access_token: client_secret,
        token_type: "Bearer",
        scope: "mcp",
      });
    }

    if (grant_type !== "authorization_code") {
      return jsonResponse({ error: "unsupported_grant_type" }, 400);
    }

    if (
      code === undefined ||
      code === "" ||
      code_verifier === undefined ||
      code_verifier === "" ||
      client_id === undefined ||
      client_id === ""
    ) {
      return jsonResponse(
        {
          error: "invalid_request",
          error_description: "Missing code, code_verifier, or client_id",
        },
        400
      );
    }

    // Fetch + delete atomically (single use).
    const deleted = await getDb()
      .delete(oauthAuthCodes)
      .where(eq(oauthAuthCodes.code, code))
      .returning();
    const authCode = deleted[0];
    if (authCode === undefined) {
      return jsonResponse(
        { error: "invalid_grant", error_description: "Invalid or expired authorization code" },
        400
      );
    }
    if (new Date(authCode.expiresAt).getTime() < Date.now()) {
      return jsonResponse(
        { error: "invalid_grant", error_description: "Authorization code expired" },
        400
      );
    }
    if (authCode.clientId !== client_id) {
      return jsonResponse(
        { error: "invalid_grant", error_description: "Client ID mismatch" },
        400
      );
    }
    if (
      redirect_uri !== undefined &&
      redirect_uri !== "" &&
      authCode.redirectUri !== redirect_uri
    ) {
      return jsonResponse(
        { error: "invalid_grant", error_description: "Redirect URI mismatch" },
        400
      );
    }
    if (
      !verifyCodeChallenge(code_verifier, authCode.codeChallenge, authCode.codeChallengeMethod)
    ) {
      return jsonResponse(
        { error: "invalid_grant", error_description: "PKCE verification failed" },
        400
      );
    }

    return jsonResponse({
      access_token: authCode.mcpToken,
      token_type: "Bearer",
      scope: "mcp",
    });
  });

