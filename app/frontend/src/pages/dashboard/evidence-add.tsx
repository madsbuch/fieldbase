/**
 * Add Evidence — three-phase workflow:
 *   1) Upload: pick a PDF or paste a URL
 *   2) Processing: backend ingests the PDF, generates embeddings, then asks
 *      the LLM for a title + a set of proposed change requests
 *   3) Ready: split view — PDF preview on the left, staged-CR list + AI
 *      suggestions + manual-CR builder on the right. Submit-all sends every
 *      staged CR to the inbox with this evidence pre-linked.
 *
 * Supports `?evidenceId=…` to jump straight into the ready phase for an
 * already-processed evidence item (used by the "Create CRs" button on the
 * evidence detail page).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "react-toastify";
import {
  api,
  type ForeignKeyRow,
  type ProposedChange,
  type SchemaColumn,
} from "../../api";
import { ForeignKeySearchSelect } from "../../components/ForeignKeySearchSelect";

interface StagedCR {
  id: string;
  action: "CREATE" | "UPDATE";
  table: string;
  comment: string;
  fields: Array<{ fieldName: string; value: string | number }>;
  rowId?: number;
}

const HIDDEN_COLUMNS = new Set(["id", "created_at"]);

function formatColumnLabel(name: string): string {
  return name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function isNumericType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return (
    t.includes("int") ||
    t.includes("numeric") ||
    t.includes("real") ||
    t.includes("float") ||
    t.includes("double")
  );
}

let nextStagedId = 1;

type Phase = "upload" | "processing" | "ready";

export function EvidenceAddPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const existingEvidenceIdParam = searchParams.get("evidenceId");

  const [phase, setPhase] = useState<Phase>(
    existingEvidenceIdParam !== null ? "processing" : "upload",
  );
  const [file, setFile] = useState<File | null>(null);
  const [fetchUrl, setFetchUrl] = useState("");
  const [evidenceId, setEvidenceId] = useState<number | null>(
    existingEvidenceIdParam !== null ? Number(existingEvidenceIdParam) : null,
  );
  const [error, setError] = useState<string | null>(null);

  const [editedTitle, setEditedTitle] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);

  const [proposedChanges, setProposedChanges] = useState<ProposedChange[]>([]);
  const [loadingChanges, setLoadingChanges] = useState(false);
  const [acceptedIdxs, setAcceptedIdxs] = useState<Set<number>>(new Set());
  const [dismissedIdxs, setDismissedIdxs] = useState<Set<number>>(new Set());

  const [stagedCRs, setStagedCRs] = useState<StagedCR[]>([]);
  const [submittingAll, setSubmittingAll] = useState(false);

  const [showManualForm, setShowManualForm] = useState(false);

  const { data: schemaData } = useQuery({
    queryKey: ["schema"],
    queryFn: () => api.schema.get(),
    staleTime: 5 * 60 * 1000,
  });
  const { data: relations } = useQuery({
    queryKey: ["schema-relations"],
    queryFn: () => api.schema.relations(),
    staleTime: 5 * 60 * 1000,
  });
  const tableNames = useMemo(
    () => (schemaData !== undefined ? Object.keys(schemaData).sort() : []),
    [schemaData],
  );

  const [manualTable, setManualTable] = useState<string>("");
  const [manualFormData, setManualFormData] = useState<Record<string, string>>({});
  const [manualFkValues, setManualFkValues] = useState<Record<string, number | null>>({});

  useEffect(() => {
    if (tableNames.length > 0 && manualTable === "") {
      setManualTable(tableNames[0] ?? "");
    }
  }, [tableNames, manualTable]);

  useEffect(() => {
    setManualFormData({});
    setManualFkValues({});
  }, [manualTable]);

  const manualColumns: SchemaColumn[] = useMemo(() => {
    if (manualTable === "" || schemaData === undefined) return [];
    return (schemaData[manualTable] ?? []).filter(
      (col) => !HIDDEN_COLUMNS.has(col.column_name),
    );
  }, [manualTable, schemaData]);

  const manualFkMap = useMemo(() => {
    const map = new Map<string, ForeignKeyRow>();
    if (manualTable === "" || relations === undefined) return map;
    for (const fk of relations[manualTable] ?? []) {
      map.set(fk.column_name, fk);
    }
    return map;
  }, [manualTable, relations]);

  // Load an existing evidence (via ?evidenceId=) and jump to ready phase.
  useEffect(() => {
    if (existingEvidenceIdParam === null) return;
    const id = Number(existingEvidenceIdParam);
    if (!Number.isFinite(id)) return;
    void (async () => {
      try {
        const ev = await api.evidence.get(id);
        setEditedTitle(ev.title);
        setPhase("ready");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load evidence");
        setPhase("upload");
      }
    })();
  }, [existingEvidenceIdParam]);

  const pollIngestion = useCallback(async (id: number): Promise<void> => {
    const maxAttempts = 60;
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const ev = await api.evidence.get(id);
      if (ev.embeddingStatus === "ready") return;
      if (ev.embeddingStatus === "error") {
        throw new Error(ev.pdfError ?? "Ingestion failed");
      }
    }
    throw new Error("Ingestion timed out");
  }, []);

  const pollPdfReady = useCallback(async (id: number): Promise<void> => {
    const maxAttempts = 45;
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const ev = await api.evidence.get(id);
      if (ev.pdfStatus === "ready") return;
      if (ev.pdfStatus === "error") {
        throw new Error(ev.pdfError ?? "URL rendering failed");
      }
    }
    throw new Error("URL rendering timed out");
  }, []);

  const runAiProposals = useCallback(async (id: number, fallbackTitle: string): Promise<void> => {
    // Title proposal — best-effort; ignore failures and keep the placeholder.
    try {
      const { title } = await api.evidence.proposeTitle(id);
      if (title !== null && title !== "") {
        await api.evidence.update(id, { title });
        setEditedTitle(title);
      } else {
        setEditedTitle(fallbackTitle);
      }
    } catch {
      setEditedTitle(fallbackTitle);
    }

    setLoadingChanges(true);
    try {
      const { changes } = await api.evidence.proposeChanges(id);
      setProposedChanges(changes);
    } catch (err) {
      toast.warn(
        err instanceof Error
          ? `Could not propose changes: ${err.message}`
          : "Could not propose changes",
      );
    } finally {
      setLoadingChanges(false);
    }
  }, []);

  const handleUpload = useCallback(async (): Promise<void> => {
    if (file === null) return;
    setError(null);
    setPhase("processing");
    try {
      const fallbackTitle = file.name.replace(/\.pdf$/i, "");
      const evidence = await api.evidence.create({
        title: fallbackTitle,
        source: "manual_upload",
      });
      setEvidenceId(evidence.id);
      await api.evidence.uploadPdf(evidence.id, file);
      await pollIngestion(evidence.id);
      setPhase("ready");
      await runAiProposals(evidence.id, fallbackTitle);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
      setPhase("upload");
    }
  }, [file, pollIngestion, runAiProposals]);

  const handleFetchFromUrl = useCallback(async (): Promise<void> => {
    const trimmed = fetchUrl.trim();
    if (trimmed === "") return;
    setError(null);
    setPhase("processing");
    try {
      let hostname = trimmed;
      try {
        hostname = new URL(trimmed).hostname;
      } catch {
        // Use the raw string as title when URL parsing fails.
      }
      const evidence = await api.evidence.create({
        title: hostname,
        url: trimmed,
        source: "web",
      });
      setEvidenceId(evidence.id);
      await api.evidence.renderPdf(evidence.id);
      await pollPdfReady(evidence.id);
      await pollIngestion(evidence.id);
      setPhase("ready");
      await runAiProposals(evidence.id, hostname);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Fetch failed");
      setPhase("upload");
    }
  }, [fetchUrl, pollIngestion, pollPdfReady, runAiProposals]);

  const handleSaveTitle = useCallback(async (): Promise<void> => {
    if (evidenceId === null || editedTitle.trim() === "") return;
    setSavingTitle(true);
    try {
      await api.evidence.update(evidenceId, { title: editedTitle.trim() });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save title");
    } finally {
      setSavingTitle(false);
    }
  }, [evidenceId, editedTitle]);

  const handleAcceptProposal = useCallback(
    (idx: number): void => {
      const change = proposedChanges[idx];
      if (change === undefined) return;
      const validFields = change.fields
        .filter((f) => f.value !== null && f.fieldName !== "")
        .map((f) => ({ fieldName: f.fieldName, value: f.value }));
      if (validFields.length === 0) {
        toast.error("No valid fields in this proposal");
        return;
      }
      const staged: StagedCR = {
        id: `staged-${nextStagedId++}`,
        action: change.action,
        table: change.table,
        comment: change.comment,
        fields: validFields,
        ...(change.rowId !== undefined ? { rowId: change.rowId } : {}),
      };
      setStagedCRs((prev) => [...prev, staged]);
      setAcceptedIdxs((prev) => new Set([...prev, idx]));
    },
    [proposedChanges],
  );

  const handleManualStage = useCallback((): void => {
    if (manualTable === "") return;
    const itemFields: Array<{ fieldName: string; value: string | number }> = [];
    for (const col of manualColumns) {
      const colName = col.column_name;
      if (manualFkMap.has(colName)) {
        const fkVal = manualFkValues[colName];
        if (fkVal != null) itemFields.push({ fieldName: colName, value: fkVal });
      } else {
        const raw = manualFormData[colName];
        if (raw !== undefined && raw !== "") {
          if (isNumericType(col.data_type)) {
            const parsed = Number(raw);
            if (!Number.isNaN(parsed)) {
              itemFields.push({ fieldName: colName, value: parsed });
            }
          } else {
            itemFields.push({ fieldName: colName, value: raw });
          }
        }
      }
    }
    if (itemFields.length === 0) {
      setError("Please fill in at least one field.");
      return;
    }
    const staged: StagedCR = {
      id: `staged-${nextStagedId++}`,
      action: "CREATE",
      table: manualTable,
      comment: "",
      fields: itemFields,
    };
    setStagedCRs((prev) => [...prev, staged]);
    setManualFormData({});
    setManualFkValues({});
    setError(null);
    toast.success("Added to staged list");
  }, [manualTable, manualColumns, manualFkMap, manualFormData, manualFkValues]);

  const handleRemoveStaged = useCallback((id: string): void => {
    setStagedCRs((prev) => prev.filter((cr) => cr.id !== id));
  }, []);

  const handleSubmitAll = useCallback(async (): Promise<void> => {
    if (evidenceId === null || stagedCRs.length === 0) return;
    setSubmittingAll(true);
    try {
      let submitted = 0;
      for (const cr of stagedCRs) {
        let createdId: number;
        if (cr.action === "CREATE") {
          const result = await api.changeRequests.create(
            {
              action: "CREATE" as const,
              table: cr.table,
              item: cr.fields.map((f) => ({
                fieldName: f.fieldName,
                old: typeof f.value === "number" ? 0 : "",
                new: f.value,
              })),
            },
            cr.comment !== "" ? cr.comment : undefined,
          );
          createdId = result.id;
        } else if (cr.action === "UPDATE" && cr.rowId !== undefined) {
          const result = await api.changeRequests.create(
            {
              action: "UPDATE" as const,
              table: cr.table,
              id: cr.rowId,
              updates: cr.fields.map((f) => ({
                fieldName: f.fieldName,
                new: f.value,
              })),
            },
            cr.comment !== "" ? cr.comment : undefined,
          );
          createdId = result.id;
        } else {
          continue;
        }
        // Link the evidence to the newly-created CR.
        try {
          await api.changeRequests.linkEvidence(createdId, evidenceId);
        } catch (err) {
          console.error("[evidence-add] failed to link evidence to CR:", err);
        }
        submitted++;
      }
      void queryClient.invalidateQueries({ queryKey: ["changeRequests"] });
      void queryClient.invalidateQueries({ queryKey: ["evidence"] });
      toast.success(
        `${submitted} change request${submitted !== 1 ? "s" : ""} submitted to inbox`,
      );
      setStagedCRs([]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to submit");
    } finally {
      setSubmittingAll(false);
    }
  }, [evidenceId, stagedCRs, queryClient]);

  const handleDone = useCallback(async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ["changeRequests"] });
    navigate("/dashboard");
  }, [queryClient, navigate]);

  // === Render ===

  if (phase === "upload") {
    return (
      <div className="max-w-xl mx-auto space-y-6 py-12">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Add Evidence</h1>
          <p className="text-slate-500 mt-1">
            Upload a PDF document to extract information and propose changes
          </p>
        </div>

        {error !== null && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm p-8 space-y-6">
          <div className="flex flex-col items-center gap-4">
            <label className="w-full cursor-pointer">
              <div
                className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors ${
                  file !== null
                    ? "border-blue-300 bg-blue-50/50"
                    : "border-slate-200 hover:border-blue-300 hover:bg-blue-50/30"
                }`}
              >
                {file !== null ? (
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-900">{file.name}</p>
                    <p className="text-xs text-slate-500">
                      {(file.size / 1024 / 1024).toFixed(1)} MB
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-500">
                      Click to select a PDF file
                    </p>
                    <p className="text-xs text-slate-400">or drag and drop</p>
                  </div>
                )}
              </div>
              <input
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
            <button
              onClick={() => void handleUpload()}
              disabled={file === null}
              className="px-6 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-xl hover:bg-blue-700 transition-all shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Upload & Process
            </button>
          </div>

          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-200" />
            </div>
            <div className="relative flex justify-center text-xs uppercase tracking-wide">
              <span className="bg-white px-3 text-slate-400">or fetch from URL</span>
            </div>
          </div>

          <div className="flex flex-col items-stretch gap-3">
            <input
              type="url"
              placeholder="https://example.com/article"
              value={fetchUrl}
              onChange={(e) => setFetchUrl(e.target.value)}
              className="w-full px-4 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
            />
            <p className="text-xs text-slate-500">
              We'll render the page to a PDF in a headless browser and run the same text
              extraction & embedding pipeline. (Desktop builds only.)
            </p>
            <button
              onClick={() => void handleFetchFromUrl()}
              disabled={fetchUrl.trim() === ""}
              className="self-center px-6 py-2.5 text-sm font-medium text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-all shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Fetch & Process
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (phase === "processing") {
    return (
      <div className="max-w-xl mx-auto py-20">
        <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm p-8">
          <div className="flex flex-col items-center gap-4">
            <div className="w-16 h-16 bg-indigo-50 rounded-full flex items-center justify-center animate-pulse">
              <span className="text-3xl">⏳</span>
            </div>
            <div className="text-center">
              <h3 className="text-lg font-semibold text-slate-900">Processing Document</h3>
              <p className="text-sm text-slate-500 mt-1">
                Extracting text, generating embeddings, and analyzing content...
              </p>
            </div>
            <div className="w-48 h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div className="h-full w-full bg-blue-500 rounded-full animate-pulse" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Ready phase
  const pendingProposals = proposedChanges
    .map((c, i) => ({ change: c, idx: i }))
    .filter(({ idx }) => !acceptedIdxs.has(idx) && !dismissedIdxs.has(idx));

  return (
    <div className="flex flex-col gap-4 h-[calc(100vh-6rem)]">
      <div className="flex items-center gap-4 shrink-0">
        <div className="flex-1 flex items-center gap-3">
          <input
            type="text"
            value={editedTitle}
            onChange={(e) => setEditedTitle(e.target.value)}
            onBlur={() => void handleSaveTitle()}
            className="flex-1 px-4 py-2 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            placeholder="Evidence title..."
          />
          {savingTitle && <span className="text-xs text-slate-400">Saving...</span>}
        </div>
        <button
          onClick={() => void handleDone()}
          className="px-5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors"
        >
          Done
        </button>
      </div>

      <div className="flex gap-4 flex-1 min-h-0">
        <div className="flex-1 bg-white rounded-2xl border border-slate-200/60 shadow-sm overflow-hidden flex flex-col min-w-0">
          <div className="px-4 py-3 bg-slate-50/80 border-b border-slate-100 shrink-0">
            <h3 className="text-sm font-semibold text-slate-900">PDF Document</h3>
          </div>
          {evidenceId !== null ? (
            <iframe
              src={api.evidence.pdfUrl(evidenceId)}
              className="flex-1 w-full"
              title="Evidence PDF"
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-sm text-slate-400">
              Loading PDF...
            </div>
          )}
        </div>

        <div className="w-[480px] shrink-0 flex flex-col gap-3 min-h-0 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm overflow-hidden">
            <div className="px-4 py-3 bg-blue-50/80 border-b border-blue-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Staged Change Requests</h3>
                {stagedCRs.length > 0 && (
                  <span className="px-2 py-0.5 text-xs font-semibold bg-blue-100 text-blue-700 rounded-full">
                    {stagedCRs.length}
                  </span>
                )}
              </div>
              {stagedCRs.length > 0 && (
                <button
                  onClick={() => void handleSubmitAll()}
                  disabled={submittingAll}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50"
                >
                  {submittingAll ? "Submitting..." : `Submit ${stagedCRs.length} to Inbox`}
                </button>
              )}
            </div>
            {stagedCRs.length === 0 ? (
              <div className="px-4 py-6 text-center">
                <p className="text-xs text-slate-400">
                  Accept AI suggestions or create CRs manually to stage them here.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {stagedCRs.map((cr) => (
                  <div key={cr.id} className="px-4 py-3 flex items-start gap-3 group">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span
                          className={`px-1.5 py-0.5 text-xs font-medium rounded ${
                            cr.action === "CREATE"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-amber-100 text-amber-700"
                          }`}
                        >
                          {cr.action}
                        </span>
                        <span className="text-sm font-medium text-slate-900">{cr.table}</span>
                        {cr.rowId !== undefined && (
                          <span className="text-xs text-slate-400">#{cr.rowId}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {cr.fields.map((f) => (
                          <span
                            key={f.fieldName}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-slate-100 rounded text-slate-600"
                          >
                            <span className="font-medium">{f.fieldName}:</span>
                            <span className="truncate max-w-[140px]">{String(f.value)}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                    <button
                      onClick={() => handleRemoveStaged(cr.id)}
                      className="p-1 text-slate-300 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100"
                      title="Remove"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {loadingChanges && (
            <div className="bg-white rounded-2xl border border-amber-200/60 shadow-sm p-4">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-amber-50 rounded-full flex items-center justify-center shrink-0 animate-pulse">
                  <span className="text-base">🧠</span>
                </div>
                <div>
                  <p className="text-sm font-medium text-slate-900">
                    AI is analyzing the document...
                  </p>
                  <p className="text-xs text-slate-500">
                    Looking for data to extract as change requests
                  </p>
                </div>
              </div>
            </div>
          )}

          {!loadingChanges && pendingProposals.length > 0 && (
            <div className="bg-white rounded-2xl border border-amber-200/60 shadow-sm overflow-hidden">
              <div className="px-4 py-3 bg-amber-50/80 border-b border-amber-100 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">AI Suggestions</h3>
                  <span className="px-2 py-0.5 text-xs font-semibold bg-amber-100 text-amber-700 rounded-full">
                    {pendingProposals.length}
                  </span>
                </div>
                <div className="flex gap-1">
                  <button
                    onClick={() => {
                      for (const { idx } of pendingProposals) handleAcceptProposal(idx);
                    }}
                    className="px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 rounded-lg transition-colors"
                  >
                    Accept all
                  </button>
                  <button
                    onClick={() => {
                      setDismissedIdxs(
                        (prev) => new Set([...prev, ...pendingProposals.map((p) => p.idx)]),
                      );
                    }}
                    className="px-2.5 py-1 text-xs font-medium text-slate-500 hover:bg-slate-50 rounded-lg transition-colors"
                  >
                    Dismiss all
                  </button>
                </div>
              </div>
              <div className="divide-y divide-slate-100">
                {pendingProposals.map(({ change, idx }) => (
                  <div key={idx} className="px-4 py-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-1.5 py-0.5 text-xs font-medium rounded ${
                          change.action === "CREATE"
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-amber-100 text-amber-700"
                        }`}
                      >
                        {change.action}
                      </span>
                      <span className="text-sm font-medium text-slate-900">{change.table}</span>
                      {change.rowId !== undefined && (
                        <span className="text-xs text-slate-400">#{change.rowId}</span>
                      )}
                    </div>
                    {change.comment !== "" && (
                      <p className="text-xs text-slate-500">{change.comment}</p>
                    )}
                    <div className="flex flex-wrap gap-1">
                      {change.fields
                        .filter((f) => f.value !== null)
                        .map((f) => (
                          <span
                            key={f.fieldName}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-slate-100 rounded text-slate-600"
                          >
                            <span className="font-medium">{f.fieldName}:</span>
                            <span className="truncate max-w-[140px]">{String(f.value)}</span>
                          </span>
                        ))}
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button
                        onClick={() => handleAcceptProposal(idx)}
                        className="px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 rounded-lg hover:bg-emerald-100 transition-colors"
                      >
                        Accept
                      </button>
                      <button
                        onClick={() => setDismissedIdxs((prev) => new Set([...prev, idx]))}
                        className="px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-700"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm overflow-visible">
            <button
              onClick={() => setShowManualForm(!showManualForm)}
              className="w-full px-4 py-3 flex items-center justify-between hover:bg-slate-50/50 transition-colors"
            >
              <span className="text-sm font-semibold text-slate-900">
                + Create Change Request Manually
              </span>
              <svg
                className={`w-4 h-4 text-slate-400 transition-transform ${showManualForm ? "rotate-180" : ""}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {showManualForm && (
              <div className="border-t border-slate-100 px-4 py-3 space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-500 mb-1">Table</label>
                  <select
                    value={manualTable}
                    onChange={(e) => setManualTable(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border-0 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  >
                    {tableNames.map((t) => (
                      <option key={t} value={t}>
                        {formatColumnLabel(t)}
                      </option>
                    ))}
                  </select>
                </div>

                {manualColumns.map((col) => {
                  const fk = manualFkMap.get(col.column_name);
                  return (
                    <div key={col.column_name}>
                      <label className="block text-xs font-medium text-slate-500 mb-1">
                        {formatColumnLabel(col.column_name)}
                      </label>
                      {fk !== undefined ? (
                        <ForeignKeySearchSelect
                          table={fk.foreign_table_name}
                          value={manualFkValues[col.column_name] ?? null}
                          onChange={(v) =>
                            setManualFkValues((prev) => ({ ...prev, [col.column_name]: v }))
                          }
                        />
                      ) : (
                        <input
                          type={isNumericType(col.data_type) ? "number" : "text"}
                          value={manualFormData[col.column_name] ?? ""}
                          onChange={(e) =>
                            setManualFormData((prev) => ({
                              ...prev,
                              [col.column_name]: e.target.value,
                            }))
                          }
                          placeholder={formatColumnLabel(col.column_name)}
                          className="w-full px-3 py-2 bg-slate-50 border-0 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                        />
                      )}
                    </div>
                  );
                })}

                {error !== null && <p className="text-xs text-red-600">{error}</p>}

                <button
                  onClick={handleManualStage}
                  className="w-full px-4 py-2 text-sm font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors"
                >
                  Add to Staged List
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
