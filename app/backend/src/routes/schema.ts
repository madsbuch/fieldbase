import { Elysia, t } from "elysia";
import { getFullSchema, getTableSchema, getRelations, getAllRelations } from "../services/schema.service.ts";
import { execRaw, qualifyTable, quoteIdent } from "../db/raw.ts";

export const schemaRoutes = new Elysia({ prefix: "/api/schema" })
  .get("/", () => getFullSchema())
  .get("/relations", () => getAllRelations())
  .get(
    "/:table",
    ({ params }) => getTableSchema(params.table),
    { params: t.Object({ table: t.String() }) }
  )
  .get(
    "/:table/relations",
    ({ params }) => getRelations(params.table),
    { params: t.Object({ table: t.String() }) }
  )
  .post(
    "/",
    async ({ body }) => {
      // Two-shape body: either a full spec (`{ table, columns: [...] }`) for
      // power users / the CLI, or a minimal `{ name }` for the codebook UI's
      // "Create new table" widget. The minimal form gets a default created_at
      // alongside the auto id, mirroring the convention everywhere else.
      const tableName = "table" in body ? body.table : body.name;
      const columns = "columns" in body ? body.columns : [];
      const colSql = columns
        .map((c) => `${quoteIdent(c.name)} ${c.type}${c.nullable === false ? " NOT NULL" : ""}`)
        .join(", ");
      const idCol = `id ${"idType" in body && body.idType !== undefined ? body.idType : "INTEGER PRIMARY KEY AUTOINCREMENT"}`;
      const defaultCols = columns.length === 0 ? ", created_at TEXT DEFAULT (CURRENT_TIMESTAMP)" : "";
      const parts = [idCol];
      if (colSql !== "") parts.push(colSql);
      await execRaw(
        `CREATE TABLE ${qualifyTable(tableName)} (${parts.join(", ")}${defaultCols})`,
        []
      );
      return { success: true };
    },
    {
      body: t.Union([
        t.Object({
          table: t.String(),
          idType: t.Optional(t.String()),
          columns: t.Array(
            t.Object({
              name: t.String(),
              type: t.String(),
              nullable: t.Optional(t.Boolean()),
            })
          ),
        }),
        t.Object({ name: t.String() }),
      ]),
    }
  )
  .delete(
    "/:table",
    async ({ params }) => {
      await execRaw(`DROP TABLE IF EXISTS ${qualifyTable(params.table)}`, []);
      return { success: true };
    },
    { params: t.Object({ table: t.String() }) }
  )
  .post(
    "/:table/columns",
    async ({ params, body }) => {
      await execRaw(
        `ALTER TABLE ${qualifyTable(params.table)} ADD COLUMN ${quoteIdent(body.name)} ${body.type}` +
          (body.nullable === false ? " NOT NULL" : ""),
        []
      );
      return { success: true };
    },
    {
      params: t.Object({ table: t.String() }),
      body: t.Object({ name: t.String(), type: t.String(), nullable: t.Optional(t.Boolean()) }),
    }
  )
  .delete(
    "/:table/columns/:column",
    async ({ params }) => {
      await execRaw(
        `ALTER TABLE ${qualifyTable(params.table)} DROP COLUMN ${quoteIdent(params.column)}`,
        []
      );
      return { success: true };
    },
    { params: t.Object({ table: t.String(), column: t.String() }) }
  );
