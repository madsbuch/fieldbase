/**
 * Coding rules — domain conventions ("country codes must be ISO-2 uppercase")
 * checked by quality assessments. Pure CRUD; evaluation lives in
 * quality-assessment.service.ts.
 */
import { desc, eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { codingRules, ruleViolations } from "../db/schema.ts";

export async function listCodingRules() {
  const db = getDb();
  return db.select().from(codingRules).orderBy(desc(codingRules.createdAt));
}

export async function getCodingRule(id: number) {
  const db = getDb();
  const rows = await db.select().from(codingRules).where(eq(codingRules.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function createCodingRule(description: string) {
  const db = getDb();
  const rows = await db.insert(codingRules).values({ description }).returning();
  return rows[0];
}

export async function updateCodingRule(id: number, description: string) {
  const db = getDb();
  const rows = await db
    .update(codingRules)
    .set({ description })
    .where(eq(codingRules.id, id))
    .returning();
  return rows[0];
}

export async function deleteCodingRule(id: number) {
  const db = getDb();
  await db.delete(codingRules).where(eq(codingRules.id, id));
  return { success: true };
}

export async function listViolationsForRule(ruleId: number) {
  const db = getDb();
  return db.select().from(ruleViolations).where(eq(ruleViolations.codingRuleId, ruleId));
}
