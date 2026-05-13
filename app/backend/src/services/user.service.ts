/**
 * User management — exposes the Profile table as users. On single-user
 * deployments this is a degenerate set of one (the local admin).
 */
import { eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { profile } from "../db/schema.ts";

export async function listUsers() {
  const db = getDb();
  return db.select().from(profile);
}

export async function getCurrentUser(userId: string) {
  const db = getDb();
  const rows = await db.select().from(profile).where(eq(profile.userId, userId)).limit(1);
  return rows[0] ?? null;
}

export async function setUserRole(id: number, role: "admin" | "collaborator") {
  const db = getDb();
  await db.update(profile).set({ role }).where(eq(profile.id, id));
  return { success: true };
}

export async function deleteUser(id: number) {
  const db = getDb();
  await db.delete(profile).where(eq(profile.id, id));
  return { success: true };
}
