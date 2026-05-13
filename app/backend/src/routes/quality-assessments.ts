import { Elysia, t } from "elysia";
import {
  getAssessment,
  getAssessmentMessages,
  getStats,
  getViolationsForEntity,
  listAssessments,
  triggerAssessment,
} from "../services/quality-assessment.service.ts";

export const qualityAssessmentRoutes = new Elysia({ prefix: "/api/quality-assessments" })
  .get("/stats", () => getStats())
  .get("/", () => listAssessments())
  .get(
    "/:id",
    async ({ params }) => {
      const qa = await getAssessment(Number(params.id));
      if (qa === null) throw new Error("Assessment not found");
      return qa;
    },
    { params: t.Object({ id: t.String() }) }
  )
  .get(
    "/:id/messages",
    ({ params }) => getAssessmentMessages(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/run/:table/:rowId",
    ({ params }) => triggerAssessment(params.table, Number(params.rowId)),
    { params: t.Object({ table: t.String(), rowId: t.String() }) }
  )
  .get(
    "/entity/:table/:rowId/violations",
    ({ params }) => getViolationsForEntity(params.table, Number(params.rowId)),
    { params: t.Object({ table: t.String(), rowId: t.String() }) }
  );
