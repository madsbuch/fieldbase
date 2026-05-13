/**
 * Read/query/delete on user-defined workspace tables.
 *
 * Mirrors the original glorad data.service but uses the dialect-aware helpers
 * in src/db/raw.ts and src/db/introspect.ts so it runs on both Postgres and
 * SQLite. Dynamic SQL is unavoidable here: tables and columns are user-defined,
 * so we can't use Drizzle's typed query builder.
 */
import {
  getDisplayColumn,
  getTableColumns,
  getTableForeignKeys,
  isWorkspaceTable,
} from "../db/introspect.ts";
import {
  castText,
  execRaw,
  ilikeExpr,
  placeholder,
  qualifyTable,
} from "../db/raw.ts";

export interface QueryOptions {
  page: number;
  pageSize: number;
  search?: string;
  searchColumn?: string;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  filters?: Record<string, string>;
}

interface FKJoin {
  column: string;
  foreignTable: string;
  alias: string;
  displayColumn: string;
}

async function getTableFKJoins(table: string): Promise<FKJoin[]> {
  const fks = await getTableForeignKeys(table);
  if (fks.length === 0) return [];
  const foreignTables = [...new Set(fks.map((fk) => fk.foreignTable))];
  const displayEntries = await Promise.all(
    foreignTables.map(async (t) => [t, await getDisplayColumn(t)] as const)
  );
  const displayMap = new Map(displayEntries);

  const joins: FKJoin[] = [];
  const aliasCount = new Map<string, number>();
  for (const fk of fks) {
    const baseName = fk.column.replace(/_id$/, "");
    const count = (aliasCount.get(baseName) ?? 0) + 1;
    aliasCount.set(baseName, count);
    const alias = count > 1 ? `${baseName}_${count}` : baseName;
    joins.push({
      column: fk.column,
      foreignTable: fk.foreignTable,
      alias,
      displayColumn: displayMap.get(fk.foreignTable) ?? "id",
    });
  }
  return joins;
}

export async function queryTable(table: string, opts: QueryOptions) {
  const [valid, columns, fkJoins] = await Promise.all([
    isWorkspaceTable(table),
    getTableColumns(table),
    getTableFKJoins(table),
  ]);
  if (!valid) throw new Error(`Invalid table: ${table}`);

  const allowed = new Set(columns.map((c) => c.name));
  const isAllowed = (col: string): boolean => allowed.has(col);

  const offset = (opts.page - 1) * opts.pageSize;
  const qualified = qualifyTable(table);

  const joinClauses: string[] = [];
  const selectExtras: string[] = [];
  const virtual = new Map<string, string>();
  for (const fk of fkJoins) {
    const a = `_${fk.alias}`;
    joinClauses.push(
      `LEFT JOIN ${qualifyTable(fk.foreignTable)} ${a} ON t."${fk.column}" = ${a}.id`
    );
    const virtualName = `${fk.alias}_name`;
    selectExtras.push(`${a}."${fk.displayColumn}" as "${virtualName}"`);
    virtual.set(virtualName, `${a}."${fk.displayColumn}"`);
  }

  const params: (string | number | null)[] = [];
  const conditions: string[] = [];

  if (opts.search !== undefined && opts.search !== "") {
    if (opts.searchColumn !== undefined && opts.searchColumn !== "") {
      const expr =
        virtual.get(opts.searchColumn) ??
        (isAllowed(opts.searchColumn) ? `t."${opts.searchColumn}"` : null);
      if (expr !== null) {
        conditions.push(ilikeExpr(expr, placeholder(params.length + 1)));
        params.push(`%${opts.search}%`);
      }
    } else {
      const exprs = [
        ...[...allowed].map((c) => `COALESCE(${castText(`t."${c}"`)}, '')`),
        ...[...virtual.values()].map((e) => `COALESCE(${castText(e)}, '')`),
      ];
      if (exprs.length > 0) {
        const combined = `(${exprs.join(" || ' ' || ")})`;
        conditions.push(ilikeExpr(combined, placeholder(params.length + 1)));
        params.push(`%${opts.search}%`);
      }
    }
  }

  if (opts.filters !== undefined) {
    for (const [col, val] of Object.entries(opts.filters)) {
      if (!isAllowed(col)) continue;
      conditions.push(ilikeExpr(castText(`t."${col}"`), placeholder(params.length + 1)));
      params.push(`%${val}%`);
    }
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const joinSQL = joinClauses.join("\n     ");

  let orderExpr = `t."id"`;
  if (opts.sortColumn !== undefined && opts.sortColumn !== "") {
    orderExpr =
      virtual.get(opts.sortColumn) ??
      (isAllowed(opts.sortColumn) ? `t."${opts.sortColumn}"` : `t."id"`);
  }
  const orderDir = opts.sortDirection === "desc" ? "DESC" : "ASC";

  const selectExtra = selectExtras.length > 0 ? ", " + selectExtras.join(", ") : "";

  const [countRows, data] = await Promise.all([
    execRaw<{ count: number | string }>(
      `SELECT COUNT(*) as count FROM ${qualified} t ${joinSQL} ${where}`,
      params
    ),
    execRaw<Record<string, unknown>>(
      `SELECT t.*${selectExtra} FROM ${qualified} t ${joinSQL} ${where} ` +
        `ORDER BY ${orderExpr} ${orderDir} LIMIT ${opts.pageSize} OFFSET ${offset}`,
      params
    ),
  ]);

  const totalCount = Number(countRows[0]?.count ?? 0);
  return { data, totalCount };
}

export async function getRecord(table: string, id: number) {
  if (!(await isWorkspaceTable(table))) throw new Error(`Invalid table: ${table}`);
  const fkJoins = await getTableFKJoins(table);

  const joinClauses: string[] = [];
  const selectExtras: string[] = [];
  for (const fk of fkJoins) {
    const a = `_${fk.alias}`;
    joinClauses.push(
      `LEFT JOIN ${qualifyTable(fk.foreignTable)} ${a} ON t."${fk.column}" = ${a}.id`
    );
    selectExtras.push(`${a}."${fk.displayColumn}" as "${fk.alias}_name"`);
  }

  const selectExtra = selectExtras.length > 0 ? ", " + selectExtras.join(", ") : "";
  const rows = await execRaw<Record<string, unknown>>(
    `SELECT t.*${selectExtra} FROM ${qualifyTable(table)} t ` +
      `${joinClauses.join("\n")} WHERE t.id = ${placeholder(1)} LIMIT 1`,
    [id]
  );
  return rows[0] ?? null;
}

export async function deleteRecord(table: string, id: number): Promise<boolean> {
  if (!(await isWorkspaceTable(table))) throw new Error(`Invalid table: ${table}`);
  // Both PG ≥9.1 and SQLite ≥3.35 support DELETE ... RETURNING.
  const rows = await execRaw<{ id: number }>(
    `DELETE FROM ${qualifyTable(table)} WHERE id = ${placeholder(1)} RETURNING id`,
    [id]
  );
  return rows.length > 0;
}
