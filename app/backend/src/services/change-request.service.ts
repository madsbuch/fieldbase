/**
 * Change request lifecycle: create → (optional gates) → approve/reject.
 *
 * Approving a CR translates its payload into a CREATE/UPDATE/DELETE on the
 * target workspace table. The original glorad service additionally runs gate
 * evaluations on creation; that's wired in via `evaluateGatesForChangeRequest`
 * (stubbed for now — fills in once gate-evaluator is ported).
 */
import { and, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "../db/index.ts";
import { changeRequestEvidence, changeRequests, evidenceCatalog, profile } from "../db/schema.ts";
import {
  buildDataFromFields,
  type ChangeRequestPayloadType,
} from "@fieldbase/shared/codecs/change-request";
import { isWorkspaceTable } from "../db/introspect.ts";
import { execRaw, placeholder, qualifyTable } from "../db/raw.ts";
import { getOrCreateProfileId } from "./profile.service.ts";
import { evaluateGatesForChangeRequest } from "./gate-evaluator.service.ts";

export async function listChangeRequests(status?: string) {
  const db = getDb();
  const proposer = alias(profile, "proposer");
  const where = status !== undefined && status !== "" ? eq(changeRequests.status, status) : undefined;
  return db
    .select({
      id: changeRequests.id,
      createdAt: changeRequests.createdAt,
      payload: changeRequests.payload,
      proposedByProfileId: changeRequests.proposedByProfileId,
      acceptedByProfileId: changeRequests.acceptedByProfileId,
      comment: changeRequests.comment,
      status: changeRequests.status,
      rowId: changeRequests.rowId,
      table: changeRequests.table,
      proposedByKind: changeRequests.proposedByKind,
      proposedByName: proposer.name,
    })
    .from(changeRequests)
    .leftJoin(proposer, eq(changeRequests.proposedByProfileId, proposer.id))
    .where(where)
    .orderBy(desc(changeRequests.createdAt));
}

export async function listChangeRequestEvidence(crId: number) {
  const db = getDb();
  return db
    .select({
      id: changeRequestEvidence.id,
      changeRequestId: changeRequestEvidence.changeRequestId,
      evidenceId: changeRequestEvidence.evidenceId,
      comment: changeRequestEvidence.comment,
      fieldJustifications: changeRequestEvidence.fieldJustifications,
      createdAt: changeRequestEvidence.createdAt,
      title: evidenceCatalog.title,
      url: evidenceCatalog.url,
    })
    .from(changeRequestEvidence)
    .innerJoin(evidenceCatalog, eq(changeRequestEvidence.evidenceId, evidenceCatalog.id))
    .where(eq(changeRequestEvidence.changeRequestId, crId))
    .orderBy(desc(changeRequestEvidence.createdAt));
}

export async function getChangeRequest(id: number) {
  const db = getDb();
  const rows = await db
    .select()
    .from(changeRequests)
    .where(eq(changeRequests.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function createChangeRequest(
  payload: ChangeRequestPayloadType,
  userId: string,
  userEmail: string | undefined,
  comment: string | undefined,
  proposedByKind: "human" | "agent" = "human"
) {
  const db = getDb();
  const profileId = await getOrCreateProfileId(userId, userEmail);

  const targetTable =
    payload.action === "UPDATE" ? payload.table ?? null : payload.table;

  if (targetTable !== null && !(await isWorkspaceTable(targetTable))) {
    throw new Error(`Invalid target table: ${targetTable}`);
  }

  const rowId =
    payload.action === "UPDATE"
      ? payload.id
      : payload.action === "MERGE"
        ? payload.targetId
        : null;

  const rows = await db
    .insert(changeRequests)
    .values({
      payload,
      proposedByProfileId: profileId,
      proposedByKind,
      rowId,
      table: targetTable,
      comment: comment ?? null,
    })
    .returning();

  const cr = rows[0];

  // Kick off gate evaluation in the background. It writes results and may
  // auto-approve via the workspace setting. We don't await it because the
  // create-CR API returns synchronously; failures land in GateRuns.
  if (cr !== undefined) {
    void evaluateGatesForChangeRequest(cr.id).catch((err: unknown) => {
      console.error(`[change-request] gate evaluation failed for CR ${cr.id}:`, err);
    });
  }

  return cr;
}

export async function updateChangeRequestPayload(
  id: number,
  payload: ChangeRequestPayloadType
) {
  const db = getDb();
  const rows = await db
    .update(changeRequests)
    .set({ payload })
    .where(eq(changeRequests.id, id))
    .returning();
  return rows[0] ?? null;
}

export async function approveChangeRequest(
  id: number,
  userId: string,
  userEmail: string | undefined
) {
  const db = getDb();
  const cr = await getChangeRequest(id);
  if (cr === null) throw new Error("Change request not found");
  if (cr.status !== "pending") throw new Error(`CR is ${cr.status}, not pending`);

  const payload = cr.payload as ChangeRequestPayloadType;
  await applyChangeRequest(payload);

  const accepterId = await getOrCreateProfileId(userId, userEmail);
  const rows = await db
    .update(changeRequests)
    .set({ status: "approved", acceptedByProfileId: accepterId })
    .where(eq(changeRequests.id, id))
    .returning();
  return rows[0];
}

export async function rejectChangeRequest(
  id: number,
  userId: string,
  userEmail: string | undefined,
  reason: string | undefined
) {
  const db = getDb();
  const accepterId = await getOrCreateProfileId(userId, userEmail);
  const rows = await db
    .update(changeRequests)
    .set({
      status: "rejected",
      acceptedByProfileId: accepterId,
      comment: reason ?? null,
    })
    .where(and(eq(changeRequests.id, id), eq(changeRequests.status, "pending")))
    .returning();
  return rows[0] ?? null;
}

async function applyChangeRequest(payload: ChangeRequestPayloadType): Promise<void> {
  if (payload.action === "CREATE") {
    const data = buildDataFromFields(payload.item);
    const cols = Object.keys(data);
    const params = Object.values(data) as (string | number | null)[];
    const colList = cols.map((c) => `"${c}"`).join(", ");
    const placeholders = cols.map((_, i) => placeholder(i + 1)).join(", ");
    await execRaw(
      `INSERT INTO ${qualifyTable(payload.table)} (${colList}) VALUES (${placeholders})`,
      params
    );
    return;
  }
  if (payload.action === "UPDATE") {
    if (payload.table === undefined) throw new Error("UPDATE payload missing table");
    const data = buildDataFromFields(payload.updates);
    const cols = Object.keys(data);
    if (cols.length === 0) return;
    const params: (string | number | null)[] = [];
    const setExprs: string[] = [];
    for (const c of cols) {
      params.push(data[c] as string | number | null);
      setExprs.push(`"${c}" = ${placeholder(params.length)}`);
    }
    params.push(payload.id);
    await execRaw(
      `UPDATE ${qualifyTable(payload.table)} SET ${setExprs.join(", ")} ` +
        `WHERE id = ${placeholder(params.length)}`,
      params
    );
    return;
  }
  if (payload.action === "MERGE") {
    // Merge applies the resolved values to the target, then deletes the source.
    const data: Record<string, string | number | null> = {};
    for (const fr of payload.fieldResolutions) data[fr.fieldName] = fr.resolvedValue;
    const cols = Object.keys(data);
    if (cols.length > 0) {
      const params: (string | number | null)[] = [];
      const setExprs: string[] = [];
      for (const c of cols) {
        params.push(data[c] ?? null);
        setExprs.push(`"${c}" = ${placeholder(params.length)}`);
      }
      params.push(payload.targetId);
      await execRaw(
        `UPDATE ${qualifyTable(payload.table)} SET ${setExprs.join(", ")} ` +
          `WHERE id = ${placeholder(params.length)}`,
        params
      );
    }
    await execRaw(
      `DELETE FROM ${qualifyTable(payload.table)} WHERE id = ${placeholder(1)}`,
      [payload.sourceId]
    );
  }
}

void profile;
