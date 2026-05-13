/**
 * Migration endpoints. Migrations NEVER run implicitly — the user (or the CI
 * for hosted deployments) has to opt in. Web deployments should restrict /run
 * to admins (the route enforces auth via the authPlugin chain it's mounted
 * under; capability checks happen in the service when relevant).
 */
import { Elysia } from "elysia";
import { getMigrationStatus, runMigrations } from "../services/migration.service.ts";
import { isReady } from "../db/index.ts";
import { config } from "../config.ts";
import type { AuthUser } from "../auth.ts";

function user(ctx: unknown): AuthUser {
  if (typeof ctx === "object" && ctx !== null && "user" in ctx) {
    return (ctx as { user: AuthUser }).user;
  }
  throw new Error("Unauthorized");
}

export const migrationRoutes = new Elysia({ prefix: "/api/migrations" })
  .get("/status", async () => {
    if (!isReady()) {
      return { error: "Database is not connected", state: "not-ready" as const };
    }
    return getMigrationStatus();
  })
  .post("/run", async (ctx) => {
    if (config.auth.mode === "jwt") {
      const u = user(ctx);
      if (u.role !== "admin") throw new Error("Forbidden: admin role required to run migrations");
    }
    return runMigrations();
  });
