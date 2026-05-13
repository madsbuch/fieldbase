/**
 * GET /api/options/:table — lightweight (id, display) pairs for use in
 * foreign-key search-selects. Filters by the table's display column.
 */
import { Elysia, t } from "elysia";
import { getDisplayColumn, isWorkspaceTable } from "../db/introspect.ts";
import { execRaw, ilikeExpr, placeholder, qualifyTable } from "../db/raw.ts";

export const optionRoutes = new Elysia({ prefix: "/api/options" }).get(
  "/:table",
  async ({ params, query }) => {
    if (!(await isWorkspaceTable(params.table))) {
      throw new Error(`Invalid table: ${params.table}`);
    }
    const display = await getDisplayColumn(params.table);
    const limit = Math.min(Number(query.limit ?? 20), 100);

    const search = query.q;
    if (search !== undefined && search !== "") {
      return execRaw(
        `SELECT id, "${display}" AS display FROM ${qualifyTable(params.table)} ` +
          `WHERE ${ilikeExpr(`"${display}"`, placeholder(1))} ORDER BY "${display}" LIMIT ${limit}`,
        [`%${search}%`]
      );
    }
    return execRaw(
      `SELECT id, "${display}" AS display FROM ${qualifyTable(params.table)} ` +
        `ORDER BY "${display}" LIMIT ${limit}`,
      []
    );
  },
  {
    params: t.Object({ table: t.String() }),
    query: t.Object({ q: t.Optional(t.String()), limit: t.Optional(t.String()) }),
  }
);
