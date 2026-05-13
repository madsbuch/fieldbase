/**
 * Evidence — a catalog of source documents (web pages, PDFs, uploads) that
 * change requests reference as justification. Records the URL, source type,
 * and an optional PDF (stored via the storage abstraction). The vector search
 * over chunked PDF text lives in evidence-search.service.ts.
 */
import { and, desc, eq, like } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import {
  changeRequestEvidence,
  changeRequests,
  evidenceCatalog,
  evidenceChunks,
} from "../db/schema.ts";

export async function listEvidence(search?: string) {
  const db = getDb();
  if (search !== undefined && search.trim() !== "") {
    const pattern = `%${search.trim()}%`;
    return db
      .select()
      .from(evidenceCatalog)
      .where(like(evidenceCatalog.title, pattern))
      .orderBy(desc(evidenceCatalog.createdAt))
      .limit(50);
  }
  return db.select().from(evidenceCatalog).orderBy(desc(evidenceCatalog.createdAt));
}

export async function getEvidence(id: number) {
  const db = getDb();
  const rows = await db.select().from(evidenceCatalog).where(eq(evidenceCatalog.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function createEvidence(input: {
  title: string;
  url?: string;
  source?: string;
  sourceMetadata?: unknown;
}) {
  const db = getDb();
  const rows = await db
    .insert(evidenceCatalog)
    .values({
      title: input.title,
      url: input.url ?? null,
      source: input.source ?? "web",
      sourceMetadata: input.sourceMetadata === undefined ? null : (input.sourceMetadata as never),
    })
    .returning();
  return rows[0];
}

export async function deleteEvidence(id: number) {
  const db = getDb();
  await db.delete(changeRequestEvidence).where(eq(changeRequestEvidence.evidenceId, id));
  const rows = await db.delete(evidenceCatalog).where(eq(evidenceCatalog.id, id)).returning();
  return rows.length > 0;
}

export async function linkEvidenceToChangeRequest(
  changeRequestId: number,
  evidenceId: number,
  comment: string | null,
  fieldJustifications: Record<string, string> | null
) {
  const db = getDb();
  const rows = await db
    .insert(changeRequestEvidence)
    .values({
      changeRequestId,
      evidenceId,
      comment,
      fieldJustifications: fieldJustifications === null ? null : (fieldJustifications as never),
    })
    .returning();
  return rows[0];
}

export async function unlinkEvidenceFromChangeRequest(changeRequestId: number, evidenceId: number) {
  const db = getDb();
  await db
    .delete(changeRequestEvidence)
    .where(
      and(
        eq(changeRequestEvidence.changeRequestId, changeRequestId),
        eq(changeRequestEvidence.evidenceId, evidenceId)
      )
    );
}

export async function updateEvidencePdfStatus(
  id: number,
  status: string,
  storagePath: string | null,
  error: string | null
) {
  const db = getDb();
  await db
    .update(evidenceCatalog)
    .set({ pdfStatus: status, pdfStoragePath: storagePath, pdfError: error })
    .where(eq(evidenceCatalog.id, id));
}

export async function updateEvidence(
  id: number,
  patch: { title?: string; url?: string | null }
) {
  if (patch.title === undefined && patch.url === undefined) return getEvidence(id);
  const db = getDb();
  const rows = await db
    .update(evidenceCatalog)
    .set({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.url !== undefined ? { url: patch.url } : {}),
    })
    .where(eq(evidenceCatalog.id, id))
    .returning();
  return rows[0] ?? null;
}

export async function listEvidenceChunks(evidenceId: number) {
  const db = getDb();
  return db
    .select({
      id: evidenceChunks.id,
      chunkIndex: evidenceChunks.chunkIndex,
      content: evidenceChunks.content,
      tokenCount: evidenceChunks.tokenCount,
      pageNumbers: evidenceChunks.pageNumbers,
      createdAt: evidenceChunks.createdAt,
    })
    .from(evidenceChunks)
    .where(eq(evidenceChunks.evidenceId, evidenceId))
    .orderBy(evidenceChunks.chunkIndex);
}

export async function listEvidenceChangeRequests(evidenceId: number) {
  const db = getDb();
  return db
    .select({
      linkId: changeRequestEvidence.id,
      comment: changeRequestEvidence.comment,
      linkedAt: changeRequestEvidence.createdAt,
      id: changeRequests.id,
      status: changeRequests.status,
      createdAt: changeRequests.createdAt,
      payload: changeRequests.payload,
      table: changeRequests.table,
    })
    .from(changeRequestEvidence)
    .innerJoin(changeRequests, eq(changeRequestEvidence.changeRequestId, changeRequests.id))
    .where(eq(changeRequestEvidence.evidenceId, evidenceId))
    .orderBy(desc(changeRequests.createdAt));
}
