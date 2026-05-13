import { Elysia, t } from "elysia";
import { eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { entityMeta } from "../db/schema.ts";

export const entityMetaRoutes = new Elysia({ prefix: "/api/entity-meta" })
  .get("/", () => getDb().select().from(entityMeta))
  .get(
    "/:table",
    async ({ params }) => {
      const rows = await getDb()
        .select()
        .from(entityMeta)
        .where(eq(entityMeta.tableName, params.table))
        .limit(1);
      return rows[0] ?? null;
    },
    { params: t.Object({ table: t.String() }) }
  )
  .put(
    "/:table",
    async ({ params, body }) => {
      const db = getDb();
      const existing = await db
        .select()
        .from(entityMeta)
        .where(eq(entityMeta.tableName, params.table))
        .limit(1);
      if (existing.length === 0) {
        await db.insert(entityMeta).values({
          tableName: params.table,
          schemaName: body.schemaName ?? "workspace",
          displayColumn: body.displayColumn,
        });
      } else {
        await db
          .update(entityMeta)
          .set({
            schemaName: body.schemaName ?? existing[0]?.schemaName,
            displayColumn: body.displayColumn,
          })
          .where(eq(entityMeta.tableName, params.table));
      }
      return { success: true };
    },
    {
      params: t.Object({ table: t.String() }),
      body: t.Object({ schemaName: t.Optional(t.String()), displayColumn: t.String() }),
    }
  );
