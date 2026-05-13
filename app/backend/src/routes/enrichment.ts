import { Elysia, t } from "elysia";
import {
  createEnrichmentRule,
  deleteEnrichmentRule,
  listEnrichmentRules,
  listEnrichmentRuns,
  startEnrichmentRun,
  updateEnrichmentRule,
} from "../services/enrichment.service.ts";

export const enrichmentRoutes = new Elysia({ prefix: "/api/enrichment" })
  .get("/rules", () => listEnrichmentRules())
  .post(
    "/rules",
    ({ body }) => createEnrichmentRule(body),
    {
      body: t.Object({
        name: t.String(),
        description: t.String(),
        tableName: t.String(),
        condition: t.Optional(t.String()),
        script: t.String(),
      }),
    }
  )
  .put(
    "/rules/:id",
    ({ params, body }) => updateEnrichmentRule(Number(params.id), body),
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        name: t.Optional(t.String()),
        description: t.Optional(t.String()),
        tableName: t.Optional(t.String()),
        condition: t.Optional(t.Union([t.String(), t.Null()])),
        script: t.Optional(t.String()),
        enabled: t.Optional(t.Boolean()),
      }),
    }
  )
  .delete(
    "/rules/:id",
    ({ params }) => deleteEnrichmentRule(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/rules/:id/run",
    ({ params }) => startEnrichmentRun(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  .get(
    "/runs",
    ({ query }) =>
      listEnrichmentRuns(query.ruleId === undefined ? undefined : Number(query.ruleId)),
    { query: t.Object({ ruleId: t.Optional(t.String()) }) }
  );
