/**
 * Gates — rules that must pass before a change request can be approved.
 * Each gate is a natural-language description plus a list of tables it
 * applies to; an LLM evaluates the gate against a CR's payload (the
 * evaluation lives in gate-evaluator.service.ts).
 */
import { desc, eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { gates, changeRequestGateResults, gateRuns } from "../db/schema.ts";

export async function listGates() {
  const db = getDb();
  return db.select().from(gates).orderBy(desc(gates.createdAt));
}

export async function createGate(description: string, tables: string[] | null) {
  const db = getDb();
  const rows = await db
    .insert(gates)
    .values({ description, tables: tables as never })
    .returning();
  return rows[0];
}

export async function updateGate(id: number, description: string, tables: string[] | null) {
  const db = getDb();
  const rows = await db
    .update(gates)
    .set({ description, tables: tables })
    .where(eq(gates.id, id))
    .returning();
  return rows[0];
}

export async function deleteGate(id: number) {
  const db = getDb();
  await db.delete(gates).where(eq(gates.id, id));
  return { success: true };
}

export async function listGateResultsForChangeRequest(changeRequestId: number) {
  const db = getDb();
  return db
    .select()
    .from(changeRequestGateResults)
    .where(eq(changeRequestGateResults.changeRequestId, changeRequestId));
}

export async function listGateRuns(limit = 100) {
  const db = getDb();
  return db.select().from(gateRuns).orderBy(desc(gateRuns.createdAt)).limit(limit);
}
