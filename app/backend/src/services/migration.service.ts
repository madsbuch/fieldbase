/**
 * Migrations — explicit, never run on startup. The Drizzle migrator applies
 * pending files from the dialect-appropriate directory; status compares the
 * files on disk against the `__drizzle_migrations` table.
 *
 * Run from:
 *   - CLI:  `bun src/db/migrate.ts`
 *   - HTTP: `POST /api/migrations/run`  (gated behind admin role on web)
 */
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { getPgDb, getSqliteDb, getState } from "../db/index.ts";
import { resolveDatabaseConfig, type DatabaseConfig } from "../config.ts";

const MIGRATION_DIRS: Record<"postgres" | "sqlite", string> = {
  postgres: "./drizzle/pg",
  sqlite: "./drizzle/sqlite",
};

export interface MigrationStatus {
  dialect: "postgres" | "sqlite";
  migrationsDir: string;
  dirExists: boolean;
  appliedCount: number;
  pendingFiles: string[];
  appliedFiles: string[];
}

export async function getMigrationStatus(): Promise<MigrationStatus> {
  const state = getState();
  if (state.kind !== "ready") {
    throw new Error("Cannot check migrations: database not connected");
  }
  const dialect = state.database.dialect;
  const dir = resolveMigrationsDir(dialect);
  const files = await listMigrationFiles(dir);
  const applied = await listAppliedMigrationsFromActiveDb();
  // Drizzle records the sha256 of each SQL file's content in
  // __drizzle_migrations.hash — not the filename. Join on that, otherwise
  // applied files appear "pending" forever.
  const appliedHashes = new Set(applied);
  const fileHashes = await Promise.all(
    files.map(async (f) => ({ file: f, hash: await sha256OfFile(join(dir, f)) }))
  );
  return {
    dialect,
    migrationsDir: dir,
    dirExists: existsSync(dir),
    appliedCount: applied.length,
    appliedFiles: fileHashes.filter((x) => appliedHashes.has(x.hash)).map((x) => x.file),
    pendingFiles: fileHashes.filter((x) => !appliedHashes.has(x.hash)).map((x) => x.file),
  };
}

async function sha256OfFile(path: string): Promise<string> {
  const content = await readFile(path);
  return createHash("sha256").update(content).digest("hex");
}

export interface RunMigrationsResult {
  appliedNow: string[];
  /** Hashes recorded in __drizzle_migrations after the run. Used to verify. */
  drizzleMigrationsHashes: string[];
  /** Non-internal table names visible in the active DB after the run. */
  schemaTables: string[];
}

interface RunDiagnostic {
  drizzleMigrationsHashes: string[];
  schemaTables: string[];
}

function collectDiagnostic(target: DatabaseConfig): RunDiagnostic {
  if (target.dialect !== "sqlite") {
    return { drizzleMigrationsHashes: [], schemaTables: [] };
  }
  if (getState().kind !== "ready") {
    return { drizzleMigrationsHashes: [], schemaTables: [] };
  }
  const db = getSqliteDb();
  let hashes: string[] = [];
  try {
    const rows = db.all<{ hash: string }>(
      sql`SELECT hash FROM __drizzle_migrations ORDER BY id`
    );
    hashes = rows.map((r) => r.hash);
  } catch (err) {
    console.warn(
      `[migrations] could not read __drizzle_migrations: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  let tables: string[] = [];
  try {
    const rows = db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '__drizzle_migrations' ORDER BY name`
    );
    tables = rows.map((r) => r.name);
  } catch (err) {
    console.warn(
      `[migrations] could not list sqlite_master: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return { drizzleMigrationsHashes: hashes, schemaTables: tables };
}

export async function runMigrations(cfg?: DatabaseConfig): Promise<RunMigrationsResult> {
  const target = cfg ?? resolveDatabaseConfig();
  if (target === null) throw new Error("No database configured");

  const before = getState().kind === "ready" ? await listAppliedMigrationsFromActiveDb() : [];
  const beforeSet = new Set(before);

  const dir = resolveMigrationsDir(target.dialect);
  if (!existsSync(dir)) {
    throw new Error(
      `Migration directory ${dir} does not exist. Run \`bun run db:generate:${target.dialect === "postgres" ? "pg" : "sqlite"}\` first.`
    );
  }

  console.log(`[migrations] running ${target.dialect} migrations from ${dir}`);

  if (target.dialect === "postgres") {
    const { default: postgres } = await import("postgres");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    const conn = postgres(target.url, { max: 1 });
    try {
      await migrate(drizzle(conn), { migrationsFolder: dir });
    } finally {
      await conn.end({ timeout: 5 });
    }
  } else {
    const { migrate } = await import("drizzle-orm/bun-sqlite/migrator");
    if (getState().kind === "ready") {
      // Reuse the live connection. A separate `new Database(path)` works in
      // theory under WAL but in practice the second handle saw stale results
      // when we polled __drizzle_migrations afterwards, even though the
      // migrator had committed. Running through the main connection sidesteps
      // any cross-handle visibility / locking concerns.
      migrate(getSqliteDb(), { migrationsFolder: dir });
    } else {
      const { Database } = await import("bun:sqlite");
      const { drizzle } = await import("drizzle-orm/bun-sqlite");
      const sqlite = new Database(
        target.url === "" ? "./fieldbase.sqlite" : target.url,
        { create: true }
      );
      try {
        sqlite.exec("PRAGMA journal_mode = WAL");
        migrate(drizzle(sqlite), { migrationsFolder: dir });
      } finally {
        sqlite.close();
      }
    }
  }

  console.log(`[migrations] ${target.dialect} migrate() returned without error`);

  // Post-apply diagnostics. We saw a failure mode where migrate() returned
  // cleanly, the SQL really did run, but the reporting layer couldn't see
  // __drizzle_migrations because of a dialect-dispatch bug. Surface raw
  // evidence in the response so a future failure is obvious from the UI.
  const diagnostic = collectDiagnostic(target);
  console.log(`[migrations] post-apply: ${JSON.stringify(diagnostic)}`);

  // Re-list applied so we can report which ones were applied right now.
  // The DB instance may have been a one-shot connection above; for the report
  // we open a fresh one or use the existing app DB if available.
  const after = getState().kind === "ready" ? await listAppliedMigrationsFromActiveDb() : await listAppliedMigrationsViaOneShot(target);
  return {
    appliedNow: after.filter((m) => !beforeSet.has(m)),
    drizzleMigrationsHashes: diagnostic.drizzleMigrationsHashes,
    schemaTables: diagnostic.schemaTables,
  };
}

function resolveMigrationsDir(dialect: "postgres" | "sqlite"): string {
  return process.env[`FIELDBASE_MIGRATIONS_DIR_${dialect.toUpperCase()}`] ?? MIGRATION_DIRS[dialect];
}

async function listMigrationFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir);
  return entries.filter((f) => f.endsWith(".sql")).sort();
}

/**
 * Drizzle's bookkeeping table is `__drizzle_migrations`. The schema differs
 * slightly between dialects but both have a `hash` column we use as the
 * applied-migration identifier (it's the file's name plus content hash).
 *
 * If the table doesn't exist yet (i.e. no migrations have ever run), we
 * return an empty list rather than erroring.
 *
 * Dialect dispatch matters: `BunSQLiteDatabase` doesn't have `.execute()` —
 * an earlier version of this helper accepted a unified `FieldbaseDb` and
 * called `.execute()` unconditionally, which threw on sqlite, hit the catch,
 * and returned `[]` even when migrations had successfully applied. That made
 * the migrations page report 0 applied / 1 pending forever.
 */
async function listAppliedMigrationsFromActiveDb(): Promise<string[]> {
  const state = getState();
  if (state.kind !== "ready") return [];
  try {
    if (state.database.dialect === "postgres") {
      const result = await getPgDb().execute(
        sql`SELECT hash FROM __drizzle_migrations ORDER BY id`
      );
      const rows = Array.isArray(result)
        ? (result as unknown as { hash: string }[])
        : ((result as { rows?: { hash: string }[] }).rows ?? []);
      return rows.map((r) => r.hash);
    }
    const rows = getSqliteDb().all<{ hash: string }>(
      sql`SELECT hash FROM __drizzle_migrations ORDER BY id`
    );
    return rows.map((r) => r.hash);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Pre-migration boots throw "no such table: __drizzle_migrations" — that's
    // expected and we silently return []. Anything else suggests a wiring bug
    // (wrong .execute call on sqlite, etc.) and should be visible in the logs.
    if (!/no such table|does not exist/i.test(msg)) {
      console.warn(`[migrations] listApplied failed: ${msg}`);
    }
    return [];
  }
}

async function listAppliedMigrationsViaOneShot(cfg: DatabaseConfig): Promise<string[]> {
  if (cfg.dialect === "postgres") {
    const { default: postgres } = await import("postgres");
    const conn = postgres(cfg.url, { max: 1 });
    try {
      const rows = (await conn`SELECT hash FROM __drizzle_migrations ORDER BY id`) as unknown as { hash: string }[];
      return rows.map((r) => r.hash);
    } catch {
      return [];
    } finally {
      await conn.end({ timeout: 5 });
    }
  }
  const { Database } = await import("bun:sqlite");
  const sqlite = new Database(cfg.url === "" ? "./fieldbase.sqlite" : cfg.url, { create: false });
  try {
    const rows = sqlite.query("SELECT hash FROM __drizzle_migrations ORDER BY id").all() as { hash: string }[];
    return rows.map((r) => r.hash);
  } catch {
    return [];
  } finally {
    sqlite.close();
  }
}

// Keep dirname imported for future relative-path resolution.
void dirname;
void join;
