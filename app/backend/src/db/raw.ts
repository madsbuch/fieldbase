/**
 * Dialect-aware raw SQL helpers for the data service. Most CRUD on user tables
 * is dynamic enough that Drizzle's typed query builder isn't a fit, so we drop
 * to raw SQL — but we still need to:
 *   - quote identifiers consistently ("col" in both dialects)
 *   - bind parameters with the right placeholder syntax ($1 vs ?)
 *   - case-insensitive search (ILIKE vs LIKE COLLATE NOCASE)
 *   - prefix tables with a schema in PG (`workspace."T"`) but not in SQLite
 *
 * Parameter binding is done by inlining values into the query string with
 * proper escaping (`bindPg` / `bindSqlite`). Drizzle's `sql.raw` accepts only
 * the SQL string; the alternative — `sql\`…\`` templates — doesn't compose
 * with a dynamic placeholder count, which is exactly what the data routes need.
 */
import { sql } from "drizzle-orm";
import { config } from "../config.ts";
import { activeDialect } from "./schema.ts";
import { getPgDb, getSqliteDb } from "./index.ts";

export type SqlParam = string | number | boolean | null;

export function qualifyTable(table: string): string {
  if (activeDialect === "postgres") return `${config.schemas.dataSchema}."${table}"`;
  return `"${table}"`;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Case-insensitive LIKE expression. Returns the SQL fragment as a string;
 * caller is responsible for binding the pattern parameter.
 */
export function ilikeExpr(columnExpr: string, paramPlaceholder: string): string {
  if (activeDialect === "postgres") return `${columnExpr} ILIKE ${paramPlaceholder}`;
  return `${columnExpr} LIKE ${paramPlaceholder} COLLATE NOCASE`;
}

/** Cast a column to text for LIKE-friendly comparison. */
export function castText(expr: string): string {
  if (activeDialect === "postgres") return `${expr}::text`;
  return `CAST(${expr} AS TEXT)`;
}

export function placeholder(index1Based: number): string {
  if (activeDialect === "postgres") return `$${index1Based}`;
  return "?";
}

/**
 * Execute a raw SQL string with positional parameters. Returns rows as plain
 * objects. Wraps the dialect-specific call paths so callers don't need to know.
 */
export async function execRaw<T = Record<string, unknown>>(
  query: string,
  params: ReadonlyArray<SqlParam>
): Promise<T[]> {
  if (activeDialect === "postgres") {
    const bound = bindPg(query, params);
    const result = await getPgDb().execute(sql.raw(bound));
    if (Array.isArray(result)) return result as T[];
    const envelope = result as { rows?: unknown };
    return Array.isArray(envelope.rows) ? (envelope.rows as T[]) : [];
  }
  const bound = bindSqlite(query, params);
  return getSqliteDb().all<T>(sql.raw(bound));
}

/**
 * Inline parameters into a PG query string. Drizzle's `sql.raw` doesn't accept
 * separate params for postgres-js the way it does for prepared statements, so
 * we substitute placeholders safely (numbers, escaped strings, NULL, BOOL).
 */
function bindPg(query: string, params: ReadonlyArray<SqlParam>): string {
  return query.replace(/\$(\d+)/g, (_match, n: string) => {
    const idx = Number(n) - 1;
    const v = params[idx];
    return formatLiteral(v ?? null);
  });
}

/** Same idea for SQLite: replace `?` placeholders in order. */
function bindSqlite(query: string, params: ReadonlyArray<SqlParam>): string {
  let i = 0;
  return query.replace(/\?/g, () => {
    const v = params[i] ?? null;
    i++;
    return formatLiteral(v);
  });
}

function formatLiteral(v: SqlParam): string {
  if (v === null) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return activeDialect === "postgres" ? (v ? "TRUE" : "FALSE") : v ? "1" : "0";
  return `'${String(v).replace(/'/g, "''")}'`;
}
