/**
 * Database introspection. The dataset is dynamic — user-defined tables in the
 * "workspace" schema (PG) or top-level tables filtered against the system-table
 * allowlist (SQLite). Every data CRUD route asks "does column X exist on
 * table Y" before stitching SQL, so we need a uniform reflection API across
 * dialects.
 */
import { sql as sqlTag, type SQL } from "drizzle-orm";
import { config } from "../config.ts";
import { activeDialect } from "./schema.ts";
import { getPgDb, getSqliteDb } from "./index.ts";

export interface ColumnInfo {
  readonly name: string;
  readonly dataType: string;
  readonly isNullable: boolean;
  readonly isPrimaryKey: boolean;
  readonly defaultValue: string | null;
}

export interface ForeignKey {
  readonly column: string;
  readonly foreignTable: string;
  readonly foreignColumn: string;
}

interface PgExistsRow {
  exists: boolean;
}
interface PgColumnRow {
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
}
interface PgKeyRow {
  column_name: string;
}
interface PgFkRow {
  column_name: string;
  foreign_table_name: string;
  foreign_column_name: string;
}
interface SqliteMasterRow {
  name: string;
}
interface SqlitePragmaTableInfoRow {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}
interface SqlitePragmaFkRow {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string;
}

export async function isWorkspaceTable(table: string): Promise<boolean> {
  if (activeDialect === "postgres") {
    const rows = await pgRows<PgExistsRow>(sqlTag`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = ${config.schemas.dataSchema}
          AND table_name = ${table}
      ) as exists
    `);
    return rows[0]?.exists === true;
  }
  const rows = getSqliteDb().all<SqliteMasterRow>(
    sqlTag`SELECT name FROM sqlite_master WHERE type='table' AND name = ${table}`
  );
  return rows.length > 0 && !isSystemTable(table);
}

export async function listWorkspaceTables(): Promise<string[]> {
  if (activeDialect === "postgres") {
    const rows = await pgRows<{ table_name: string }>(sqlTag`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = ${config.schemas.dataSchema}
        AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `);
    return rows.map((r) => r.table_name);
  }
  const rows = getSqliteDb().all<SqliteMasterRow>(sqlTag`
    SELECT name FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `);
  return rows.filter((r) => !isSystemTable(r.name)).map((r) => r.name);
}

export async function getTableColumns(table: string): Promise<ColumnInfo[]> {
  if (activeDialect === "postgres") {
    const rows = await pgRows<PgColumnRow>(sqlTag`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = ${config.schemas.dataSchema}
        AND table_name = ${table}
      ORDER BY ordinal_position
    `);
    const pkRows = await pgRows<PgKeyRow>(sqlTag`
      SELECT kcu.column_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name
       AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY'
        AND tc.table_schema = ${config.schemas.dataSchema}
        AND tc.table_name = ${table}
    `);
    const pks = new Set(pkRows.map((r) => r.column_name));
    return rows.map((r) => ({
      name: r.column_name,
      dataType: r.data_type,
      isNullable: r.is_nullable === "YES",
      isPrimaryKey: pks.has(r.column_name),
      defaultValue: r.column_default,
    }));
  }
  const rows = getSqliteDb().all<SqlitePragmaTableInfoRow>(
    sqlTag.raw(`PRAGMA table_info(${quoteIdentSqlite(table)})`)
  );
  return rows.map((r) => ({
    name: r.name,
    dataType: r.type.toLowerCase(),
    isNullable: r.notnull === 0,
    isPrimaryKey: r.pk > 0,
    defaultValue: r.dflt_value,
  }));
}

export async function getTableForeignKeys(table: string): Promise<ForeignKey[]> {
  if (activeDialect === "postgres") {
    const rows = await pgRows<PgFkRow>(sqlTag`
      SELECT
        kcu.column_name,
        ccu.table_name AS foreign_table_name,
        ccu.column_name AS foreign_column_name
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name
       AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name
       AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = ${config.schemas.dataSchema}
        AND tc.table_name = ${table}
    `);
    return rows.map((r) => ({
      column: r.column_name,
      foreignTable: r.foreign_table_name,
      foreignColumn: r.foreign_column_name,
    }));
  }
  const rows = getSqliteDb().all<SqlitePragmaFkRow>(
    sqlTag.raw(`PRAGMA foreign_key_list(${quoteIdentSqlite(table)})`)
  );
  return rows.map((r) => ({
    column: r.from,
    foreignTable: r.table,
    foreignColumn: r.to,
  }));
}

/** Best-effort display column: first non-id text column. */
export async function getDisplayColumn(table: string): Promise<string> {
  const cols = await getTableColumns(table);
  const candidate = cols.find(
    (c) =>
      c.name !== "id" &&
      c.name !== "created_at" &&
      (c.dataType.includes("text") ||
        c.dataType.includes("char") ||
        c.dataType === "varchar")
  );
  return candidate?.name ?? "id";
}

/**
 * postgres-js's drizzle.execute returns a value that's either an Array or a
 * `{ rows: T[] }` envelope depending on driver internals. This helper unifies
 * both shapes so call sites can stay clean.
 */
async function pgRows<T>(query: SQL): Promise<T[]> {
  const result = await getPgDb().execute(query);
  if (Array.isArray(result)) return result as T[];
  const envelope = result as { rows?: unknown };
  if (Array.isArray(envelope.rows)) return envelope.rows as T[];
  return [];
}

function quoteIdentSqlite(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

const SYSTEM_TABLES: ReadonlySet<string> = new Set([
  "UserPreferences",
  "Profile",
  "ChangeRequests",
  "ChangeRequestEvidence",
  "EvidenceCatalog",
  "EvidenceChunks",
  "McpTokens",
  "Gates",
  "CodingRules",
  "ChangeRequestGateResults",
  "GateRuns",
  "WorkspaceSettings",
  "QualityAssessments",
  "QualityAssessmentMessages",
  "RuleViolations",
  "EntityMeta",
  "EnrichmentRules",
  "EnrichmentRuns",
  "AgenticLoops",
  "AgenticLoopRuns",
  "AgenticLoopMessages",
  "OAuthClients",
  "OAuthAuthCodes",
  "__drizzle_migrations",
  "__codebook",
]);

function isSystemTable(name: string): boolean {
  return SYSTEM_TABLES.has(name);
}
