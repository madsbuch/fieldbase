import { eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { profile } from "../db/schema.ts";

export async function getOrCreateProfileId(
  userId: string,
  email: string | undefined
): Promise<number> {
  const db = getDb();
  const existing = await db
    .select({ id: profile.id })
    .from(profile)
    .where(eq(profile.userId, userId))
    .limit(1);
  const row = existing[0];
  if (row !== undefined) return row.id;

  const inserted = await db
    .insert(profile)
    .values({ userId, name: email ?? null })
    .returning({ id: profile.id });
  const created = inserted[0];
  if (created === undefined) throw new Error("Failed to create profile");
  return created.id;
}

export async function getProfileRole(userId: string): Promise<"admin" | "collaborator"> {
  const db = getDb();
  const rows = await db
    .select({ role: profile.role })
    .from(profile)
    .where(eq(profile.userId, userId))
    .limit(1);
  return rows[0]?.role === "admin" ? "admin" : "collaborator";
}
