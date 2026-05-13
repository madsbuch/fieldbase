/**
 * Fieldbase backend entry.
 *
 * Boot order:
 *   1. Resolve config (env vars > config file > nothing).
 *   2. Try to connect to the DB. If it fails or no config exists, the server
 *      still boots — only `/health`, `/api/capabilities`, `/api/setup/*`, and
 *      `/api/migrations/*` are served. Everything else returns 503 with a
 *      pointer to /api/setup.
 *   3. Migrations never run implicitly. The user invokes /api/migrations/run.
 *
 * Reconfiguring the DB from the UI writes the config file and triggers a
 * clean process.exit(0) so the Tauri shell (or `docker compose restart`) can
 * relaunch with the new config picked up at boot.
 */
import { Elysia } from "elysia";
import { mode, capabilities, config, resolveStorageConfig } from "./src/config.ts";
import { initDb, isReady, getState, DbNotReadyError } from "./src/db/index.ts";
import { authPlugin } from "./src/auth.ts";

import { healthRoutes } from "./src/routes/health.ts";
import { capabilityRoutes } from "./src/routes/capabilities.ts";
import { setupRoutes } from "./src/routes/setup.ts";
import { migrationRoutes } from "./src/routes/migrations.ts";
import { dataRoutes } from "./src/routes/data.ts";
import { changeRequestRoutes } from "./src/routes/change-requests.ts";
import { schemaRoutes } from "./src/routes/schema.ts";
import { viewRoutes } from "./src/routes/views.ts";
import { codebookRoutes } from "./src/routes/codebook.ts";
import { evidenceRoutes } from "./src/routes/evidence.ts";
import { gateRoutes } from "./src/routes/gates.ts";
import { codingRuleRoutes } from "./src/routes/coding-rules.ts";
import { qualityAssessmentRoutes } from "./src/routes/quality-assessments.ts";
import { enrichmentRoutes } from "./src/routes/enrichment.ts";
import { agenticLoopRoutes } from "./src/routes/agentic-loops.ts";
import { userRoutes } from "./src/routes/users.ts";
import { workspaceSettingsRoutes } from "./src/routes/workspace-settings.ts";
import { storageSettingsRoutes } from "./src/routes/storage-settings.ts";
import { preferencesRoutes } from "./src/routes/preferences.ts";
import { optionRoutes } from "./src/routes/options.ts";
import { entityMetaRoutes } from "./src/routes/entity-meta.ts";
import { agentRoutes } from "./src/routes/agent.ts";
import { chatRoutes } from "./src/routes/chat.ts";
import { mcpTokenRoutes } from "./src/routes/mcp-tokens.ts";
import { oauthRoutes } from "./src/routes/oauth.ts";
import { tokenProviderRoutes } from "./src/routes/token-providers.ts";
import { mcpHttpRoutes } from "./src/mcp/server.ts";
import { tryServeStatic } from "./src/static.ts";
import { cleanupZombieRuns } from "./src/services/agentic-loop.service.ts";

const port = Number(process.env.PORT ?? 3000);

await initDb();

// Mark any runs left "running" by a previous process as errored so the UI
// doesn't show ghost activity. Best-effort — if the DB isn't ready, skip it.
if (isReady()) {
  try { await cleanupZombieRuns(); } catch (e) {
    console.warn("[agentic-loop] zombie cleanup skipped:", (e as Error).message);
  }
}

const corsHeaders = {
  "Access-Control-Allow-Origin": process.env["CORS_ORIGIN"] ?? "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  // Cache the preflight result for 10 minutes. Without this, the Tauri webview
  // does a full OPTIONS round-trip per actual request — that pair of TCP
  // round-trips per fetch shows up as the UI feeling sluggish.
  "Access-Control-Max-Age": "600",
};

/**
 * Block routes that need the DB when it isn't connected, with a friendly hint.
 * Mounted on the data-bearing path prefixes (everything except setup/migrations
 * /health/capabilities/oauth-metadata).
 */
// `{ as: "global" }` makes the hook apply to every subsequently-registered
// route across the parent app, not just routes attached to this plugin
// instance (the default "local" scope wouldn't catch anything because we
// don't register routes here).
const requiresDb = new Elysia({ name: "requires-db" }).onBeforeHandle(
  { as: "global" },
  ({ request, set }) => {
    if (isReady()) return;
    const url = new URL(request.url).pathname;
    if (
      url.startsWith("/api/setup") ||
      url.startsWith("/api/migrations") ||
      url.startsWith("/api/capabilities") ||
      url === "/health" ||
      url.startsWith("/.well-known/") ||
      url.startsWith("/oauth/")
    ) {
      return;
    }
    set.status = 503;
    return {
      error: "Database not ready",
      hint: "Complete setup at /api/setup before using this endpoint.",
      state: getState().kind,
    };
  }
);

const app = new Elysia()
  .onError(({ error, set }) => {
    const msg = error instanceof Error ? error.message : "Unknown error";
    if (msg === "Unauthorized" || msg === "Invalid token") {
      set.status = 401;
      return { error: "Unauthorized" };
    }
    if (msg.startsWith("Forbidden")) {
      set.status = 403;
      return { error: msg };
    }
    if ((error as { name?: string }).name === "CapabilityDisabledError") {
      set.status = 501;
      return { error: msg };
    }
    if (error instanceof DbNotReadyError) {
      set.status = 503;
      return { error: msg, state: error.state.kind };
    }
    console.error("[error]", error);
    set.status = 500;
    return { error: msg };
  })
  // Always-on routes — these work even when the DB isn't connected.
  .use(healthRoutes)
  .use(capabilityRoutes)
  .use(setupRoutes)
  .use(storageSettingsRoutes)
  .use(oauthRoutes)
  // Everything below requires the DB.
  .use(requiresDb)
  .use(migrationRoutes)
  .use(authPlugin)
  .use(dataRoutes)
  .use(changeRequestRoutes)
  .use(schemaRoutes)
  .use(viewRoutes)
  .use(codebookRoutes)
  .use(evidenceRoutes)
  .use(gateRoutes)
  .use(codingRuleRoutes)
  .use(qualityAssessmentRoutes)
  .use(enrichmentRoutes)
  .use(agenticLoopRoutes)
  .use(userRoutes)
  .use(workspaceSettingsRoutes)
  .use(preferencesRoutes)
  .use(optionRoutes)
  .use(entityMetaRoutes)
  .use(agentRoutes)
  .use(chatRoutes)
  .use(mcpTokenRoutes)
  .use(tokenProviderRoutes)
  .use(mcpHttpRoutes);

// Toggle with FIELDBASE_LOG_REQUESTS=1. Logs `method path → status (Nms)` per
// request, with bracketed `[slow]` markers for anything > 250ms. Cheap enough
// to leave on by default in dev to surface accidental slowness early.
const logRequests = process.env["FIELDBASE_LOG_REQUESTS"] !== "0";

Bun.serve({
  port,
  hostname: mode.deployment === "desktop" ? "127.0.0.1" : "0.0.0.0",
  async fetch(request) {
    const start = performance.now();
    if (request.method === "OPTIONS") {
      // CORS preflight — return without touching Elysia so the response is fast.
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    const url = new URL(request.url);
    const response = await app.handle(request);
    let final = response;
    if (response.status === 404 && request.method === "GET") {
      const staticResponse = await tryServeStatic(url.pathname);
      if (staticResponse !== null) {
        for (const [k, v] of Object.entries(corsHeaders)) staticResponse.headers.set(k, v);
        final = staticResponse;
      }
    }
    for (const [k, v] of Object.entries(corsHeaders)) final.headers.set(k, v);
    if (logRequests) {
      const elapsed = Math.round(performance.now() - start);
      const tag = elapsed > 250 ? "[slow] " : "";
      console.log(`${tag}${request.method} ${url.pathname} → ${final.status} (${elapsed}ms)`);
    }
    return final;
  },
});

const stateLabel =
  getState().kind === "ready"
    ? `db=${(getState() as { kind: "ready"; database: { dialect: string } }).database.dialect}`
    : `db=${getState().kind}`;
console.log(
  `[fieldbase] ${mode.deployment} on http://127.0.0.1:${port} ` +
    `(auth=${config.auth.mode}, storage=${resolveStorageConfig().backend}, ${stateLabel})`
);
console.log(
  `[fieldbase] capabilities: ${Object.entries(capabilities)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .join(", ")}`
);
