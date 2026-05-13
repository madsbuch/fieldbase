/**
 * Direct ad-hoc agent invocation — a one-shot prompt → response endpoint
 * used by the workbench's chat sidebar. The agentic-loop equivalent is for
 * named, repeatable playbooks; this endpoint is for free-form use.
 *
 * TODO(port): implement Anthropic tool-using loop; for now returns a stub.
 */
import { Elysia, t } from "elysia";
import { anthropic } from "../llm.ts";
import { config } from "../config.ts";

export const agentRoutes = new Elysia({ prefix: "/api/agent" }).post(
  "/chat",
  async ({ body }) => {
    const a = anthropic();
    const res = await a.messages.create({
      model: body.model ?? config.models.agentic,
      max_tokens: 2048,
      system: body.system,
      messages: body.messages,
    });
    return res;
  },
  {
    body: t.Object({
      model: t.Optional(t.String()),
      system: t.Optional(t.String()),
      messages: t.Array(
        t.Object({
          role: t.Union([t.Literal("user"), t.Literal("assistant")]),
          content: t.String(),
        })
      ),
    }),
  }
);
