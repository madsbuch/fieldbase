/**
 * SQL "views" — saved queries the user can re-run and export. Stored as native
 * database views in their own schema (PG) or as `v_`-prefixed CREATE VIEW
 * statements in SQLite (no per-database schema namespace there).
 *
 * For safety, the SQL is validated against a small allowlist before CREATE:
 *   - Must start with SELECT (or WITH … SELECT)
 *   - Must not contain semicolons (defense in depth — no multi-statement)
 */
import { sql } from "drizzle-orm";
import { config } from "../config.ts";
import { activeDialect } from "../db/schema.ts";
import { getPgDb, getSqliteDb } from "../db/index.ts";
import { execRaw } from "../db/raw.ts";

const VIEW_PREFIX = "v_";

export function validateViewSql(viewSql: string): void {
  const trimmed = viewSql.trim();
  const upper = trimmed.toUpperCase();
  if (!upper.startsWith("SELECT") && !upper.startsWith("WITH")) {
    throw new Error("View SQL must start with SELECT or WITH ... SELECT");
  }
  if (trimmed.includes(";")) {
    throw new Error("View SQL must not contain semicolons");
  }
}

function qualifiedView(name: string): string {
  if (activeDialect === "postgres") return `"${config.schemas.viewsSchema}"."${name}"`;
  return `"${VIEW_PREFIX}${name}"`;
}

export async function createView(name: string, viewSql: string): Promise<void> {
  validateViewSql(viewSql);
  await ensureViewsSchema();
  await execRaw(`CREATE VIEW ${qualifiedView(name)} AS ${viewSql}`, []);
}

export async function dropView(name: string): Promise<void> {
  await execRaw(`DROP VIEW IF EXISTS ${qualifiedView(name)}`, []);
}

export async function listViews(): Promise<{ name: string }[]> {
  if (activeDialect === "postgres") {
    const result = await getPgDb().execute(sql`
      SELECT table_name FROM information_schema.views
      WHERE table_schema = ${config.schemas.viewsSchema}
      ORDER BY table_name
    `);
    const rows = Array.isArray(result)
      ? (result as unknown as { table_name: string }[])
      : ((result as { rows?: { table_name: string }[] }).rows ?? []);
    return rows.map((r) => ({ name: r.table_name }));
  }
  const rows = getSqliteDb().all<{ name: string }>(sql`
    SELECT name FROM sqlite_master WHERE type='view' AND name LIKE ${`${VIEW_PREFIX}%`}
    ORDER BY name
  `);
  return rows.map((r) => ({ name: r.name.slice(VIEW_PREFIX.length) }));
}

export async function queryView(
  name: string,
  page: number,
  pageSize: number
): Promise<{ data: Record<string, unknown>[]; totalCount: number }> {
  const offset = (page - 1) * pageSize;
  const data = await execRaw(
    `SELECT * FROM ${qualifiedView(name)} LIMIT ${pageSize} OFFSET ${offset}`,
    []
  );
  const countRows = await execRaw<{ count: number | string }>(
    `SELECT COUNT(*) as count FROM ${qualifiedView(name)}`,
    []
  );
  return { data, totalCount: Number(countRows[0]?.count ?? 0) };
}

async function ensureViewsSchema(): Promise<void> {
  if (activeDialect !== "postgres") return;
  await execRaw(`CREATE SCHEMA IF NOT EXISTS "${config.schemas.viewsSchema}"`, []);
}
