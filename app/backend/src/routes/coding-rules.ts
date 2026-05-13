import { Elysia, t } from "elysia";
import {
  createCodingRule,
  deleteCodingRule,
  getCodingRule,
  listCodingRules,
  listViolationsForRule,
  updateCodingRule,
} from "../services/coding-rule.service.ts";

export const codingRuleRoutes = new Elysia({ prefix: "/api/coding-rules" })
  .get("/", () => listCodingRules())
  .get(
    "/:id",
    async ({ params, set }) => {
      const rule = await getCodingRule(Number(params.id));
      if (rule === null) {
        set.status = 404;
        return { error: "Coding rule not found" };
      }
      return rule;
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/",
    ({ body }) => createCodingRule(body.description),
    { body: t.Object({ description: t.String() }) }
  )
  .put(
    "/:id",
    ({ params, body }) => updateCodingRule(Number(params.id), body.description),
    { params: t.Object({ id: t.String() }), body: t.Object({ description: t.String() }) }
  )
  .delete(
    "/:id",
    ({ params }) => deleteCodingRule(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  .get(
    "/:id/violations",
    ({ params }) => listViolationsForRule(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  );
