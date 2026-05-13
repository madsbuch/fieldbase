/**
 * Quality assessment: an LLM walks a single entity against the active coding
 * rules and records violations. The agentic loop with tool calls (lookup
 * schema, fetch related rows, etc.) lands here in a future session.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { qualityAssessments, qualityAssessmentMessages, ruleViolations } from "../db/schema.ts";
import { config } from "../config.ts";

export interface QaRowStatus {
  status: string;
  errorCount: number;
  warningCount: number;
  isStale: boolean;
}

export async function getStats() {
  const db = getDb();
  const all = await db.select().from(qualityAssessments);
  const passing = all.filter((r) => r.status === "passed").length;
  const failing = all.filter((r) => r.status === "issues_found").length;
  const unchecked = 0; // requires diffing workspace tables vs assessments — TODO
  return { total: all.length, passing, failing, unchecked };
}

export async function listAssessments(limit = 200) {
  const db = getDb();
  return db
    .select()
    .from(qualityAssessments)
    .orderBy(desc(qualityAssessments.createdAt))
    .limit(limit);
}

export async function getAssessment(id: number) {
  const db = getDb();
  const rows = await db
    .select()
    .from(qualityAssessments)
    .where(eq(qualityAssessments.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function getAssessmentMessages(id: number) {
  const db = getDb();
  return db
    .select()
    .from(qualityAssessmentMessages)
    .where(eq(qualityAssessmentMessages.qualityAssessmentId, id));
}

/**
 * Kick off an assessment. Currently inserts a "running" row and returns —
 * the actual evaluation happens once the agentic-loop runner is ported.
 */
export async function triggerAssessment(table: string, rowId: number) {
  const db = getDb();
  const rows = await db
    .insert(qualityAssessments)
    .values({
      tableName: table,
      rowId,
      status: "running",
      model: config.models.qualityAssessment,
    })
    .returning();
  return rows[0];
}

export async function getViolationsForEntity(table: string, rowId: number) {
  const db = getDb();
  return db
    .select()
    .from(ruleViolations)
    .where(and(eq(ruleViolations.tableName, table), eq(ruleViolations.rowId, rowId)));
}

/**
 * Batch lookup of QA status keyed by row id, used by the data editor to draw
 * a per-row pass/fail badge. For each row we surface the *latest* assessment
 * plus its violation counts. Rows with no assessment are simply absent from
 * the returned record — the UI renders a "run QA" affordance for those.
 *
 * `isStale` would compare the row's updated-at against the assessment's
 * createdAt, but workspace tables don't carry a uniform updated-at column, so
 * we return false for now and revisit when we add one.
 */
export async function getRowStatuses(
  table: string,
  rowIds: number[]
): Promise<Record<number, QaRowStatus>> {
  if (rowIds.length === 0) return {};
  const db = getDb();
  const assessments = await db
    .select()
    .from(qualityAssessments)
    .where(
      and(eq(qualityAssessments.tableName, table), inArray(qualityAssessments.rowId, rowIds))
    )
    .orderBy(desc(qualityAssessments.createdAt));

  const latest = new Map<number, typeof assessments[number]>();
  for (const a of assessments) {
    if (!latest.has(a.rowId)) latest.set(a.rowId, a);
  }
  const assessmentIds = Array.from(latest.values()).map((a) => a.id);
  const violations =
    assessmentIds.length === 0
      ? []
      : await db
          .select()
          .from(ruleViolations)
          .where(inArray(ruleViolations.qualityAssessmentId, assessmentIds));

  const errsByAssessment = new Map<number, number>();
  const warnsByAssessment = new Map<number, number>();
  for (const v of violations) {
    if (v.severity === "error") {
      errsByAssessment.set(v.qualityAssessmentId, (errsByAssessment.get(v.qualityAssessmentId) ?? 0) + 1);
    } else if (v.severity === "warning") {
      warnsByAssessment.set(v.qualityAssessmentId, (warnsByAssessment.get(v.qualityAssessmentId) ?? 0) + 1);
    }
  }

  const out: Record<number, QaRowStatus> = {};
  for (const [rowId, a] of latest) {
    out[rowId] = {
      status: a.status,
      errorCount: errsByAssessment.get(a.id) ?? 0,
      warningCount: warnsByAssessment.get(a.id) ?? 0,
      isStale: false,
    };
  }
  return out;
}
