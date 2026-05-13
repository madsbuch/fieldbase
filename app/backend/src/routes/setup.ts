/**
 * Setup endpoints — always live, even before the database is configured.
 *
 *   GET  /api/setup          → state + (if configured) database info
 *   POST /api/setup/test     → try a candidate connection string
 *   POST /api/setup/configure → persist, validate, and request a process restart
 */
import { Elysia, t } from "elysia";
import {
  configureConnection,
  getSetupState,
  testCandidate,
} from "../services/setup.service.ts";
import { getMigrationStatus } from "../services/migration.service.ts";
import { isReady } from "../db/index.ts";

async function computeNeedsMigrations(): Promise<boolean | "unknown"> {
  if (!isReady()) return "unknown";
  try {
    const status = await getMigrationStatus();
    return status.pendingFiles.length > 0;
  } catch {
    return "unknown";
  }
}

export const setupRoutes = new Elysia({ prefix: "/api/setup" })
  .get("/", async () => {
    const needs = await computeNeedsMigrations();
    return getSetupState(needs);
  })
  .post(
    "/test",
    async ({ body }) => testCandidate(body.connectionString),
    { body: t.Object({ connectionString: t.String() }) }
  )
  .post(
    "/configure",
    async ({ body }) => {
      const result = await configureConnection(body.connectionString);
      // Schedule a process exit so the Tauri shell respawns the sidecar (or
      // docker restarts the container if configured to). In web/docker
      // production deployments env vars take precedence, so this flow is
      // primarily a desktop concern.
      if (result.restartRequired) {
        setTimeout(() => {
          console.log("[setup] exiting to apply new database configuration");
          process.exit(0);
        }, 200);
      }
      return result;
    },
    { body: t.Object({ connectionString: t.String() }) }
  );
