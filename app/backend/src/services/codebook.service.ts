/**
 * Codebook = human-readable description of every table and column.
 *
 * PG: stored as native COMMENT ON SCHEMA/TABLE/COLUMN, read back via
 *     information_schema + pg_description.
 * SQLite: no native column comments — we store them in a dedicated
 *     `__codebook` table keyed by (table, column).
 *
 * SQLite key sentinels (both columns are TEXT and treated as non-null):
 *   - schema-level comment:  ("__schema__", "")
 *   - table-level comment:   (tableName, "")
 *   - column-level comment:  (tableName, columnName)
 * Using "" instead of NULL for the "no column" slot matters: SQLite's
 * `ON CONFLICT("table","column")` clause won't fire for a NULL column value
 * because SQLite considers NULLs distinct from one another — that produced
 * duplicate rows on every re-save and made "Save" appear to do nothing.
 */
import { sql } from "drizzle-orm";
import { config } from "../config.ts";
import { activeDialect } from "../db/schema.ts";
import { getPgDb, getSqliteDb } from "../db/index.ts";
import { listWorkspaceTables, getTableColumns } from "../db/introspect.ts";

export interface CodebookColumn {
  readonly name: string;
  readonly type: string;
  readonly comment: string | null;
}

export interface CodebookEntry {
  readonly table: string;
  readonly tableComment: string | null;
  readonly columns: CodebookColumn[];
}

export interface FullCodebook {
  readonly schemaComment: string | null;
  readonly tables: CodebookEntry[];
}

export async function getFullCodebook(): Promise<FullCodebook> {
  const tables = await listWorkspaceTables();
  const entries = await Promise.all(tables.map((t) => getTableCodebook(t)));
  const schemaComment = activeDialect === "postgres"
    ? await getPgSchemaComment()
    : await getSqliteSchemaComment();
  return { schemaComment, tables: entries };
}

const SQLITE_SCHEMA_KEY = "__schema__";
const SQLITE_NO_COLUMN = "";

async function getTableCodebook(table: string): Promise<CodebookEntry> {
  const cols = await getTableColumns(table);
  const tableComment = await getCommentForTable(table);
  const columns = await Promise.all(
    cols.map(async (c) => ({
      name: c.name,
      type: c.dataType,
      comment: await getCommentForColumn(table, c.name),
    }))
  );
  return { table, tableComment, columns };
}

export async function setSchemaComment(comment: string | null): Promise<void> {
  if (activeDialect === "postgres") {
    const q = comment === null ? "NULL" : `'${comment.replace(/'/g, "''")}'`;
    await getPgDb().execute(
      sql.raw(`COMMENT ON SCHEMA "${config.schemas.dataSchema}" IS ${q}`)
    );
    return;
  }
  await upsertSqliteCodebookRow(SQLITE_SCHEMA_KEY, SQLITE_NO_COLUMN, comment);
}

export async function setTableComment(table: string, comment: string | null): Promise<void> {
  if (activeDialect === "postgres") {
    const q = comment === null ? "NULL" : `'${comment.replace(/'/g, "''")}'`;
    await getPgDb().execute(
      sql.raw(`COMMENT ON TABLE "${config.schemas.dataSchema}"."${table}" IS ${q}`)
    );
    return;
  }
  await upsertSqliteCodebookRow(table, SQLITE_NO_COLUMN, comment);
}

async function upsertSqliteCodebookRow(
  tableKey: string,
  columnKey: string,
  comment: string | null
): Promise<void> {
  await ensureSqliteCodebookTable();
  const db = getSqliteDb();
  // Belt-and-suspenders cleanup: any legacy rows for this slot stored under
  // the old `column IS NULL` convention get removed so they can't shadow the
  // new "" row in subsequent reads.
  if (columnKey === SQLITE_NO_COLUMN) {
    db.run(sql`DELETE FROM __codebook WHERE "table" = ${tableKey} AND "column" IS NULL`);
  }
  if (comment === null) {
    db.run(
      sql`DELETE FROM __codebook WHERE "table" = ${tableKey} AND "column" = ${columnKey}`
    );
    return;
  }
  db.run(
    sql`INSERT INTO __codebook ("table", "column", comment) VALUES (${tableKey}, ${columnKey}, ${comment})
        ON CONFLICT("table", "column") DO UPDATE SET comment = excluded.comment`
  );
}

export async function setColumnComment(
  table: string,
  column: string,
  comment: string | null
): Promise<void> {
  if (activeDialect === "postgres") {
    const q = comment === null ? "NULL" : `'${comment.replace(/'/g, "''")}'`;
    await getPgDb().execute(
      sql.raw(
        `COMMENT ON COLUMN "${config.schemas.dataSchema}"."${table}"."${column}" IS ${q}`
      )
    );
    return;
  }
  await upsertSqliteCodebookRow(table, column, comment);
}

interface CommentRow {
  comment: string | null;
}

async function getCommentForTable(table: string): Promise<string | null> {
  if (activeDialect === "postgres") {
    const result = await getPgDb().execute(sql`
      SELECT obj_description(c.oid, 'pg_class') as comment
      FROM pg_class c
      JOIN pg_namespace n ON c.relnamespace = n.oid
      WHERE n.nspname = ${config.schemas.dataSchema} AND c.relname = ${table}
    `);
    return unwrapComment(result);
  }
  return readSqliteCodebookRow(table, SQLITE_NO_COLUMN);
}

async function getCommentForColumn(table: string, column: string): Promise<string | null> {
  if (activeDialect === "postgres") {
    const result = await getPgDb().execute(sql`
      SELECT col_description(c.oid, a.attnum) as comment
      FROM pg_class c
      JOIN pg_namespace n ON c.relnamespace = n.oid
      JOIN pg_attribute a ON a.attrelid = c.oid AND NOT a.attisdropped
      WHERE n.nspname = ${config.schemas.dataSchema}
        AND c.relname = ${table}
        AND a.attname = ${column}
    `);
    return unwrapComment(result);
  }
  return readSqliteCodebookRow(table, column);
}

async function getSqliteSchemaComment(): Promise<string | null> {
  return readSqliteCodebookRow(SQLITE_SCHEMA_KEY, SQLITE_NO_COLUMN);
}

async function readSqliteCodebookRow(
  tableKey: string,
  columnKey: string
): Promise<string | null> {
  await ensureSqliteCodebookTable();
  const rows = getSqliteDb().all<{ comment: string }>(
    sql`SELECT comment FROM __codebook WHERE "table" = ${tableKey} AND "column" = ${columnKey} LIMIT 1`
  );
  return rows[0]?.comment ?? null;
}

async function getPgSchemaComment(): Promise<string | null> {
  const result = await getPgDb().execute(sql`
    SELECT obj_description(n.oid, 'pg_namespace') as comment
    FROM pg_namespace n WHERE n.nspname = ${config.schemas.dataSchema}
  `);
  return unwrapComment(result);
}

function unwrapComment(result: unknown): string | null {
  const rows = Array.isArray(result)
    ? (result as CommentRow[])
    : ((result as { rows?: CommentRow[] }).rows ?? []);
  return rows[0]?.comment ?? null;
}

let sqliteCodebookReady = false;
/**
 * Returns a Promise for symmetry with the rest of the service even though the
 * underlying SQLite call is synchronous. Wrapping in `Promise.resolve` lets
 * callers `await` without thinking about dialect.
 */
function ensureSqliteCodebookTable(): Promise<void> {
  if (sqliteCodebookReady) return Promise.resolve();
  getSqliteDb().run(sql`
    CREATE TABLE IF NOT EXISTS __codebook (
      "table" TEXT NOT NULL,
      "column" TEXT,
      comment TEXT NOT NULL,
      PRIMARY KEY ("table", "column")
    )
  `);
  sqliteCodebookReady = true;
  return Promise.resolve();
}
