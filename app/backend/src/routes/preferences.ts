/**
 * Per-user UI preferences (column widths, sort orders, etc). Keyed by user
 * id + preference key. On single-user deployments the same store works for
 * the implicit local user.
 */
import { Elysia, t } from "elysia";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { userPreferences } from "../db/schema.ts";
import type { AuthUser } from "../auth.ts";

function user(ctx: unknown): AuthUser {
  if (typeof ctx === "object" && ctx !== null && "user" in ctx) {
    return (ctx as { user: AuthUser }).user;
  }
  throw new Error("Unauthorized");
}

export const preferencesRoutes = new Elysia({ prefix: "/api/preferences" })
  .get(
    "/:key",
    async (ctx) => {
      const u = user(ctx);
      const db = getDb();
      const rows = await db
        .select()
        .from(userPreferences)
        .where(
          and(eq(userPreferences.userId, u.id), eq(userPreferences.preferenceKey, ctx.params.key))
        )
        .limit(1);
      return { value: rows[0]?.preferenceValue ?? null };
    },
    { params: t.Object({ key: t.String() }) }
  )
  .put(
    "/:key",
    async (ctx) => {
      const u = user(ctx);
      const db = getDb();
      const existing = await db
        .select()
        .from(userPreferences)
        .where(
          and(eq(userPreferences.userId, u.id), eq(userPreferences.preferenceKey, ctx.params.key))
        )
        .limit(1);
      if (existing.length === 0) {
        await db
          .insert(userPreferences)
          .values({ userId: u.id, preferenceKey: ctx.params.key, preferenceValue: ctx.body.value });
      } else {
        await db
          .update(userPreferences)
          .set({ preferenceValue: ctx.body.value })
          .where(
            and(eq(userPreferences.userId, u.id), eq(userPreferences.preferenceKey, ctx.params.key))
          );
      }
      return { success: true };
    },
    { params: t.Object({ key: t.String() }), body: t.Object({ value: t.Unknown() }) }
  );
