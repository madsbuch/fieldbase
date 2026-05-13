/**
 * Fire-and-forget background job: render a URL to a PDF, upload it to the
 * storage backend, flip the EvidenceCatalog status, and kick off ingestion
 * for embeddings.
 *
 * Capability check is the caller's responsibility — `capabilities.urlToPdf`
 * gates the route that triggers this. Failures are logged and recorded on
 * the evidence row so the UI can show the error without the job retrying.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { evidenceCatalog } from "../db/schema.ts";
import { getStorage } from "../storage.ts";
import { ingestEvidence } from "./evidence-ingestion.service.ts";
import { renderUrlToPdf } from "./url-to-pdf.service.ts";

function storageKeyForEvidence(evidenceId: number): string {
  return `evidence/${evidenceId}.pdf`;
}

export async function runUrlToPdfJob(evidenceId: number, url: string): Promise<void> {
  const db = getDb();
  try {
    const bytes = await renderUrlToPdf(url);
    const contentHash = createHash("sha256").update(bytes).digest("hex");
    const storagePath = storageKeyForEvidence(evidenceId);
    await getStorage().upload(storagePath, bytes, "application/pdf");

    await db
      .update(evidenceCatalog)
      .set({
        pdfStoragePath: storagePath,
        pdfStatus: "ready",
        pdfError: null,
        contentHash,
        embeddingStatus: "pending",
      })
      .where(eq(evidenceCatalog.id, evidenceId));

    ingestEvidence(evidenceId).catch((err: unknown) => {
      console.error(
        `[evidence] Background ingestion failed for #${evidenceId}:`,
        err
      );
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `[evidence] URL→PDF render failed for #${evidenceId} (${url}):`,
      message
    );
    try {
      await db
        .update(evidenceCatalog)
        .set({ pdfStatus: "error", pdfError: message.slice(0, 2000) })
        .where(eq(evidenceCatalog.id, evidenceId));
    } catch {
      // ignore — record is already in a bad state, propagating wouldn't help
    }
  }
}
