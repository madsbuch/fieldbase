import { Elysia, t } from "elysia";
import {
  createGate,
  deleteGate,
  listGateResultsForChangeRequest,
  listGateRuns,
  listGates,
  updateGate,
} from "../services/gate.service.ts";

export const gateRoutes = new Elysia({ prefix: "/api/gates" })
  .get("/", () => listGates())
  .post(
    "/",
    ({ body }) => createGate(body.description, body.tables ?? null),
    {
      body: t.Object({
        description: t.String(),
        // Accept both an array (specific tables) and null (gate applies to
        // all tables). The frontend sends explicit null for "all tables"
        // rather than omitting the key, so Optional-array alone rejects it.
        tables: t.Optional(t.Union([t.Array(t.String()), t.Null()])),
      }),
    }
  )
  .put(
    "/:id",
    ({ params, body }) => updateGate(Number(params.id), body.description, body.tables ?? null),
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        description: t.String(),
        // Accept both an array (specific tables) and null (gate applies to
        // all tables). The frontend sends explicit null for "all tables"
        // rather than omitting the key, so Optional-array alone rejects it.
        tables: t.Optional(t.Union([t.Array(t.String()), t.Null()])),
      }),
    }
  )
  .delete(
    "/:id",
    ({ params }) => deleteGate(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  .get(
    "/runs",
    ({ query }) => listGateRuns(Number(query.limit) || 100),
    { query: t.Object({ limit: t.Optional(t.String()) }) }
  )
  .get(
    "/results/:changeRequestId",
    ({ params }) => listGateResultsForChangeRequest(Number(params.changeRequestId)),
    { params: t.Object({ changeRequestId: t.String() }) }
  );
