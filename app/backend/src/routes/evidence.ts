import { Elysia, t } from "elysia";
import {
  createEvidence,
  deleteEvidence,
  getEvidence,
  linkEvidenceToChangeRequest,
  listEvidence,
  listEvidenceChangeRequests,
  listEvidenceChunks,
  unlinkEvidenceFromChangeRequest,
  updateEvidence,
  updateEvidencePdfStatus,
} from "../services/evidence.service.ts";
import { searchEvidenceSemantic } from "../services/evidence-search.service.ts";
import { runUrlToPdfJob } from "../services/evidence-pdf-job.service.ts";
import { ingestEvidence } from "../services/evidence-ingestion.service.ts";
import { proposeChanges, proposeTitle } from "../services/evidence-ai.service.ts";
import { getStorage } from "../storage.ts";
import { capabilities } from "../config.ts";
import { CapabilityDisabledError } from "@fieldbase/shared/capabilities";

export const evidenceRoutes = new Elysia({ prefix: "/api/evidence" })
  .get(
    "/",
    ({ query }) =>
      listEvidence(typeof query.search === "string" ? query.search : undefined),
    { query: t.Object({ search: t.Optional(t.String()) }) }
  )
  .get(
    "/:id",
    async ({ params }) => {
      const e = await getEvidence(Number(params.id));
      if (e === null) throw new Error("Evidence not found");
      return e;
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/",
    async ({ body }) => createEvidence(body),
    {
      body: t.Object({
        title: t.String(),
        url: t.Optional(t.String()),
        source: t.Optional(t.String()),
        sourceMetadata: t.Optional(t.Unknown()),
      }),
    }
  )
  .delete(
    "/:id",
    async ({ params }) => {
      const ok = await deleteEvidence(Number(params.id));
      if (!ok) throw new Error("Evidence not found");
      return { success: true };
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/search",
    async ({ body }) => searchEvidenceSemantic(body.query, body.k ?? 10),
    { body: t.Object({ query: t.String(), k: t.Optional(t.Number()) }) }
  )
  .post(
    "/:id/link-cr",
    async ({ params, body }) =>
      linkEvidenceToChangeRequest(
        body.changeRequestId,
        Number(params.id),
        body.comment ?? null,
        body.fieldJustifications ?? null
      ),
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        changeRequestId: t.Number(),
        comment: t.Optional(t.String()),
        fieldJustifications: t.Optional(t.Record(t.String(), t.String())),
      }),
    }
  )
  .delete(
    "/:id/link-cr/:crId",
    async ({ params }) => {
      await unlinkEvidenceFromChangeRequest(Number(params.crId), Number(params.id));
      return { success: true };
    },
    { params: t.Object({ id: t.String(), crId: t.String() }) }
  )
  /**
   * Render the evidence's URL to a PDF, upload it, and kick off ingestion.
   * Fire-and-forget — returns immediately with status="rendering".
   */
  .post(
    "/:id/render-pdf",
    async ({ params }) => {
      if (!capabilities.urlToPdf) {
        throw new CapabilityDisabledError("urlToPdf", { deployment: "desktop" });
      }
      const ev = await getEvidence(Number(params.id));
      if (ev === null) throw new Error("Evidence not found");
      if (ev.url === null || ev.url === "") throw new Error("Evidence has no URL");
      await updateEvidencePdfStatus(Number(params.id), "rendering", null, null);
      void runUrlToPdfJob(Number(params.id), ev.url);
      return { status: "rendering" };
    },
    { params: t.Object({ id: t.String() }) }
  )
  /**
   * Upload an already-existing PDF file (base64-encoded). Used for manual
   * evidence uploads and the chrome-extension capture flow.
   */
  .post(
    "/:id/upload-pdf",
    async ({ params, body }) => {
      const ev = await getEvidence(Number(params.id));
      if (ev === null) throw new Error("Evidence not found");
      const bytes = Uint8Array.from(Buffer.from(body.pdfBase64, "base64"));
      const storagePath = `evidence/${params.id}.pdf`;
      await getStorage().upload(storagePath, bytes, "application/pdf");
      await updateEvidencePdfStatus(Number(params.id), "ready", storagePath, null);
      void ingestEvidence(Number(params.id));
      return { status: "ready", storagePath };
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({ pdfBase64: t.String() }),
    }
  )
  .patch(
    "/:id",
    async ({ params, body }) => updateEvidence(Number(params.id), body),
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        title: t.Optional(t.String()),
        url: t.Optional(t.Union([t.String(), t.Null()])),
      }),
    }
  )
  .get(
    "/:id/chunks",
    ({ params }) => listEvidenceChunks(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  .get(
    "/:id/change-requests",
    ({ params }) => listEvidenceChangeRequests(Number(params.id)),
    { params: t.Object({ id: t.String() }) }
  )
  /**
   * Stream the PDF bytes back. Simpler than signed URLs and works for any
   * storage backend (local files, S3); the cost is the bytes route through
   * the Elysia process rather than direct-from-bucket.
   */
  .get(
    "/:id/pdf",
    async ({ params, set }) => {
      const ev = await getEvidence(Number(params.id));
      if (ev === null) throw new Error("Evidence not found");
      if (ev.pdfStoragePath === null || ev.pdfStoragePath === "") {
        throw new Error("Evidence has no PDF");
      }
      const bytes = await getStorage().download(ev.pdfStoragePath);
      set.headers["content-type"] = "application/pdf";
      set.headers["content-disposition"] = `inline; filename="evidence-${params.id}.pdf"`;
      // Bun's fetch accepts Uint8Array directly as a Response body.
      return new Response(bytes);
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/:id/reindex",
    async ({ params }) => {
      const ev = await getEvidence(Number(params.id));
      if (ev === null) throw new Error("Evidence not found");
      if (ev.pdfStoragePath === null || ev.pdfStoragePath === "") {
        throw new Error("Evidence has no PDF to reindex");
      }
      void ingestEvidence(Number(params.id));
      return { status: "reindexing" };
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/:id/propose-title",
    async ({ params }) => {
      const chunks = await listEvidenceChunks(Number(params.id));
      if (chunks.length === 0) return { title: null };
      const title = await proposeTitle(
        chunks.map((c) => ({
          content: c.content,
          chunkIndex: c.chunkIndex,
          tokenCount: c.tokenCount,
        }))
      );
      return { title };
    },
    { params: t.Object({ id: t.String() }) }
  )
  .post(
    "/:id/propose-changes",
    async ({ params }) => {
      const ev = await getEvidence(Number(params.id));
      if (ev === null) throw new Error("Evidence not found");
      const chunks = await listEvidenceChunks(Number(params.id));
      if (chunks.length === 0) return { changes: [] };
      const changes = await proposeChanges(
        chunks.map((c) => ({
          content: c.content,
          chunkIndex: c.chunkIndex,
          tokenCount: c.tokenCount,
        })),
        ev.title
      );
      return { changes };
    },
    { params: t.Object({ id: t.String() }) }
  );
