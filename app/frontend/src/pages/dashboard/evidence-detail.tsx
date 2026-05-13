/**
 * Evidence detail page: title/source/url/PDF status, an inline PDF preview
 * (streamed from the backend), the text chunks the embedder produced, and a
 * list of change requests that cite this evidence. Reindex re-runs ingestion.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { toast } from "react-toastify";
import {
  api,
  type EvidenceChangeRequest,
} from "../../api";

const SOURCE_LABELS: Record<string, { label: string; color: string }> = {
  web: { label: "Web", color: "bg-blue-100 text-blue-700" },
  manual_upload: { label: "Upload", color: "bg-slate-100 text-slate-700" },
  other: { label: "Other", color: "bg-slate-100 text-slate-700" },
};

function getStatusBadge(status: string): string {
  switch (status) {
    case "pending":
      return "bg-amber-100 text-amber-700 ring-1 ring-amber-600/20";
    case "approved":
    case "accepted":
      return "bg-emerald-100 text-emerald-700 ring-1 ring-emerald-600/20";
    case "rejected":
      return "bg-red-100 text-red-700 ring-1 ring-red-600/20";
    default:
      return "bg-slate-100 text-slate-700 ring-1 ring-slate-600/20";
  }
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    none: "bg-slate-100 text-slate-500",
    pending: "bg-amber-100 text-amber-700",
    rendering: "bg-amber-100 text-amber-700",
    ready: "bg-emerald-100 text-emerald-700",
    error: "bg-red-100 text-red-700",
  };
  return (
    <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${styles[status] ?? styles["none"]}`}>
      {status}
    </span>
  );
}

function isObjectWithKey<K extends string>(
  value: unknown,
  key: K,
): value is Record<K, unknown> {
  return typeof value === "object" && value !== null && key in value;
}

function getActionFromPayload(payload: unknown): string {
  if (isObjectWithKey(payload, "action")) return String(payload["action"]);
  return "UNKNOWN";
}

function getEntityNameFromPayload(
  payload: unknown,
  displayColumnMap: Record<string, string>,
): string | null {
  if (!isObjectWithKey(payload, "table")) return null;
  const tableName = typeof payload["table"] === "string" ? payload["table"] : null;
  const displayCol = tableName !== null ? displayColumnMap[tableName] : null;
  if (displayCol === undefined || displayCol === null) return null;
  const rawFields = isObjectWithKey(payload, "item")
    ? payload["item"]
    : isObjectWithKey(payload, "updates")
      ? payload["updates"]
      : undefined;
  if (!Array.isArray(rawFields)) return null;
  const match: unknown = rawFields.find(
    (f: unknown) => isObjectWithKey(f, "fieldName") && f["fieldName"] === displayCol,
  );
  if (match === undefined || !isObjectWithKey(match, "new")) return null;
  const val = match["new"];
  if (typeof val === "string") return val;
  return null;
}

export function EvidenceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const numericId = Number(id);

  const { data: evidence, isLoading, error } = useQuery({
    queryKey: ["evidence", numericId],
    queryFn: () => api.evidence.get(numericId),
    enabled: Number.isFinite(numericId),
  });

  const { data: changeRequests = [], isLoading: crLoading } = useQuery<
    EvidenceChangeRequest[]
  >({
    queryKey: ["evidenceChangeRequests", numericId],
    queryFn: () => api.evidence.changeRequests(numericId),
    enabled: Number.isFinite(numericId),
  });

  const { data: entityMeta = [] } = useQuery({
    queryKey: ["entity-meta"],
    queryFn: () => api.entityMeta.list(),
    staleTime: 5 * 60 * 1000,
  });
  const displayColumnMap = Object.fromEntries(
    entityMeta.map((m) => [m.tableName, m.displayColumn]),
  );

  const hasPdf = evidence?.pdfStatus === "ready";

  const { data: chunks = [], isLoading: chunksLoading } = useQuery({
    queryKey: ["evidenceChunks", numericId],
    queryFn: () => api.evidence.chunks(numericId),
    enabled: Number.isFinite(numericId) && evidence?.embeddingStatus === "ready",
  });

  const [uploading, setUploading] = useState(false);
  const [showChunks, setShowChunks] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  const handlePdfUpload = async (file: File): Promise<void> => {
    setUploading(true);
    try {
      await api.evidence.uploadPdf(numericId, file);
      void queryClient.invalidateQueries({ queryKey: ["evidence", numericId] });
      void queryClient.invalidateQueries({ queryKey: ["evidenceChunks", numericId] });
      toast.success("PDF uploaded — ingestion started");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to upload PDF");
    } finally {
      setUploading(false);
    }
  };

  const handleReindex = async (): Promise<void> => {
    setReindexing(true);
    try {
      await api.evidence.reindex(numericId);
      void queryClient.invalidateQueries({ queryKey: ["evidence", numericId] });
      void queryClient.invalidateQueries({ queryKey: ["evidenceChunks", numericId] });
      toast.success("Reindexing started");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reindex");
    } finally {
      setReindexing(false);
    }
  };

  if (isLoading) {
    return <div className="text-center py-16 text-slate-500">Loading evidence...</div>;
  }
  if (error !== null || evidence === undefined) {
    return (
      <div className="text-center py-16">
        <h2 className="text-xl font-semibold text-slate-900 mb-2">Evidence not found</h2>
        <p className="text-slate-500 mb-6">
          {error instanceof Error ? error.message : "The requested evidence item does not exist."}
        </p>
        <Link to="/dashboard/evidence" className="text-blue-600 hover:text-blue-700 font-medium">
          ← Back to Evidence Catalogue
        </Link>
      </div>
    );
  }

  const sourceInfo = SOURCE_LABELS[evidence.source] ?? SOURCE_LABELS["other"]!;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/dashboard/evidence"
          className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-700 mb-4 group"
        >
          <svg className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          Back to Evidence Catalogue
        </Link>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 bg-gradient-to-br from-amber-400 to-orange-500 rounded-2xl flex items-center justify-center shadow-md">
              <span className="text-2xl">📎</span>
            </div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900">{evidence.title}</h1>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-slate-500 text-sm">Evidence #{evidence.id}</span>
                <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${sourceInfo.color}`}>
                  {sourceInfo.label}
                </span>
              </div>
            </div>
          </div>
          <Link
            to={`/dashboard/evidence/add?evidenceId=${evidence.id}`}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-xl hover:bg-blue-700 transition-colors shadow-sm shrink-0"
          >
            + Create CRs from evidence
          </Link>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm p-6">
        <h3 className="text-sm font-semibold text-slate-900 mb-4">Details</h3>
        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="text-slate-500 mb-1">ID</dt>
            <dd className="font-mono text-xs text-slate-700 bg-slate-100 px-2 py-1 rounded inline-block">
              {evidence.id}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 mb-1">Added</dt>
            <dd className="text-slate-900 font-medium">
              {new Date(evidence.createdAt).toLocaleString()}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 mb-1">PDF Status</dt>
            <dd><StatusBadge status={evidence.pdfStatus} /></dd>
          </div>
          <div>
            <dt className="text-slate-500 mb-1">Embedding Status</dt>
            <dd><StatusBadge status={evidence.embeddingStatus} /></dd>
          </div>
          {evidence.url !== null && (
            <div className="col-span-2">
              <dt className="text-slate-500 mb-1">Source URL</dt>
              <dd>
                <a
                  href={evidence.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:text-blue-700 hover:underline font-medium break-all"
                >
                  {evidence.url}
                </a>
              </dd>
            </div>
          )}
          {evidence.pdfError !== null && (
            <div className="col-span-2">
              <dt className="text-slate-500 mb-1">Error</dt>
              <dd className="text-red-600 text-xs bg-red-50 p-2 rounded-lg">
                {evidence.pdfError}
              </dd>
            </div>
          )}
        </dl>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm overflow-hidden">
        <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">PDF Document</h3>
            <p className="text-xs text-slate-500 mt-1">Self-contained evidence snapshot</p>
          </div>
          <div className="flex gap-2">
            {hasPdf && (
              <button
                onClick={() => void handleReindex()}
                disabled={reindexing}
                className="px-3 py-1.5 text-xs font-medium text-indigo-600 bg-indigo-50 rounded-lg hover:bg-indigo-100 transition-colors disabled:opacity-50"
              >
                {reindexing ? "Reindexing..." : "Reindex"}
              </button>
            )}
            <label className="px-3 py-1.5 text-xs font-medium text-emerald-600 bg-emerald-50 rounded-lg hover:bg-emerald-100 transition-colors cursor-pointer">
              {uploading ? "Uploading..." : "Upload PDF"}
              <input
                type="file"
                accept="application/pdf"
                className="hidden"
                disabled={uploading}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file !== undefined) void handlePdfUpload(file);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </div>

        {hasPdf ? (
          <div className="p-4">
            <iframe
              src={api.evidence.pdfUrl(numericId)}
              className="w-full h-[600px] rounded-lg border border-slate-200"
              title="Evidence PDF"
            />
          </div>
        ) : (
          <div className="p-6 text-center">
            <p className="text-sm text-slate-500">
              {evidence.pdfStatus === "rendering" || evidence.pdfStatus === "pending"
                ? "PDF is being processed..."
                : "No PDF uploaded yet"}
            </p>
          </div>
        )}
      </div>

      {evidence.embeddingStatus === "ready" && (
        <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm overflow-hidden">
          <button
            onClick={() => setShowChunks(!showChunks)}
            className="w-full px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between hover:bg-slate-100/50 transition-colors"
          >
            <div className="text-left">
              <h3 className="text-sm font-semibold text-slate-900">
                Text Chunks ({chunks.length})
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Extracted text segments used for semantic search
              </p>
            </div>
            <svg
              className={`w-5 h-5 text-slate-400 transition-transform ${showChunks ? "rotate-180" : ""}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          {showChunks && (
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {chunksLoading ? (
                <div className="p-4 text-sm text-slate-500">Loading chunks...</div>
              ) : chunks.length === 0 ? (
                <div className="p-4 text-sm text-slate-500">No chunks found</div>
              ) : (
                chunks.map((chunk) => (
                  <div key={chunk.id} className="p-4">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-mono text-slate-400">#{chunk.chunkIndex}</span>
                      <span className="text-xs text-slate-400">{chunk.tokenCount} tokens</span>
                    </div>
                    <p className="text-sm text-slate-700 whitespace-pre-line line-clamp-4">
                      {chunk.content}
                    </p>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm overflow-hidden">
        <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Linked Change Requests</h3>
            <p className="text-xs text-slate-500 mt-1">
              Change requests that reference this evidence
            </p>
          </div>
          {changeRequests.length > 0 && (
            <span className="px-2.5 py-0.5 text-xs font-semibold bg-slate-200 text-slate-700 rounded-full">
              {changeRequests.length}
            </span>
          )}
        </div>
        {crLoading ? (
          <div className="px-6 py-8 text-center text-slate-500 text-sm">
            Loading change requests...
          </div>
        ) : changeRequests.length === 0 ? (
          <div className="px-6 py-8 text-center text-slate-500 text-sm">
            No change requests linked to this evidence
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {changeRequests.map((cr) => {
              const action = getActionFromPayload(cr.payload);
              const labName = getEntityNameFromPayload(cr.payload, displayColumnMap);
              return (
                <Link
                  key={cr.linkId}
                  to={`/dashboard/change-request/${cr.id}`}
                  className="block px-6 py-4 hover:bg-slate-50/80 transition-colors group"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full ${getStatusBadge(cr.status)}`}
                        >
                          {cr.status}
                        </span>
                        <span className="text-xs text-slate-400">
                          {action} · {new Date(cr.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                      <p className="font-medium text-slate-900 truncate">
                        {labName ?? `Change Request #${cr.id}`}
                      </p>
                      {cr.comment !== null && (
                        <p className="text-xs text-slate-500 mt-1 truncate">{cr.comment}</p>
                      )}
                    </div>
                    <svg
                      className="w-5 h-5 text-slate-300 group-hover:text-slate-400 group-hover:translate-x-0.5 transition-all shrink-0 mt-1"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
