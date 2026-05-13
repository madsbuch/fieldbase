/**
 * Per-entity queries — given a (table, rowId) the user clicked into, find:
 *   - every change request that touched it (CREATE via row_id, UPDATE via
 *     payload.id, MERGE via payload.targetId)
 *   - every evidence catalog item linked to one of those change requests
 *
 * The JSON-extraction expression is dialect-specific:
 *   PG:     payload->>'id'   (returns text)
 *   SQLite: json_extract(payload, '$.id')
 *
 * We wrap both behind `payloadJsonText("id")` so the higher-level Drizzle
 * query stays portable.
 */
import { and, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "../db/index.ts";
import { activeDialect } from "../db/schema.ts";
import {
  changeRequestEvidence,
  changeRequests,
  evidenceCatalog,
  profile,
} from "../db/schema.ts";

/** Extract a top-level string-valued field from the `payload` JSON column. */
function payloadJsonText(key: string): SQL<string | null> {
  if (activeDialect === "postgres") {
    return sql<string | null>`${changeRequests.payload}->>${key}`;
  }
  return sql<string | null>`json_extract(${changeRequests.payload}, ${"$." + key})`;
}

/** Same field as a number, for `payload.id` comparisons. */
function payloadJsonNumber(key: string): SQL<number | null> {
  if (activeDialect === "postgres") {
    return sql<number | null>`(${changeRequests.payload}->>${key})::bigint`;
  }
  return sql<number | null>`CAST(json_extract(${changeRequests.payload}, ${"$." + key}) AS INTEGER)`;
}

function targetsEntity(table: string, entityId: number): SQL<unknown> {
  const action = payloadJsonText("action");
  const payloadId = payloadJsonNumber("id");
  const payloadTargetId = payloadJsonNumber("targetId");
  return and(
    eq(changeRequests.table, table),
    or(
      and(sql`${action} = 'UPDATE'`, sql`${payloadId} = ${entityId}`),
      and(sql`${action} = 'MERGE'`, sql`${payloadTargetId} = ${entityId}`),
      eq(changeRequests.rowId, entityId)
    )
  ) as SQL<unknown>;
}

export interface EntityChangeRequestRow {
  id: number;
  createdAt: string;
  payload: unknown;
  proposedByProfileId: number | null;
  acceptedByProfileId: number | null;
  comment: string | null;
  status: string | null;
  rowId: number | null;
  table: string | null;
  proposedByKind: string;
  proposedByName: string | null;
  acceptedByName: string | null;
}

export async function listEntityChangeRequests(
  table: string,
  entityId: number
): Promise<EntityChangeRequestRow[]> {
  const proposer = alias(profile, "proposer");
  const accepter = alias(profile, "accepter");
  const rows = await getDb()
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
      acceptedByName: accepter.name,
    })
    .from(changeRequests)
    .leftJoin(proposer, eq(changeRequests.proposedByProfileId, proposer.id))
    .leftJoin(accepter, eq(changeRequests.acceptedByProfileId, accepter.id))
    .where(targetsEntity(table, entityId))
    .orderBy(desc(changeRequests.createdAt));
  return rows;
}

export interface EntityEvidenceRow {
  id: number;
  title: string;
  url: string | null;
  createdAt: string;
  linkComment: string | null;
  changeRequestId: number;
}

export async function listEntityEvidence(
  table: string,
  entityId: number
): Promise<EntityEvidenceRow[]> {
  const rows = await getDb()
    .selectDistinct({
      id: evidenceCatalog.id,
      title: evidenceCatalog.title,
      url: evidenceCatalog.url,
      createdAt: evidenceCatalog.createdAt,
      linkComment: changeRequestEvidence.comment,
      changeRequestId: changeRequests.id,
    })
    .from(evidenceCatalog)
    .innerJoin(
      changeRequestEvidence,
      eq(evidenceCatalog.id, changeRequestEvidence.evidenceId)
    )
    .innerJoin(
      changeRequests,
      eq(changeRequestEvidence.changeRequestId, changeRequests.id)
    )
    .where(targetsEntity(table, entityId))
    .orderBy(desc(evidenceCatalog.createdAt));
  return rows;
}
