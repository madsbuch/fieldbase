/**
 * Enrichment rules — user-authored scripts that fill in derived/lookup fields
 * across rows of a workspace table. Each rule has a target table, optional
 * row-filter SQL ("condition"), and a sandboxed JS script.
 *
 * Actually executing scripts is in enrichment-executor.ts (TODO port — the
 * original uses @sebastianwessel/quickjs to sandbox).
 */
import { desc, eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { enrichmentRules, enrichmentRuns } from "../db/schema.ts";
import { isWorkspaceTable } from "../db/introspect.ts";
import { execRaw, qualifyTable } from "../db/raw.ts";
import { executeEnrichmentScript } from "./enrichment-executor.ts";

export async function listEnrichmentRules() {
  const db = getDb();
  return db.select().from(enrichmentRules).orderBy(desc(enrichmentRules.createdAt));
}

export async function createEnrichmentRule(input: {
  name: string;
  description: string;
  tableName: string;
  condition?: string;
  script: string;
}) {
  const db = getDb();
  const rows = await db
    .insert(enrichmentRules)
    .values({
      name: input.name,
      description: input.description,
      tableName: input.tableName,
      condition: input.condition ?? null,
      script: input.script,
    })
    .returning();
  return rows[0];
}

export async function updateEnrichmentRule(
  id: number,
  patch: Partial<{
    name: string;
    description: string;
    tableName: string;
    condition: string | null;
    script: string;
    enabled: boolean;
  }>
) {
  const db = getDb();
  const rows = await db
    .update(enrichmentRules)
    .set(patch)
    .where(eq(enrichmentRules.id, id))
    .returning();
  return rows[0];
}

export async function deleteEnrichmentRule(id: number) {
  const db = getDb();
  await db.delete(enrichmentRules).where(eq(enrichmentRules.id, id));
  return { success: true };
}

export async function startEnrichmentRun(ruleId: number) {
  const db = getDb();
  const rule = (
    await db.select().from(enrichmentRules).where(eq(enrichmentRules.id, ruleId)).limit(1)
  )[0];
  if (rule === undefined) throw new Error(`Enrichment rule ${ruleId} not found`);
  if (!(await isWorkspaceTable(rule.tableName))) {
    throw new Error(`Rule targets unknown table: ${rule.tableName}`);
  }

  const inserted = await db
    .insert(enrichmentRuns)
    .values({ enrichmentRuleId: ruleId, status: "running" })
    .returning();
  const run = inserted[0];
  if (run === undefined) throw new Error("Failed to create enrichment run row");

  // Fire-and-forget execution — the run row is updated as each row is processed.
  void executeRunInBackground(run.id, rule.tableName, rule.script, rule.condition);
  return run;
}

/**
 * Resolve the rows the rule applies to, then run the script for each. Captures
 * counts and per-row errors on the EnrichmentRuns row. Intended for the
 * background path; the foreground response returns immediately on a "running"
 * row.
 */
async function executeRunInBackground(
  runId: number,
  table: string,
  script: string,
  condition: string | null
): Promise<void> {
  const db = getDb();
  const logs: string[] = [];
  const errors: Array<{ rowId: number; message: string }> = [];
  let enrichedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;
  try {
    const whereClause = condition === null || condition.trim() === "" ? "" : `WHERE ${condition}`;
    const rows = await execRaw<Record<string, unknown>>(
      `SELECT * FROM ${qualifyTable(table)} ${whereClause}`,
      []
    );

    await db
      .update(enrichmentRuns)
      .set({ totalRows: rows.length })
      .where(eq(enrichmentRuns.id, runId));

    for (const row of rows) {
      const rowId = Number(row["id"] ?? -1);
      if (!Number.isFinite(rowId) || rowId < 0) {
        skippedCount++;
        continue;
      }
      const result = await executeEnrichmentScript(script, row, table, rowId);
      logs.push(...result.logs);
      if (result.error !== undefined) {
        errorCount++;
        errors.push({ rowId, message: result.error });
        continue;
      }
      if (result.proposed) {
        enrichedCount++;
      } else {
        skippedCount++;
      }
    }

    await db
      .update(enrichmentRuns)
      .set({
        status: "completed",
        finishedAt: new Date().toISOString(),
        enrichedCount,
        skippedCount,
        errorCount,
        errors: errors.length > 0 ? errors : null,
        logs: logs.length > 0 ? logs : null,
      })
      .where(eq(enrichmentRuns.id, runId));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[enrichment] run ${runId} failed:`, message);
    await db
      .update(enrichmentRuns)
      .set({
        status: "failed",
        finishedAt: new Date().toISOString(),
        errors: [{ rowId: -1, message }],
      })
      .where(eq(enrichmentRuns.id, runId));
  }
}

export async function listEnrichmentRuns(ruleId?: number) {
  const db = getDb();
  if (ruleId !== undefined) {
    return db
      .select()
      .from(enrichmentRuns)
      .where(eq(enrichmentRuns.enrichmentRuleId, ruleId))
      .orderBy(desc(enrichmentRuns.startedAt));
  }
  return db.select().from(enrichmentRuns).orderBy(desc(enrichmentRuns.startedAt));
}
