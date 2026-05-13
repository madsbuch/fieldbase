import { Elysia, t } from "elysia";
import { capabilities } from "../config.ts";
import { CapabilityDisabledError } from "@fieldbase/shared/capabilities";
import { createToken, listTokens, revokeToken } from "../services/mcp-token.service.ts";
import type { AuthUser } from "../auth.ts";

function user(ctx: unknown): AuthUser {
  if (typeof ctx === "object" && ctx !== null && "user" in ctx) {
    return (ctx as { user: AuthUser }).user;
  }
  throw new Error("Unauthorized");
}

function requireRemoteMcp() {
  if (!capabilities.remoteMcp) {
    throw new CapabilityDisabledError("remoteMcp", { deployment: "desktop" });
  }
}

export const mcpTokenRoutes = new Elysia({ prefix: "/api/mcp-tokens" })
  .post(
    "/",
    (ctx) => {
      requireRemoteMcp();
      return createToken(user(ctx).id, ctx.body.name);
    },
    { body: t.Object({ name: t.String() }) }
  )
  .get("/", (ctx) => {
    requireRemoteMcp();
    return listTokens(user(ctx).id);
  })
  .delete(
    "/:id",
    (ctx) => {
      requireRemoteMcp();
      return revokeToken(user(ctx).id, Number(ctx.params.id));
    },
    { params: t.Object({ id: t.String() }) }
  );
