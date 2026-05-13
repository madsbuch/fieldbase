/**
 * Auth modes:
 *  - "single"  → no JWT. One implicit local user. Used by desktop and any web
 *                deployment that doesn't need multi-user.
 *  - "jwt"     → verify a bearer JWT against a JWKS URL (Supabase/Auth0/etc).
 *                Required when multi-user/OAuth capabilities are enabled.
 */
import { Elysia } from "elysia";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { eq } from "drizzle-orm";
import { config, capabilities, mode } from "./config.ts";
import { getDb } from "./db/index.ts";
import { profile } from "./db/schema.ts";

export type UserRole = "admin" | "collaborator";

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
}

const SINGLE_USER: AuthUser = {
  id: "local-user",
  email: "local@fieldbase",
  role: "admin",
};

const PUBLIC_PATHS: { path: string; exact: boolean }[] = [
  { path: "/.well-known/", exact: false },
  { path: "/oauth/", exact: false },
  { path: "/health", exact: true },
  { path: "/mcp", exact: true },
];

function isPublicPath(url: string | undefined): boolean {
  if (url === undefined) return false;
  try {
    const path = new URL(url).pathname;
    return PUBLIC_PATHS.some((p) => (p.exact ? path === p.path : path.startsWith(p.path)));
  } catch {
    return false;
  }
}

const jwks =
  config.auth.mode === "jwt" && config.auth.jwksUrl !== undefined
    ? createRemoteJWKSet(new URL(config.auth.jwksUrl))
    : null;

async function getUserRole(userId: string): Promise<UserRole> {
  const db = getDb();
  const result = await db
    .select({ role: profile.role })
    .from(profile)
    .where(eq(profile.userId, userId))
    .limit(1);
  const row = result[0];
  if (row !== undefined && row.role === "admin") return "admin";
  return "collaborator";
}

export const authPlugin = new Elysia({ name: "auth" }).derive(
  { as: "global" },
  async ({ headers, request }) => {
    if (isPublicPath(request.url)) {
      const publicUser: AuthUser = { id: "__public__", email: "", role: "collaborator" };
      return { user: publicUser };
    }

    if (config.auth.mode === "single" || !capabilities.multiUser) {
      return { user: SINGLE_USER };
    }

    if (jwks === null) {
      throw new Error("Server misconfigured: JWKS_URL required when AUTH_MODE=jwt");
    }

    const authorization = headers["authorization"];
    if (authorization === undefined || !authorization.startsWith("Bearer ")) {
      throw new Error("Unauthorized");
    }

    const token = authorization.slice(7);
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: config.auth.issuer,
      });
      const userId = typeof payload.sub === "string" ? payload.sub : "";
      const role = await getUserRole(userId);
      return {
        user: {
          id: userId,
          email: typeof payload.email === "string" ? payload.email : "",
          role,
        } satisfies AuthUser,
      };
    } catch (err) {
      throw new Error("Invalid token", { cause: err });
    }
  }
);

export function requireAdmin(user: AuthUser): void {
  if (user.role !== "admin") {
    throw new Error("Forbidden: admin role required");
  }
}

export { mode };
