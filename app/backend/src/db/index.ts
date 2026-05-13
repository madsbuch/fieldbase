/**
 * Database factory.
 *
 * Lifecycle states:
 *   1. "unconfigured" — no connection string from env or config file.
 *      Routes that need a DB return 503; /api/setup is live.
 *   2. "configured-error" — connection string set but the connect failed.
 *   3. "ready" — `getDb()` returns a usable Drizzle instance.
 *
 * Typing strategy:
 *   The runtime DB is either a PostgresJsDatabase or a BunSQLiteDatabase, but
 *   we expose a single `FieldbaseDb` (= PG-typed) to consumers. The two
 *   dialects' query-builder APIs are structurally compatible for the operations
 *   the rest of the codebase uses (.select, .insert, .update, .delete, .query)
 *   so we treat them uniformly. Dialect-specific methods (`.execute` on PG,
 *   `.all`/`.run` on SQLite) go through the typed helpers below
 *   (`getPgDb` / `getSqliteDb`), which assert at runtime that the active dialect
 *   matches.
 *
 *   This trade-off costs us compile-time enforcement of "don't call .execute on
 *   SQLite". In return, services that don't care about dialect can be written
 *   once. The strict-typed escape hatches are intentional and few.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { dirname, isAbsolute, resolve } from "node:path";
import { configFilePath, resolveDatabaseConfig, type DatabaseConfig } from "../config.ts";
import * as pgSchema from "./schema.pg.ts";
import * as sqliteSchema from "./schema.sqlite.ts";

/** Public-facing type. The runtime instance might actually be SQLite — see file doc. */
export type FieldbaseDb = PostgresJsDatabase<typeof pgSchema>;
export type FieldbasePgDb = PostgresJsDatabase<typeof pgSchema>;
export type FieldbaseSqliteDb = BunSQLiteDatabase<typeof sqliteSchema>;

export type DbState =
  | { kind: "unconfigured" }
  | { kind: "configured-error"; error: string; database: DatabaseConfig }
  | { kind: "ready"; db: FieldbaseDb; database: DatabaseConfig };

let _state: DbState = { kind: "unconfigured" };
let _close: (() => Promise<void> | void) | null = null;

export async function initDb(): Promise<DbState> {
  const cfg = resolveDatabaseConfig();
  if (cfg === null) {
    _state = { kind: "unconfigured" };
    console.log("[db] no connection configured — booting in setup mode");
    return _state;
  }
  try {
    const { db, close } = await connect(cfg);
    _close = close;
    _state = { kind: "ready", db, database: cfg };
    console.log(`[db] connected (${cfg.dialect})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    _state = { kind: "configured-error", error: msg, database: cfg };
    console.error(`[db] connection failed (${cfg.dialect}):`, msg);
  }
  return _state;
}

async function connect(
  cfg: DatabaseConfig
): Promise<{ db: FieldbaseDb; close: () => Promise<void> | void }> {
  if (cfg.dialect === "postgres") {
    const { default: postgres } = await import("postgres");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const conn = postgres(cfg.url, { max: 10, idle_timeout: 20, connect_timeout: 10 });
    // Force a round-trip so a bad URL fails fast.
    await conn`select 1`;
    const db = drizzle(conn, { schema: pgSchema });
    return { db, close: () => conn.end({ timeout: 5 }) };
  }
  const path = resolveSqlitePath(cfg.url);
  const { Database } = await import("bun:sqlite");
  const { drizzle } = await import("drizzle-orm/bun-sqlite");
  const sqlite = new Database(path, { create: true });
  sqlite.exec("PRAGMA journal_mode = WAL");
  sqlite.exec("PRAGMA foreign_keys = ON");
  await tryLoadSqliteVec(sqlite);
  const db = drizzle(sqlite, { schema: sqliteSchema });
  // See file doc for the unified-type rationale.
  return { db: db as unknown as FieldbaseDb, close: () => sqlite.close() };
}

export function getState(): DbState {
  return _state;
}

export function isReady(): boolean {
  return _state.kind === "ready";
}

export function getDb(): FieldbaseDb {
  if (_state.kind !== "ready") throw new DbNotReadyError(_state);
  return _state.db;
}

/** Strict accessor for PG-only call paths. Throws when running on SQLite. */
export function getPgDb(): FieldbasePgDb {
  const state = _state;
  if (state.kind !== "ready") throw new DbNotReadyError(state);
  if (state.database.dialect !== "postgres") {
    throw new Error("getPgDb() called while active dialect is sqlite");
  }
  return state.db;
}

/** Strict accessor for SQLite-only call paths. Throws when running on Postgres. */
export function getSqliteDb(): FieldbaseSqliteDb {
  const state = _state;
  if (state.kind !== "ready") throw new DbNotReadyError(state);
  if (state.database.dialect !== "sqlite") {
    throw new Error("getSqliteDb() called while active dialect is postgres");
  }
  return state.db as unknown as FieldbaseSqliteDb;
}

/**
 * Try to connect with a candidate config without persisting it. The test path
 * deliberately skips the sqlite-vec load step — it's an optional accelerator
 * for vector search and its native binding can crash the runtime on some
 * platforms, which would surface to the UI as a generic fetch failure. We
 * verify the database itself opens; vector loading happens (with fallback) on
 * the real boot path.
 */
export async function testConnection(
  cfg: DatabaseConfig
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if (cfg.dialect === "postgres") {
      const { default: postgres } = await import("postgres");
      const conn = postgres(cfg.url, { max: 1, idle_timeout: 5, connect_timeout: 10 });
      try {
        await conn`select 1`;
      } finally {
        await conn.end({ timeout: 5 });
      }
      return { ok: true };
    }
    const path = resolveSqlitePath(cfg.url);
    const { Database } = await import("bun:sqlite");
    const sqlite = new Database(path, { create: true });
    try {
      sqlite.exec("SELECT 1");
    } finally {
      sqlite.close();
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function closeDb(): Promise<void> {
  if (_close !== null) await _close();
  _close = null;
  _state = { kind: "unconfigured" };
}

/**
 * Translate the user-supplied SQLite URL into an absolute filesystem path.
 *
 *   - Empty / undefined: drop a `fieldbase.sqlite` next to the config file
 *     (which Tauri parks in the app-data dir). Last-resort fallback: cwd.
 *   - `:memory:`: keep as-is — bun:sqlite recognizes the literal.
 *   - Relative path: resolve against the config dir, NOT the sidecar's cwd,
 *     so the database lives near everything else for that install.
 *   - Absolute path: pass through.
 */
function resolveSqlitePath(url: string): string {
  if (url === ":memory:") return url;
  const configDir = (() => {
    try {
      return dirname(resolve(configFilePath()));
    } catch {
      return process.cwd();
    }
  })();
  if (url === "") return resolve(configDir, "fieldbase.sqlite");
  if (isAbsolute(url)) return url;
  return resolve(configDir, url);
}

/**
 * Opportunistically load sqlite-vec — strictly best-effort. If the native
 * binding fails to load (common in `bun build --compile` outputs where the
 * `.node` file isn't reliably embedded), or if the load helper aborts at the
 * C level, we eat the error and let the JS-cosine fallback in vector-store
 * handle similarity search.
 *
 * Set `FIELDBASE_DISABLE_SQLITE_VEC=1` to skip the load attempt entirely —
 * useful on platforms where the dynamic import itself segfaults.
 */
async function tryLoadSqliteVec(sqlite: unknown): Promise<void> {
  if (process.env["FIELDBASE_DISABLE_SQLITE_VEC"] === "1") {
    console.log("[db] sqlite-vec disabled via FIELDBASE_DISABLE_SQLITE_VEC=1");
    return;
  }
  try {
    type SqliteVecModule = { load: (db: unknown) => void };
    const vec = (await import("sqlite-vec")) as unknown as SqliteVecModule;
    vec.load(sqlite);
    console.log("[db] sqlite-vec loaded");
  } catch (err) {
    console.warn(
      "[db] sqlite-vec unavailable — vector search falls back to JS:",
      err instanceof Error ? err.message : err
    );
  }
}

export class DbNotReadyError extends Error {
  readonly state: DbState;
  constructor(state: DbState) {
    super(
      state.kind === "unconfigured"
        ? "Database is not configured. Complete setup at /api/setup before using this endpoint."
        : `Database connection failed: ${state.kind === "configured-error" ? state.error : "unknown"}`
    );
    this.name = "DbNotReadyError";
    this.state = state;
  }
}
