import { Elysia, t } from "elysia";
import { ChangeRequestPayload } from "@fieldbase/shared/codecs/change-request";
import {
  listChangeRequests,
  listChangeRequestEvidence,
  getChangeRequest,
  createChangeRequest,
  approveChangeRequest,
  rejectChangeRequest,
  updateChangeRequestPayload,
} from "../services/change-request.service.ts";
import {
  linkEvidenceToChangeRequest,
  unlinkEvidenceFromChangeRequest,
} from "../services/evidence.service.ts";
import { getDb } from "../db/index.ts";
import { changeRequestEvidence } from "../db/schema.ts";
import { eq } from "drizzle-orm";
import type { AuthUser } from "../auth.ts";

function user(ctx: unknown): AuthUser {
  if (
    typeof ctx === "object" &&
    ctx !== null &&
    "user" in ctx &&
    typeof (ctx).user === "object"
  ) {
    return (ctx as { user: AuthUser }).user;
  }
  throw new Error("Unauthorized");
}

export const changeRequestRoutes = new Elysia({ prefix: "/api/change-requests" })
  .get("/", async ({ query }) => listChangeRequests(query.status), {
    query: t.Object({ status: t.Optional(t.String()) }),
  })
  .get(
    "/:id",
    async ({ params }) => {
      const cr = await getChangeRequest(Number(params.id));
      if (cr === null) throw new Error("Change request not found");
      return cr;
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/",
    async (ctx) => {
      const u = user(ctx);
      const parsed = ChangeRequestPayload.safeParse(ctx.body.payload);
      if (!parsed.success) throw new Error(`Invalid payload: ${parsed.error.message}`);
      return createChangeRequest(
        parsed.data,
        u.id,
        u.email,
        ctx.body.comment,
        ctx.body.proposed_by_kind ?? "human"
      );
    },
    {
      body: t.Object({
        payload: t.Unknown(),
        comment: t.Optional(t.String()),
        evidence_ids: t.Optional(t.Array(t.Number())),
        proposed_by_kind: t.Optional(t.Union([t.Literal("human"), t.Literal("agent")])),
      }),
    }
  )
  .patch(
    "/:id",
    async (ctx) => {
      const parsed = ChangeRequestPayload.safeParse(ctx.body.payload);
      if (!parsed.success) throw new Error(`Invalid payload: ${parsed.error.message}`);
      return updateChangeRequestPayload(Number(ctx.params.id), parsed.data);
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ payload: t.Unknown() }),
    }
  )
  .post(
    "/:id/approve",
    async (ctx) => {
      const u = user(ctx);
      return approveChangeRequest(Number(ctx.params.id), u.id, u.email);
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/:id/reject",
    async (ctx) => {
      const u = user(ctx);
      return rejectChangeRequest(Number(ctx.params.id), u.id, u.email, ctx.body.reason);
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ reason: t.Optional(t.String()) }),
    }
  )
  .get(
    "/:id/evidence",
    ({ params }) => listChangeRequestEvidence(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/:id/evidence",
    async ({ params, body }) =>
      linkEvidenceToChangeRequest(
        Number(params.id),
        body.evidence_id,
        body.comment ?? null,
        body.fieldJustifications ?? null
      ),
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        evidence_id: t.Number(),
        comment: t.Optional(t.String()),
        fieldJustifications: t.Optional(t.Record(t.String(), t.String())),
      }),
    }
  )
  .delete(
    "/:crId/evidence/:linkId",
    async ({ params }) => {
      // The inbox passes the link id; resolve to evidence id so unlink-by-link-id
      // works the same as the unlink-by-pair service function.
      const rows = await getDb()
        .select({ evidenceId: changeRequestEvidence.evidenceId })
        .from(changeRequestEvidence)
        .where(eq(changeRequestEvidence.id, Number(params.linkId)))
        .limit(1);
      const row = rows[0];
      if (row === undefined) throw new Error("Evidence link not found");
      await unlinkEvidenceFromChangeRequest(Number(params.crId), row.evidenceId);
      return { success: true };
    },
    { params: t.Object({ crId: t.String(), linkId: t.String() }) }
  );
