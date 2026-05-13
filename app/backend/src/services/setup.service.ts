/**
 * Setup flow — the API surface a freshly-launched backend exposes when no
 * database connection is configured yet.
 *
 *   GET  /api/setup           — current state
 *   POST /api/setup/test      — try a candidate connection string (no persist)
 *   POST /api/setup/configure — persist + schedule process exit so the shell
 *                               (or `docker restart`) re-launches with the new
 *                               config picked up at startup
 *
 * Why exit-and-respawn instead of hot-swapping the db handle: the Drizzle
 * schema module reads the dialect at module-load time so every service can do
 * `import { changeRequests } from "../db/schema"`. Late-binding it through a
 * Proxy works but is fragile (Drizzle calls many methods on table refs).
 * Exit-and-respawn keeps the type model honest.
 */
import {
  configFilePath,
  parseConnectionString,
  resolveDatabaseConfig,
  writeConfigFile,
  type DatabaseConfig,
} from "../config.ts";
import { getState, isReady, testConnection } from "../db/index.ts";
import { existsSync } from "node:fs";
import { activeDialect } from "../db/schema.ts";

export type SetupState =
  | { kind: "unconfigured"; configPath: string; activeDialect: "postgres" | "sqlite" }
  | {
      kind: "configured-error";
      error: string;
      database: PublicDatabaseConfig;
      configPath: string;
    }
  | {
      kind: "configured";
      database: PublicDatabaseConfig;
      configPath: string;
      needsMigrations: boolean | "unknown";
    };

/** Database config with any embedded credentials stripped before returning to clients. */
export interface PublicDatabaseConfig {
  dialect: "postgres" | "sqlite";
  url: string;
  source: "env" | "file";
}

export function getSetupState(needsMigrations: boolean | "unknown"): SetupState {
  const state = getState();
  const cfg = resolveDatabaseConfig();
  const configPath = configFilePath();

  if (state.kind === "unconfigured") {
    return { kind: "unconfigured", configPath, activeDialect };
  }
  if (state.kind === "configured-error") {
    return {
      kind: "configured-error",
      error: state.error,
      database: redact(state.database, cfg !== null && fromEnv()),
      configPath,
    };
  }
  return {
    kind: "configured",
    database: redact(state.database, fromEnv()),
    configPath,
    needsMigrations,
  };
}

function fromEnv(): boolean {
  return (
    process.env.FIELDBASE_DATABASE_URL !== undefined ||
    process.env.DATABASE_URL !== undefined ||
    process.env.SQLITE_PATH !== undefined
  );
}

function redact(cfg: DatabaseConfig, fromEnvSource: boolean): PublicDatabaseConfig {
  if (cfg.dialect === "postgres") {
    // postgres://user:password@host/db → postgres://user:***@host/db
    const safe = cfg.url.replace(/(:\/\/[^:@/]+:)([^@/]+)(@)/i, "$1***$3");
    return { dialect: "postgres", url: safe, source: fromEnvSource ? "env" : "file" };
  }
  return { dialect: "sqlite", url: cfg.url, source: fromEnvSource ? "env" : "file" };
}

export async function testCandidate(input: string): Promise<{ ok: true; dialect: "postgres" | "sqlite" } | { ok: false; error: string }> {
  let cfg: DatabaseConfig;
  try {
    cfg = parseConnectionString(input);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const result = await testConnection(cfg);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, dialect: cfg.dialect };
}

/**
 * Persist a candidate connection to the config file. Returns the new state
 * shape immediately, but the process will exit shortly after so the next
 * launch picks up the new dialect (see file-level doc).
 */
export async function configureConnection(input: string): Promise<{
  ok: true;
  dialect: "postgres" | "sqlite";
  configPath: string;
  restartRequired: boolean;
}> {
  const cfg = parseConnectionString(input);
  const test = await testConnection(cfg);
  if (!test.ok) throw new Error(`Connection failed: ${test.error}`);

  writeConfigFile({ database: cfg });

  // Always restart when reconfiguring at runtime. Even a same-dialect switch
  // (e.g. sqlite:A → sqlite:B for a different research project) needs a
  // respawn — the open Drizzle handle is still bound to the previous file.
  // The Tauri shell respawns automatically; web/docker users typically set
  // env vars and don't hit this flow.
  const restartRequired = true;
  return {
    ok: true,
    dialect: cfg.dialect,
    configPath: configFilePath(),
    restartRequired,
  };
}

/** Whether the config file even exists yet. */
export function hasConfigFile(): boolean {
  return existsSync(configFilePath());
}
