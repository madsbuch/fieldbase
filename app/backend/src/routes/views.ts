import { Elysia, t } from "elysia";
import { createView, dropView, listViews, queryView } from "../services/view.service.ts";

export const viewRoutes = new Elysia({ prefix: "/api/views" })
  .get("/", () => listViews())
  .post(
    "/",
    async ({ body }) => {
      await createView(body.name, body.sql);
      return { success: true };
    },
    { body: t.Object({ name: t.String(), sql: t.String() }) }
  )
  .delete(
    "/:name",
    async ({ params }) => {
      await dropView(params.name);
      return { success: true };
    },
    { params: t.Object({ name: t.String() }) }
  )
  .get(
    "/:name",
    async ({ params, query }) => {
      const page = Number(query.page) || 1;
      const pageSize = Math.min(Number(query.pageSize) || 50, 200);
      return queryView(params.name, page, pageSize);
    },
    {
      params: t.Object({ name: t.String() }),
      query: t.Object({ page: t.Optional(t.String()), pageSize: t.Optional(t.String()) }),
    }
  );
