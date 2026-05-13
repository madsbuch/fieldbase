import { Elysia, t } from "elysia";
import { capabilities } from "../config.ts";
import { CapabilityDisabledError } from "@fieldbase/shared/capabilities";
import { deleteUser, getCurrentUser, listUsers, setUserRole } from "../services/user.service.ts";
import { requireAdmin } from "../auth.ts";
import type { AuthUser } from "../auth.ts";

function user(ctx: unknown): AuthUser {
  if (typeof ctx === "object" && ctx !== null && "user" in ctx) {
    return (ctx as { user: AuthUser }).user;
  }
  throw new Error("Unauthorized");
}

function requireMultiUser() {
  if (!capabilities.multiUser) {
    throw new CapabilityDisabledError("multiUser", { deployment: "desktop" });
  }
}

export const userRoutes = new Elysia({ prefix: "/api/users" })
  .get("/me", (ctx) => getCurrentUser(user(ctx).id))
  .get("/", (ctx) => {
    requireMultiUser();
    requireAdmin(user(ctx));
    return listUsers();
  })
  .patch(
    "/:id/role",
    (ctx) => {
      requireMultiUser();
      requireAdmin(user(ctx));
      return setUserRole(Number(ctx.params.id), ctx.body.role);
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ role: t.Union([t.Literal("admin"), t.Literal("collaborator")]) }),
    }
  )
  .delete(
    "/:id",
    (ctx) => {
      requireMultiUser();
      requireAdmin(user(ctx));
      return deleteUser(Number(ctx.params.id));
    },
    { params: t.Object({ id: t.String() }) }
  );
