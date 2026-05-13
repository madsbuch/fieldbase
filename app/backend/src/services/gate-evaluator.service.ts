/**
 * Evaluate gates against a change request by driving the agent-runner with a
 * focused system prompt + the CR/entity/evidence context. Each gate is
 * evaluated independently (in parallel); results are upserted to
 * ChangeRequestGateResults; a GateRuns row is logged per attempt for audit.
 *
 * If every applicable gate passes and the table's auto-accept setting is on,
 * the change request is auto-approved.
 */
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { ChangeRequestPayload } from "@fieldbase/shared/codecs/change-request";
import { config } from "../config.ts";
import { getDb } from "../db/index.ts";
import {
  changeRequestEvidence,
  changeRequestGateResults,
  evidenceCatalog,
  gateRuns,
  gates as gatesTable,
} from "../db/schema.ts";
import { fetchEntityRow, runAgentLoop } from "./agent-runner.service.ts";
import { listEntityEvidence } from "./entity.service.ts";
import {
  approveChangeRequest,
  getChangeRequest,
} from "./change-request.service.ts";

const GateModel = config.models.gateEval;

/** Render a scalar (or DELETE token) for the human-readable CR description. */
function formatScalar(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    return String(v);
  }
  if (typeof v === "object" && "deleteToken" in (v as Record<string, unknown>)) {
    return "(delete)";
  }
  try {
    return JSON.stringify(v);
  } catch {
    return "(unrenderable)";
  }
}

const GateVerdict = z.object({
  status: z.union([z.literal("passed"), z.literal("failed"), z.literal("not_applicable")]),
  explanation: z.string(),
});

type GateVerdict = z.infer<typeof GateVerdict>;

interface GateRecord {
  id: number;
  description: string;
  tables: string[] | null;
}

interface CrEvidenceRow {
  evidenceId: number;
  title: string;
  url: string | null;
  comment: string | null;
}

async function listGatesAffectingTable(table: string): Promise<GateRecord[]> {
  const all = await getDb().select().from(gatesTable);
  return all
    .filter((g) => g.tables === null || g.tables.length === 0 || g.tables.includes(table))
    .map((g) => ({ id: g.id, description: g.description, tables: g.tables }));
}

async function listCrEvidence(crId: number): Promise<CrEvidenceRow[]> {
  const rows = await getDb()
    .select({
      evidenceId: changeRequestEvidence.evidenceId,
      comment: changeRequestEvidence.comment,
      title: evidenceCatalog.title,
      url: evidenceCatalog.url,
    })
    .from(changeRequestEvidence)
    .innerJoin(evidenceCatalog, eq(changeRequestEvidence.evidenceId, evidenceCatalog.id))
    .where(eq(changeRequestEvidence.changeRequestId, crId));
  return rows.map((r) => ({
    evidenceId: r.evidenceId,
    title: r.title,
    url: r.url,
    comment: r.comment,
  }));
}

async function upsertGateResult(
  crId: number,
  gateId: number,
  status: GateVerdict["status"],
  explanation: string
): Promise<void> {
  const db = getDb();
  const existing = await db
    .select({ id: changeRequestGateResults.id })
    .from(changeRequestGateResults)
    .where(
      and(
        eq(changeRequestGateResults.changeRequestId, crId),
        eq(changeRequestGateResults.gateId, gateId)
      )
    )
    .limit(1);
  if (existing.length === 0) {
    await db
      .insert(changeRequestGateResults)
      .values({ changeRequestId: crId, gateId, status, explanation });
  } else {
    await db
      .update(changeRequestGateResults)
      .set({ status, explanation })
      .where(eq(changeRequestGateResults.id, existing[0]!.id));
  }
}

async function isAutoAcceptEnabledForTable(table: string): Promise<boolean> {
  const db = getDb();
  const rows = await db
    .select()
    .from((await import("../db/schema.ts")).workspaceSettings)
    .where(eq((await import("../db/schema.ts")).workspaceSettings.key, "autoAcceptTables"))
    .limit(1);
  const v = rows[0]?.value;
  if (Array.isArray(v)) return v.includes(table);
  return false;
}

const GATE_SYSTEM_MESSAGE = `You evaluate a change request against a single verification gate for a research database.

You have read-only tools available:
- get_schema_info — table-level overview with FK edges
- describe_table — column-level detail
- execute_sql_query — read-only SELECT to verify references or inspect related data
- search_evidence — substring match on evidence catalog
- search_evidence_semantic — vector search over evidence text

Use them to gather context before deciding. Decide one of:
- "passed" — the change request satisfies this gate
- "failed" — the change request does NOT satisfy this gate
- "not_applicable" — the gate is irrelevant to this change

When done, respond with JSON only (no tool calls):
{ "status": "passed"|"failed"|"not_applicable", "explanation": "<1-2 sentence explanation>" }`;

async function evaluateSingleGate(
  changeRequestId: number,
  gate: GateRecord,
  crDescription: string,
  entityDescription: string,
  evidenceDescription: string,
  entityTable: string,
  entityRowId: number | undefined
): Promise<{ gateId: number; verdict: GateVerdict }> {
  const userMessage = `## Gate to Evaluate

${gate.description}

## Change Request

${crDescription}
${entityDescription}
## Linked Evidence

${evidenceDescription}`;

  const start = Date.now();
  try {
    const result = await runAgentLoop({
      model: GateModel,
      systemMessage: GATE_SYSTEM_MESSAGE,
      userMessage,
      entityTableName: entityTable,
      ...(entityRowId === undefined ? {} : { entityRowId }),
      maxToolRounds: 5,
      promptCacheKey: "gate-eval-v1",
    });

    if (result.content === null) {
      throw new Error("Agent did not produce a final response within the tool-call budget");
    }

    const cleaned = result.content
      .replace(/^```(?:json)?\s*\n?/i, "")
      .replace(/\n?```\s*$/i, "");
    const verdict = GateVerdict.parse(JSON.parse(cleaned));

    await getDb()
      .insert(gateRuns)
      .values({
        changeRequestId,
        gateId: gate.id,
        model: GateModel,
        messages: result.messages,
        response: verdict,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        totalTokens: result.totalTokens,
        durationMs: result.durationMs,
      })
      .catch((logErr: unknown) => {
        console.error(`[gate-eval] log insert failed for CR ${changeRequestId}:`, logErr);
      });

    return { gateId: gate.id, verdict };
  } catch (err) {
    await getDb()
      .insert(gateRuns)
      .values({
        changeRequestId,
        gateId: gate.id,
        model: GateModel,
        messages: [],
        durationMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      })
      .catch((logErr: unknown) => {
        console.error(`[gate-eval] log insert failed for CR ${changeRequestId}:`, logErr);
      });
    throw err;
  }
}

export interface GateResultRow {
  gateId: number;
  status: GateVerdict["status"];
  explanation: string;
}

export async function evaluateGatesForChangeRequest(
  changeRequestId: number
): Promise<GateResultRow[]> {
  const cr = await getChangeRequest(changeRequestId);
  if (cr === null) throw new Error(`Change request not found: ${changeRequestId}`);

  const payload = ChangeRequestPayload.parse(cr.payload);
  const crTable =
    payload.action === "UPDATE" ? payload.table ?? "unknown" : payload.table;
  const crRowId: number | undefined =
    payload.action === "UPDATE"
      ? payload.id
      : payload.action === "MERGE"
        ? payload.targetId
        : undefined;
  const crFields: Array<{ fieldName: string; old?: unknown; new: unknown }> =
    payload.action === "CREATE"
      ? payload.item
      : payload.action === "UPDATE"
        ? payload.updates
        : [];

  const applicableGates = await listGatesAffectingTable(crTable);
  if (applicableGates.length === 0) return [];

  const fieldChanges = crFields
    .map((f) => `  - ${f.fieldName}: "${formatScalar(f.old)}" → "${formatScalar(f.new)}"`)
    .join("\n");

  const crDescription = [
    `Action: ${payload.action}`,
    `Table: ${crTable}`,
    payload.action === "UPDATE" && crRowId !== undefined ? `Row ID: ${crRowId}` : null,
    cr.comment !== null && cr.comment !== "" ? `Comment: ${cr.comment}` : null,
    `Field changes:\n${fieldChanges}`,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  const entityRow =
    crTable !== "" && crRowId !== undefined
      ? await fetchEntityRow(crTable, crRowId)
      : null;
  const entityDescription =
    entityRow !== null
      ? `\n## Current Entity State\n\n\`\`\`json\n${JSON.stringify(entityRow, null, 2)}\n\`\`\`\n`
      : "";

  const crEvidence = await listCrEvidence(changeRequestId);
  const entityEvidence =
    crTable !== "" && crRowId !== undefined
      ? await listEntityEvidence(crTable, crRowId)
      : [];

  const crEvidenceLines =
    crEvidence.length > 0
      ? crEvidence
          .map((e) => `- "${e.title}" (${e.url ?? "no URL"})${e.comment === null || e.comment === "" ? "" : ` — ${e.comment}`}`)
          .join("\n")
      : null;

  const crEvidenceIds = new Set(crEvidence.map((e) => e.evidenceId));
  const additionalEntityEvidence = entityEvidence.filter((e) => !crEvidenceIds.has(e.id));
  const entityEvidenceLines =
    additionalEntityEvidence.length > 0
      ? additionalEntityEvidence
          .map((e) => `- "${e.title}" (${e.url ?? "no URL"})${e.linkComment === null || e.linkComment === "" ? "" : ` — ${e.linkComment}`}`)
          .join("\n")
      : null;

  let evidenceDescription: string;
  if (crEvidenceLines !== null && entityEvidenceLines !== null) {
    evidenceDescription = `### Evidence on this Change Request\n\n${crEvidenceLines}\n\n### Evidence from prior changes to this entity\n\n${entityEvidenceLines}`;
  } else if (crEvidenceLines !== null) {
    evidenceDescription = crEvidenceLines;
  } else if (entityEvidenceLines !== null) {
    evidenceDescription = `### Evidence from prior changes to this entity\n\n${entityEvidenceLines}`;
  } else {
    evidenceDescription = "No evidence linked.";
  }

  const results = await Promise.allSettled(
    applicableGates.map((gate) =>
      evaluateSingleGate(
        changeRequestId,
        gate,
        crDescription,
        entityDescription,
        evidenceDescription,
        crTable,
        crRowId
      )
    )
  );

  for (const r of results) {
    if (r.status === "fulfilled") {
      await upsertGateResult(
        changeRequestId,
        r.value.gateId,
        r.value.verdict.status,
        r.value.verdict.explanation
      );
    }
  }

  // Fetch the final state of all gate results for this CR.
  const stored = await getDb()
    .select()
    .from(changeRequestGateResults)
    .where(eq(changeRequestGateResults.changeRequestId, changeRequestId));

  const summary: GateResultRow[] = stored.map((r) => ({
    gateId: r.gateId,
    status: r.status as GateVerdict["status"],
    explanation: r.explanation,
  }));

  // Auto-accept when every gate passes (or is not_applicable) and the table opts in.
  if (summary.length > 0) {
    const anyFailed = summary.some((r) => r.status === "failed");
    if (!anyFailed && (await isAutoAcceptEnabledForTable(crTable))) {
      try {
        await approveChangeRequest(
          changeRequestId,
          "system:auto-accept",
          "auto-accept@system"
        );
        console.log(
          `[auto-accept] CR ${changeRequestId} auto-accepted (all gates passed for table ${crTable})`
        );
      } catch (err) {
        console.error(`[auto-accept] CR ${changeRequestId} failed:`, err);
      }
    }
  }

  return summary;
  void inArray;
}
