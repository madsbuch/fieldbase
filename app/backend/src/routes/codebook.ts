import { Elysia, t } from "elysia";
import {
  getFullCodebook,
  setSchemaComment,
  setTableComment,
  setColumnComment,
} from "../services/codebook.service.ts";

export const codebookRoutes = new Elysia({ prefix: "/api/codebook" })
  .get("/", () => getFullCodebook())
  .put(
    "/schema",
    async ({ body }) => {
      await setSchemaComment(body.comment);
      return { success: true };
    },
    { body: t.Object({ comment: t.Union([t.String(), t.Null()]) }) }
  )
  .put(
    "/table/:table",
    async ({ params, body }) => {
      await setTableComment(params.table, body.comment);
      return { success: true };
    },
    {
      params: t.Object({ table: t.String() }),
      body: t.Object({ comment: t.Union([t.String(), t.Null()]) }),
    }
  )
  .put(
    "/column/:table/:column",
    async ({ params, body }) => {
      await setColumnComment(params.table, params.column, body.comment);
      return { success: true };
    },
    {
      params: t.Object({ table: t.String(), column: t.String() }),
      body: t.Object({ comment: t.Union([t.String(), t.Null()]) }),
    }
  );
