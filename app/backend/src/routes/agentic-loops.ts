/**
 * REST surface for agentic loops.
 *
 * URL scheme mirrors the source data-platform so the ported UI works
 * unchanged:
 *
 *   GET    /api/agentic-loops                          — list with status
 *   GET    /api/agentic-loops/available-tools          — tools the runner can dispatch
 *   GET    /api/agentic-loops/:id                       — single loop
 *   POST   /api/agentic-loops                            — create
 *   PUT    /api/agentic-loops/:id                        — update
 *   DELETE /api/agentic-loops/:id                        — delete
 *   GET    /api/agentic-loops/:id/runs                   — runs for a loop
 *   POST   /api/agentic-loops/:id/runs                   — start a run (body: { continuous? })
 *
 *   GET    /api/agentic-loop-runs/:runId                 — single run
 *   GET    /api/agentic-loop-runs/:runId/messages        — run conversation
 *   POST   /api/agentic-loop-runs/:runId/stop            — request cancel
 */
import { Elysia, t } from "elysia";
import {
  cancelRun,
  createLoop,
  deleteLoop,
  getLoop,
  getRun,
  getRunMessages,
  listAvailableTools,
  listLoops,
  listRuns,
  startRun,
  updateLoop,
} from "../services/agentic-loop.service.ts";
import type { AuthUser } from "../auth.ts";

function user(ctx: unknown): AuthUser {
  if (typeof ctx === "object" && ctx !== null && "user" in ctx) {
    return (ctx as { user: AuthUser }).user;
  }
  throw new Error("Unauthorized");
}

async function loopRow(id: number) {
  const loop = await getLoop(id);
  if (loop === null) throw new Error("Loop not found");
  return loop;
}

async function listLoopsWithStatus() {
  const loops = await listLoops();
  const runs = await listRuns();
  return loops.map((loop) => {
    const myRuns = runs.filter((r) => r.agenticLoopId === loop.id);
    const activeRuns = myRuns.filter((r) => r.status === "running").length;
    const continuousActive = myRuns.some((r) => r.status === "running" && r.autoContinue === true);
    return { ...loop, activeRuns, continuousActive };
  });
}

export const agenticLoopRoutes = new Elysia()
  .get("/api/agentic-loops", () => listLoopsWithStatus())
  .get("/api/agentic-loops/available-tools", () => ({ tools: listAvailableTools() }))
  .get(
    "/api/agentic-loops/:id",
    async ({ params }) => loopRow(Number(params.id)),
    { params: t.Object({ id: t.String() }) },
  )
  .post(
    "/api/agentic-loops",
    ({ body }) => createLoop(body),
    {
      body: t.Object({
        name: t.String({ minLength: 1 }),
        description: t.Optional(t.Union([t.String(), t.Null()])),
        systemMessage: t.String(),
        userMessage: t.String(),
        model: t.String({ minLength: 1 }),
        tokenProviderId: t.Optional(t.Union([t.Number(), t.Null()])),
        allowedTools: t.Array(t.String()),
        maxIterations: t.Optional(t.Number()),
      }),
    },
  )
  .put(
    "/api/agentic-loops/:id",
    ({ params, body }) => updateLoop(Number(params.id), body),
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        name: t.Optional(t.String()),
        description: t.Optional(t.Union([t.String(), t.Null()])),
        systemMessage: t.Optional(t.String()),
        userMessage: t.Optional(t.String()),
        model: t.Optional(t.String()),
        tokenProviderId: t.Optional(t.Union([t.Number(), t.Null()])),
        allowedTools: t.Optional(t.Array(t.String())),
        maxIterations: t.Optional(t.Number()),
      }),
    },
  )
  .delete(
    "/api/agentic-loops/:id",
    ({ params }) => deleteLoop(Number(params.id)),
    { params: t.Object({ id: t.String() }) },
  )
  .get(
    "/api/agentic-loops/:id/runs",
    ({ params }) => listRuns(Number(params.id)),
    { params: t.Object({ id: t.String() }) },
  )
  .post(
    "/api/agentic-loops/:id/runs",
    (ctx) => {
      const u = user(ctx);
      const body = (ctx.body ?? {}) as { continuous?: boolean };
      return startRun({
        loopId: Number(ctx.params.id),
        userId: u.id,
        email: u.email,
        continuous: body.continuous === true,
      });
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Optional(t.Object({ continuous: t.Optional(t.Boolean()) })),
    },
  )
  .get(
    "/api/agentic-loop-runs/:runId",
    async ({ params }) => {
      const run = await getRun(Number(params.runId));
      if (run === null) throw new Error("Run not found");
      return run;
    },
    { params: t.Object({ runId: t.String() }) },
  )
  .get(
    "/api/agentic-loop-runs/:runId/messages",
    ({ params }) => getRunMessages(Number(params.runId)),
    { params: t.Object({ runId: t.String() }) },
  )
  .post(
    "/api/agentic-loop-runs/:runId/stop",
    ({ params }) => cancelRun(Number(params.runId)),
    { params: t.Object({ runId: t.String() }) },
  );
