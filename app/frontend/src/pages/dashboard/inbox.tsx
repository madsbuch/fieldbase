/**
 * Two-column inbox. Left side lists pending change requests with inline
 * editing, evidence linking, gate dots, and bulk actions. Right side is a
 * record search panel: pick a table, search by display column, expand a
 * result to see its CRs and linked evidence. Ported from the data-platform
 * dashboard; adapted to fieldbase's API shape and routing.
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "react-toastify";
import {
  ChangeRequestPayload,
  isDeleteToken,
} from "@fieldbase/shared/codecs/change-request";
import {
  api,
  type ChangeRequestListItem,
  type EntityMeta,
  type Gate,
  type GateResult,
} from "../../api";
import { ForeignKeySearchSelect } from "../../components/ForeignKeySearchSelect";
import { EvidenceSearchSelect } from "../../components/EvidenceSearchSelect";

type ChangeRequestPayloadType = ReturnType<typeof ChangeRequestPayload.parse>;

function parsePayload(payload: unknown): ChangeRequestPayloadType | null {
  const result = ChangeRequestPayload.safeParse(payload);
  return result.success ? result.data : null;
}

function getFieldValue(
  payload: ChangeRequestPayloadType | null,
  fieldName: string,
): string | number | null {
  if (payload === null) return null;
  if (payload.action === "MERGE") return null;
  const fields = payload.action === "CREATE" ? payload.item : payload.updates;
  const field = fields.find((f) => f.fieldName === fieldName);
  if (field === undefined) return null;
  const value = field.new;
  if (typeof value === "object" && value !== null && "deleteToken" in value) {
    return null;
  }
  return value;
}

function getActionBadgeStyle(action: string): string {
  switch (action) {
    case "CREATE":
      return "bg-emerald-100 text-emerald-700 ring-1 ring-emerald-600/20";
    case "UPDATE":
      return "bg-blue-100 text-blue-700 ring-1 ring-blue-600/20";
    case "MERGE":
      return "bg-purple-100 text-purple-700 ring-1 ring-purple-600/20";
    default:
      return "bg-slate-100 text-slate-700 ring-1 ring-slate-600/20";
  }
}

function useSchemaFKMap(): Map<string, string> {
  const { data: relations } = useQuery({
    queryKey: ["schema-relations"],
    queryFn: () => api.schema.relations(),
    staleTime: 5 * 60 * 1000,
  });
  const map = new Map<string, string>();
  if (relations === undefined) return map;
  // Flatten every (column → foreign_table) pairing across tables. Two tables
  // can both have e.g. `company_id`; last-write-wins is fine here because they
  // point to the same target table.
  for (const fks of Object.values(relations)) {
    for (const fk of fks) {
      map.set(fk.column_name, fk.foreign_table_name);
    }
  }
  return map;
}

const HIDDEN_FIELDS = new Set(["id", "created_at", "orig_id"]);

// --- Record Search Panel ---

type SearchResultRow = Record<string, unknown> & { id: number };

function SearchResultCard({
  record,
  table,
  nameField,
}: {
  record: SearchResultRow;
  table: string;
  nameField: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = Number(record["id"]);
  const name = String(record[nameField] ?? `#${id}`);

  const { data: changeRequests } = useQuery({
    queryKey: ["searchResultCRs", table, id],
    queryFn: () => api.entity.changeRequests(table, id),
    enabled: expanded,
  });

  const { data: evidence } = useQuery({
    queryKey: ["searchResultEvidence", table, id],
    queryFn: () => api.entity.evidence(table, id),
    enabled: expanded,
  });

  const uniqueEvidence = evidence
    ? Array.from(
        new Map(
          evidence.map((e) => [Number(e["id"]), e]),
        ).values(),
      )
    : [];

  const displayFields = Object.entries(record).filter(
    ([key]) => !HIDDEN_FIELDS.has(key),
  );

  return (
    <div className="border border-slate-200/60 rounded-lg bg-white">
      <div
        className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-slate-50/50 transition-colors"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm text-slate-900 truncate">
              {name}
            </span>
            <span className="text-xs text-slate-400 shrink-0">#{id}</span>
          </div>
        </div>
        <Link
          to={`/dashboard/entity/${encodeURIComponent(table)}/${id}`}
          className="text-xs text-blue-600 hover:text-blue-700 hover:underline shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          Open
        </Link>
        <svg
          className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${expanded ? "rotate-180" : ""}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </div>

      {expanded && (
        <div className="border-t border-slate-100 px-3 py-2.5 space-y-3">
          <div>
            <h4 className="text-xs font-medium text-slate-500 uppercase tracking-wider mb-1.5">
              Fields
            </h4>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
              {displayFields.map(([key, value]) => (
                <Fragment key={key}>
                  <dt className="text-slate-400 font-medium py-0.5">{key}</dt>
                  <dd className="text-slate-900 py-0.5 truncate">
                    {value != null ? String(value) : "—"}
                  </dd>
                </Fragment>
              ))}
            </dl>
          </div>

          <div>
            <h4 className="text-xs font-medium text-slate-500 uppercase tracking-wider mb-1.5">
              Change Requests
            </h4>
            {changeRequests === undefined ? (
              <p className="text-xs text-slate-400">Loading...</p>
            ) : changeRequests.length === 0 ? (
              <p className="text-xs text-slate-400">None</p>
            ) : (
              <div className="space-y-1">
                {changeRequests.map((cr) => {
                  const crPayload = parsePayload(cr["payload"]);
                  const crId = Number(cr["id"]);
                  const status = String(cr["status"] ?? "");
                  const proposedByName = cr["proposedByName"] as string | null | undefined;
                  const proposedByKind = String(cr["proposedByKind"] ?? "human");
                  return (
                    <Link
                      key={crId}
                      to={`/dashboard/change-request/${crId}`}
                      className="flex items-center gap-2 text-xs px-2 py-1 rounded hover:bg-slate-50 transition-colors"
                    >
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded-full font-medium ${
                          status === "approved"
                            ? "bg-emerald-100 text-emerald-700"
                            : status === "rejected"
                              ? "bg-red-100 text-red-700"
                              : "bg-amber-100 text-amber-700"
                        }`}
                      >
                        {status}
                      </span>
                      <span className="text-slate-500">
                        {crPayload?.action ?? "?"}
                      </span>
                      {proposedByName != null && (
                        <span className="text-slate-400">by {proposedByName}</span>
                      )}
                      <span
                        className={`inline-flex items-center px-1 py-0.5 rounded-full font-medium ${
                          proposedByKind === "agent"
                            ? "bg-violet-100 text-violet-700"
                            : "bg-slate-50 text-slate-500"
                        }`}
                      >
                        {proposedByKind === "agent" ? "Agent" : "Human"}
                      </span>
                      <span className="text-slate-400 ml-auto shrink-0">
                        {new Date(String(cr["createdAt"])).toLocaleDateString()}
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <h4 className="text-xs font-medium text-slate-500 uppercase tracking-wider mb-1.5">
              Evidence Sources
            </h4>
            {evidence === undefined ? (
              <p className="text-xs text-slate-400">Loading...</p>
            ) : uniqueEvidence.length === 0 ? (
              <p className="text-xs text-slate-400">None</p>
            ) : (
              <div className="space-y-1">
                {uniqueEvidence.map((ev) => {
                  const evTitle = String(ev["title"] ?? "Untitled");
                  const evId = Number(ev["id"]);
                  return (
                    <Link
                      key={evId}
                      to={`/dashboard/evidence/${evId}`}
                      className="flex items-center gap-2 text-xs px-2 py-1 rounded hover:bg-slate-50 transition-colors"
                    >
                      <span className="text-blue-600 hover:text-blue-700 truncate font-medium">
                        {evTitle}
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function RecordSearchPanel({
  table,
  query,
  onTableChange,
  onQueryChange,
  entityMeta,
}: {
  table: string;
  query: string;
  onTableChange: (t: string) => void;
  onQueryChange: (q: string) => void;
  entityMeta: EntityMeta[];
}) {
  const [inputValue, setInputValue] = useState(query);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setInputValue(query);
  }, [query]);

  const handleInputChange = (value: string) => {
    setInputValue(value);
    if (debounceRef.current !== undefined) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => onQueryChange(value), 300);
  };

  const tableNames = Array.from(new Set(entityMeta.map((m) => m.tableName))).sort();
  const meta = entityMeta.find((m) => m.tableName === table);
  const nameField = meta?.displayColumn ?? "name";

  const {
    data: results,
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ["recordSearch", table, query, nameField],
    queryFn: () =>
      api.data.list(table, {
        search: query,
        searchColumn: nameField,
        pageSize: "10",
      }),
    enabled: query.length >= 2 && table.length > 0,
  });

  useEffect(() => {
    if (isError) {
      toast.error(error instanceof Error ? error.message : "Search failed");
    }
  }, [isError, error]);

  return (
    <div className="space-y-4 h-full flex flex-col">
      <div className="flex items-center gap-3">
        <h3 className="text-lg font-semibold text-slate-900">Record Search</h3>
        <select
          value={table}
          onChange={(e) => onTableChange(e.target.value)}
          className="text-sm border border-slate-200 rounded-lg px-3 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {tableNames.length === 0 ? (
            <option value="">No tables</option>
          ) : (
            tableNames.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))
          )}
        </select>
      </div>

      <input
        type="text"
        value={inputValue}
        onChange={(e) => handleInputChange(e.target.value)}
        placeholder={`Search by ${nameField}...`}
        className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
      />

      <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
        {query.length < 2 ? (
          <p className="text-sm text-slate-400 py-4 text-center">
            Type at least 2 characters to search
          </p>
        ) : isLoading ? (
          <p className="text-sm text-slate-400 py-4 text-center">Searching...</p>
        ) : isError ? (
          <p className="text-sm text-red-500 py-4 text-center">
            Search failed — check your connection
          </p>
        ) : results === undefined || results.data.length === 0 ? (
          <p className="text-sm text-slate-400 py-4 text-center">No records found</p>
        ) : (
          <>
            <p className="text-xs text-slate-400">
              {results.totalCount} result{results.totalCount === 1 ? "" : "s"}
            </p>
            {results.data.map((record) => (
              <SearchResultCard
                key={Number(record["id"])}
                record={record as SearchResultRow}
                table={table}
                nameField={nameField}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

// --- Inline Change Request Card ---

function InlineChangeRequest({
  change,
  entityMeta,
  gates,
  onActioned,
  onSearchDuplicate,
}: {
  change: ChangeRequestListItem;
  entityMeta: EntityMeta[];
  gates: Gate[];
  onActioned: () => void;
  onSearchDuplicate: (table: string, query: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [isApproving, setIsApproving] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editedValues, setEditedValues] = useState<
    Record<string, string | number | null>
  >({});

  const queryClient = useQueryClient();
  const fkTableMap = useSchemaFKMap();

  const { data: linkedEvidence = [], isLoading: evidenceLoading } = useQuery({
    queryKey: ["changeRequestEvidence", change.id],
    queryFn: () => api.changeRequests.evidence(change.id),
  });

  const { data: gateResultsRaw = [] } = useQuery<GateResult[]>({
    queryKey: ["changeRequestGates", change.id],
    queryFn: () => api.gates.resultsForCR(change.id),
  });

  const payload = parsePayload(change.payload);
  const displayColumnMap = Object.fromEntries(
    entityMeta.map((m) => [m.tableName, m.displayColumn]),
  );

  const hasEdits = Object.keys(editedValues).length > 0;

  const entityTable =
    payload?.action === "UPDATE" ? payload.table ?? null : null;
  const entityId = payload?.action === "UPDATE" ? payload.id : null;

  const { data: entity } = useQuery({
    queryKey: ["entity", entityTable, entityId],
    queryFn: () => api.data.get(entityTable as string, entityId as number),
    enabled: entityTable !== null && entityId !== null,
  });

  const nameField = entityTable !== null ? displayColumnMap[entityTable] ?? null : null;
  const entityName =
    entity !== undefined && nameField !== null
      ? String(entity[nameField] ?? "")
      : null;

  const crTable =
    payload?.action === "CREATE"
      ? payload.table
      : payload?.action === "UPDATE"
        ? payload.table ?? null
        : payload?.action === "MERGE"
          ? payload.table
          : null;
  const crDisplayCol = crTable !== null && crTable !== undefined ? displayColumnMap[crTable] : null;
  const labNameFromDisplayCol =
    crDisplayCol !== null && crDisplayCol !== undefined
      ? getFieldValue(payload, crDisplayCol)
      : null;
  const labName =
    labNameFromDisplayCol ??
    (() => {
      if (payload === null || payload.action === "MERGE") return null;
      const fields = payload.action === "CREATE" ? payload.item : payload.updates;
      const candidates = ["name", "title", "display_name"];
      for (const c of candidates) {
        const val = getFieldValue(payload, c);
        if (val !== null) return val;
      }
      const firstString = fields.find(
        (f) => typeof f.new === "string" && f.new !== "",
      );
      return firstString !== undefined && typeof firstString.new === "string"
        ? firstString.new
        : null;
    })();

  const fields =
    payload === null
      ? []
      : payload.action === "CREATE"
        ? payload.item
        : payload.action === "UPDATE"
          ? payload.updates
          : [];

  const autoSearchTable =
    payload === null
      ? null
      : payload.action === "CREATE"
        ? payload.table
        : payload.action === "UPDATE"
          ? payload.table ?? null
          : null;
  const autoSearchNameField =
    autoSearchTable !== null ? displayColumnMap[autoSearchTable] ?? null : null;
  const autoSearchValue =
    autoSearchNameField !== null && payload !== null
      ? getFieldValue(payload, autoSearchNameField) ??
        (payload.action === "UPDATE" && entityName !== null ? entityName : null)
      : null;

  const handleApprove = async (e: React.MouseEvent): Promise<void> => {
    e.stopPropagation();
    setIsApproving(true);
    try {
      await api.changeRequests.approve(change.id);
      onActioned();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setIsApproving(false);
    }
  };

  const handleReject = async (e: React.MouseEvent): Promise<void> => {
    e.stopPropagation();
    setIsRejecting(true);
    try {
      await api.changeRequests.reject(change.id);
      onActioned();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setIsRejecting(false);
    }
  };

  const handleAutoSearch = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (autoSearchTable !== null && autoSearchValue !== null) {
      onSearchDuplicate(autoSearchTable, String(autoSearchValue));
    }
  };

  const handleSaveEdits = async (e: React.MouseEvent): Promise<void> => {
    e.stopPropagation();
    if (payload === null || !hasEdits) return;
    if (payload.action === "MERGE") return;
    setIsSaving(true);
    try {
      const updatedFields = fields.map((field) => {
        if (field.fieldName in editedValues) {
          const raw = editedValues[field.fieldName];
          let newVal: string | number;
          if (fkTableMap.has(field.fieldName)) {
            newVal = Number(raw);
          } else if (
            typeof field.new === "number" ||
            (typeof field.old === "number" && !isDeleteToken(field.new))
          ) {
            newVal = Number(raw);
          } else {
            newVal = String(raw);
          }
          return { ...field, new: newVal };
        }
        return field;
      });
      const updatedPayload =
        payload.action === "CREATE"
          ? { ...payload, item: updatedFields }
          : { ...payload, updates: updatedFields };
      await api.changeRequests.update(change.id, updatedPayload);
      setEditedValues({});
      void queryClient.invalidateQueries({ queryKey: ["changeRequests"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="border border-slate-200/60 rounded-xl bg-white shadow-sm">
      <div
        className="flex items-center gap-4 px-5 py-3.5 cursor-pointer hover:bg-slate-50/50 transition-colors"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <span
            className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full font-medium ${getActionBadgeStyle(payload?.action ?? "")}`}
          >
            {payload?.action ?? "?"}
          </span>
          {payload !== null && (
            <span className="text-xs text-slate-400 shrink-0">
              {payload.action === "UPDATE"
                ? payload.table ?? ""
                : payload.table}
            </span>
          )}
          <Link
            to={`/dashboard/change-request/${change.id}`}
            className="font-medium text-blue-600 hover:text-blue-700 hover:underline truncate"
            onClick={(e) => e.stopPropagation()}
          >
            {payload?.action === "UPDATE" && payload.id !== undefined
              ? entityName ?? `#${payload.id}`
              : payload?.action === "MERGE"
                ? `Merge #${payload.sourceId} → #${payload.targetId}`
                : String(labName ?? `Request #${change.id}`)}
          </Link>
          <span className="text-xs text-slate-400 shrink-0">
            {new Date(change.createdAt).toLocaleDateString()}
          </span>
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium rounded-full shrink-0 ${
              change.proposedByKind === "agent"
                ? "bg-violet-100 text-violet-700 ring-1 ring-violet-600/20"
                : "bg-slate-100 text-slate-600 ring-1 ring-slate-500/20"
            }`}
            title={change.proposedByKind === "agent" ? "Proposed by agent" : "Proposed by human"}
          >
            {change.proposedByKind === "agent" ? "Agent" : "Human"}
            {change.proposedByName !== null && (
              <span className="text-slate-400">· {change.proposedByName}</span>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {autoSearchTable !== null && autoSearchValue !== null && (
            <button
              onClick={handleAutoSearch}
              title="Search for similar records"
              className="px-3 py-1.5 text-xs font-medium text-amber-700 bg-amber-50 rounded-lg hover:bg-amber-100 transition-colors inline-flex items-center gap-1"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
              Search in the database
            </button>
          )}
          <button
            onClick={(e) => void handleReject(e)}
            disabled={isRejecting || isApproving}
            className="px-3 py-1.5 text-xs font-medium text-red-600 bg-red-50 rounded-lg hover:bg-red-100 transition-colors disabled:opacity-50"
          >
            {isRejecting ? "..." : "Reject"}
          </button>
          <button
            onClick={(e) => void handleApprove(e)}
            disabled={isApproving || isRejecting}
            className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-500 rounded-lg hover:bg-emerald-600 transition-colors disabled:opacity-50"
          >
            {isApproving ? "..." : "Approve"}
          </button>
          <svg
            className={`w-4 h-4 text-slate-400 transition-transform ${expanded ? "rotate-180" : ""}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </div>

      {gates.length > 0 && (
        <div className="flex items-center gap-2 px-5 pb-3 -mt-1">
          <div className="flex items-center gap-1 ml-auto">
            {gates.map((gate) => {
              const result = gateResultsRaw.find((r) => r.gateId === gate.id);
              const status = result?.status;
              return (
                <div key={gate.id} className="relative group/gate">
                  <span
                    className={`flex items-center justify-center w-4 h-4 rounded-full ${
                      status === "passed"
                        ? "bg-emerald-100 text-emerald-500"
                        : status === "failed"
                          ? "bg-red-100 text-red-400"
                          : status === "not_applicable"
                            ? "bg-slate-100 text-slate-400"
                            : "bg-white text-slate-400 ring-1 ring-slate-200 ring-dashed"
                    }`}
                  >
                    {status === "passed" ? (
                      <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    ) : status === "failed" ? (
                      <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    ) : status === "not_applicable" ? (
                      <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                        <path strokeLinecap="round" d="M5 12h14" />
                      </svg>
                    ) : (
                      <svg className="w-2 h-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <circle cx="12" cy="12" r="8" />
                      </svg>
                    )}
                  </span>
                  <div className="absolute bottom-full right-0 mb-2 w-96 max-w-[90vw] bg-slate-900 text-white text-xs rounded-lg px-3 py-2.5 shadow-xl opacity-0 pointer-events-none group-hover/gate:opacity-100 transition-opacity z-50">
                    <div className="flex items-center gap-2 mb-1">
                      <span
                        className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                          status === "passed"
                            ? "bg-emerald-900/50 text-emerald-400"
                            : status === "failed"
                              ? "bg-red-900/50 text-red-400"
                              : "bg-slate-700/50 text-slate-400"
                        }`}
                      >
                        {status === "passed"
                          ? "Passed"
                          : status === "failed"
                            ? "Failed"
                            : status === "not_applicable"
                              ? "N/A"
                              : "Pending"}
                      </span>
                      <p className="font-medium text-slate-200">{gate.description}</p>
                    </div>
                    {result !== undefined ? (
                      <p className="text-slate-300 leading-relaxed mt-1.5">{result.explanation}</p>
                    ) : (
                      <p className="text-slate-400 italic">Not yet evaluated</p>
                    )}
                    <div className="absolute bottom-0 right-4 translate-y-1/2 rotate-45 w-2 h-2 bg-slate-900" />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {change.comment !== null && (
        <div className="px-5 pb-3 -mt-1">
          <p className="text-sm text-slate-500 italic leading-relaxed">{change.comment}</p>
        </div>
      )}

      {expanded && (
        <div className="border-t border-slate-100 px-5 py-3 space-y-3">
          {payload?.action === "MERGE" ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wider">
                  <th className="pb-2 pr-4 font-medium text-slate-500">Field</th>
                  <th className="pb-2 pr-4 font-medium text-red-500">
                    Source (#{payload.sourceId})
                  </th>
                  <th className="pb-2 pr-4 font-medium text-blue-500">
                    Target (#{payload.targetId})
                  </th>
                  <th className="pb-2 font-medium text-emerald-600">Resolved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {(() => {
                  const allFieldNames = new Set<string>();
                  for (const s of payload.sourceSnapshot) allFieldNames.add(s.fieldName);
                  for (const t of payload.targetSnapshot) allFieldNames.add(t.fieldName);
                  const sourceMap = new Map(payload.sourceSnapshot.map((s) => [s.fieldName, s.value]));
                  const targetMap = new Map(payload.targetSnapshot.map((t) => [t.fieldName, t.value]));
                  const resolutionMap = new Map(payload.fieldResolutions.map((r) => [r.fieldName, r]));
                  return Array.from(allFieldNames).map((fieldName) => {
                    const sourceVal = sourceMap.get(fieldName) ?? null;
                    const targetVal = targetMap.get(fieldName) ?? null;
                    const resolution = resolutionMap.get(fieldName);
                    const resolvedVal = resolution !== undefined ? resolution.resolvedValue : targetVal;
                    const hasResolution = resolution !== undefined;
                    const sourceChosen = hasResolution && resolvedVal === sourceVal && sourceVal !== targetVal;
                    return (
                      <tr key={fieldName}>
                        <td className="py-1.5 pr-4 text-slate-500 font-medium">{fieldName}</td>
                        <td className={`py-1.5 pr-4 ${sourceChosen ? "text-slate-900 font-medium" : "text-slate-400"}`}>
                          {String(sourceVal ?? "—")}
                        </td>
                        <td className={`py-1.5 pr-4 ${!hasResolution || resolvedVal === targetVal ? "text-slate-900 font-medium" : "text-slate-400"}`}>
                          {String(targetVal ?? "—")}
                        </td>
                        <td className="py-1.5">
                          <span className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full ${hasResolution ? "bg-emerald-100 text-emerald-700" : "text-slate-500"}`}>
                            {String(resolvedVal ?? "—")}
                          </span>
                          {resolution?.justification !== undefined && (
                            <p className="text-xs text-slate-400 mt-0.5 italic">{resolution.justification}</p>
                          )}
                        </td>
                      </tr>
                    );
                  });
                })()}
              </tbody>
            </table>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex text-xs text-slate-500 uppercase tracking-wider px-3">
                  <div className="w-36 shrink-0 pr-4 font-medium">Field</div>
                  {payload?.action === "UPDATE" && (
                    <div className="flex-1 pr-4 font-medium">Current</div>
                  )}
                  <div className="flex-1 font-medium">Proposed</div>
                </div>
                {fields.map((field) => {
                  const isDelete = isDeleteToken(field.new);
                  const currentEditValue =
                    field.fieldName in editedValues
                      ? editedValues[field.fieldName]
                      : null;
                  const displayVal = isDelete ? "(deleted)" : String(field.new ?? "");
                  const fkTargetTable = fkTableMap.get(field.fieldName);
                  const fkValue =
                    currentEditValue !== null && currentEditValue !== undefined
                      ? typeof currentEditValue === "number"
                        ? currentEditValue
                        : Number(currentEditValue) || null
                      : isDelete
                        ? null
                        : typeof field.new === "number"
                          ? field.new
                          : Number(field.new) || null;
                  const justifications = linkedEvidence
                    .filter((ev) => ev.fieldJustifications?.[field.fieldName] != null)
                    .map((ev) => ({
                      title: ev.title,
                      evidenceId: ev.evidenceId,
                      url: ev.url,
                      text: ev.fieldJustifications?.[field.fieldName],
                    }));
                  return (
                    <div key={field.fieldName} className="rounded-lg border border-slate-200 bg-slate-50/50 px-3 py-2.5">
                      <div className="flex items-center">
                        <div className="w-36 shrink-0 pr-4">
                          <span className="text-sm font-medium text-slate-600">{field.fieldName}</span>
                        </div>
                        {payload?.action === "UPDATE" && (
                          <div className="flex-1 pr-4 text-sm text-slate-400 align-top">
                            {entity !== undefined
                              ? String(entity[field.fieldName] ?? "—")
                              : String(field.old ?? "—")}
                          </div>
                        )}
                        <div className="flex-1" onClick={(e) => e.stopPropagation()}>
                          {isDelete && currentEditValue === null ? (
                            <span className="text-sm text-slate-400 italic">(deleted)</span>
                          ) : fkTargetTable !== undefined ? (
                            <ForeignKeySearchSelect
                              table={fkTargetTable}
                              value={fkValue}
                              onChange={(id) => {
                                setEditedValues((prev) => ({
                                  ...prev,
                                  [field.fieldName]: id ?? 0,
                                }));
                              }}
                              inputClassName="!px-2 !py-0.5 !text-sm !rounded !border !border-slate-200 !bg-white"
                              containerClassName=""
                            />
                          ) : (
                            <input
                              type="text"
                              value={
                                currentEditValue !== null && currentEditValue !== undefined
                                  ? String(currentEditValue)
                                  : displayVal
                              }
                              onChange={(e) => {
                                setEditedValues((prev) => ({
                                  ...prev,
                                  [field.fieldName]: e.target.value,
                                }));
                              }}
                              className={`w-full px-2 py-1 text-sm rounded border focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                                currentEditValue !== null && currentEditValue !== undefined
                                  ? "border-blue-300 bg-blue-50 text-blue-900 font-medium"
                                  : "border-slate-200 bg-white text-slate-900"
                              }`}
                            />
                          )}
                        </div>
                      </div>
                      {justifications.length > 0 && (
                        <div className="mt-1.5 pl-36 space-y-0.5">
                          {justifications.map((j, i) => (
                            <p key={i} className="text-xs text-slate-500 italic leading-relaxed">
                              {j.text}{" "}
                              <Link
                                to={`/dashboard/evidence/${j.evidenceId}`}
                                className="text-blue-500 hover:text-blue-600 not-italic"
                                onClick={(e) => e.stopPropagation()}
                              >
                                [{j.title}]
                              </Link>
                              {j.url !== null && (
                                <>
                                  {" "}
                                  <a
                                    href={j.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-500 hover:text-blue-600 not-italic"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    [Source]
                                  </a>
                                </>
                              )}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {hasEdits && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={(e) => void handleSaveEdits(e)}
                    disabled={isSaving}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-blue-500 rounded-lg hover:bg-blue-600 transition-colors disabled:opacity-50"
                  >
                    {isSaving ? "Saving..." : "Save Changes"}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditedValues({});
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors"
                  >
                    Discard
                  </button>
                  <span className="text-xs text-slate-400">
                    {Object.keys(editedValues).length} field
                    {Object.keys(editedValues).length === 1 ? "" : "s"} modified
                  </span>
                </div>
              )}
            </>
          )}

          <div className="border-t border-slate-100 pt-3">
            <h4 className="text-xs font-medium text-slate-500 uppercase tracking-wider mb-3">
              Evidence ({linkedEvidence.length})
            </h4>
            {evidenceLoading ? (
              <p className="text-xs text-slate-400">Loading evidence...</p>
            ) : linkedEvidence.length === 0 ? (
              <p className="text-sm text-slate-400 mb-3">
                No evidence linked yet. Add evidence below to support this change.
              </p>
            ) : (
              <div className="space-y-3 mb-3">
                {linkedEvidence.map((link) => (
                  <div
                    key={link.id}
                    className="flex gap-3 p-3 bg-slate-50 rounded-xl border border-slate-100"
                  >
                    <div className="w-16 h-20 bg-slate-200 rounded-lg shrink-0 flex items-center justify-center">
                      <svg className="w-6 h-6 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={1.5}
                          d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                        />
                      </svg>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <Link
                          to={`/dashboard/evidence/${link.evidenceId}`}
                          className="text-sm font-semibold text-blue-600 hover:text-blue-700 hover:underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {link.title}
                        </Link>
                        <button
                          onClick={async (e) => {
                            e.stopPropagation();
                            try {
                              await api.changeRequests.unlinkEvidence(change.id, link.id);
                              void queryClient.invalidateQueries({
                                queryKey: ["changeRequestEvidence", change.id],
                              });
                            } catch (err) {
                              toast.error(
                                err instanceof Error ? err.message : "Failed to remove evidence",
                              );
                            }
                          }}
                          className="text-slate-400 hover:text-red-500 transition-colors shrink-0 text-xs cursor-pointer"
                          title="Remove evidence"
                        >
                          ✕
                        </button>
                      </div>
                      {link.comment !== null && (
                        <p className="text-sm text-slate-600 mt-1 leading-relaxed">{link.comment}</p>
                      )}
                      {link.url !== null && (
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-slate-400 hover:text-slate-600 mt-1 inline-flex items-center gap-1 truncate max-w-full"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {link.url}
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div onClick={(e) => e.stopPropagation()}>
              <EvidenceSearchSelect
                value={null}
                onChange={async (evidenceId) => {
                  if (evidenceId === null) return;
                  try {
                    await api.changeRequests.linkEvidence(change.id, evidenceId);
                    void queryClient.invalidateQueries({
                      queryKey: ["changeRequestEvidence", change.id],
                    });
                  } catch (err) {
                    toast.error(
                      err instanceof Error ? err.message : "Failed to link evidence",
                    );
                  }
                }}
                placeholder="Search and add evidence..."
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// --- Main Inbox Page ---

export function InboxPage() {
  const queryClient = useQueryClient();
  const [searchTable, setSearchTable] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isAcceptingAll, setIsAcceptingAll] = useState(false);
  const [inboxFilter, setInboxFilter] = useState("");

  const { data: entityMeta = [] } = useQuery({
    queryKey: ["entity-meta"],
    queryFn: () => api.entityMeta.list(),
    staleTime: 5 * 60 * 1000,
  });

  const { data: gates = [] } = useQuery({
    queryKey: ["gates"],
    queryFn: () => api.gates.list(),
  });

  // Pick the first entity-meta table as the default search target once meta loads.
  useEffect(() => {
    if (searchTable === "" && entityMeta.length > 0) {
      setSearchTable(entityMeta[0]!.tableName);
    }
  }, [entityMeta, searchTable]);

  const {
    data: changeRequests = [],
    isLoading,
    isFetching,
    isError,
    error,
  } = useQuery({
    queryKey: ["changeRequests"],
    refetchOnMount: "always",
    queryFn: () => api.changeRequests.list("pending"),
  });

  useEffect(() => {
    if (isError) {
      toast.error(
        error instanceof Error ? error.message : "Failed to load change requests",
      );
    }
  }, [isError, error]);

  const handleActioned = (): void => {
    void queryClient.invalidateQueries({ queryKey: ["changeRequests"] });
  };

  const handleAcceptAll = async (): Promise<void> => {
    if (changeRequests.length === 0) return;
    setIsAcceptingAll(true);
    let succeeded = 0;
    let failed = 0;
    for (const cr of changeRequests) {
      try {
        await api.changeRequests.approve(cr.id);
        succeeded++;
      } catch (err) {
        failed++;
        console.error(`[accept-all] Failed to approve CR ${cr.id}:`, err);
      }
    }
    if (failed > 0) {
      toast.error(`Approved ${succeeded}, failed ${failed}`);
    } else {
      toast.success(`Approved all ${succeeded} change requests`);
    }
    await queryClient.invalidateQueries({ queryKey: ["changeRequests"] });
    setIsAcceptingAll(false);
  };

  const handleSearchDuplicate = (table: string, query: string): void => {
    setSearchTable(table);
    setSearchQuery(query);
  };

  const filterLower = inboxFilter.toLowerCase();
  const filteredChangeRequests = filterLower === ""
    ? changeRequests
    : changeRequests.filter((cr) => {
        const payload = parsePayload(cr.payload);
        const parts: string[] = [
          String(cr.id),
          cr.proposedByName ?? "",
          payload?.action ?? "",
        ];
        if (payload !== null && payload.action !== "MERGE") {
          const fields = payload.action === "CREATE" ? payload.item : payload.updates;
          parts.push(payload.table ?? "");
          for (const f of fields) {
            parts.push(f.fieldName);
            if (f.new !== null && !isDeleteToken(f.new)) parts.push(String(f.new));
          }
        }
        if (payload?.action === "MERGE") {
          parts.push(payload.table ?? "", String(payload.sourceId), String(payload.targetId));
        }
        return parts.some((p) => p.toLowerCase().includes(filterLower));
      });

  return (
    <div className="flex gap-6 h-[calc(100vh-8rem)]">
      <div className="w-1/2 min-w-0 space-y-6 overflow-y-auto">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Inbox</h1>
            <p className="text-slate-500 mt-1">
              {isLoading
                ? "Loading..."
                : isError
                  ? "Unable to load"
                  : changeRequests.length === 0
                    ? isFetching
                      ? "Refreshing..."
                      : "All caught up"
                    : `${
                        filteredChangeRequests.length === changeRequests.length
                          ? changeRequests.length
                          : `${filteredChangeRequests.length} / ${changeRequests.length}`
                      } pending change request${changeRequests.length === 1 ? "" : "s"}${isFetching ? " (refreshing...)" : ""}`}
            </p>
          </div>
          <div className="flex gap-2">
            {changeRequests.length > 0 && (
              <button
                onClick={() => void handleAcceptAll()}
                disabled={isAcceptingAll || isFetching}
                className="px-4 py-2 text-sm font-medium text-white bg-emerald-500 rounded-xl hover:bg-emerald-600 transition-colors shadow-sm disabled:opacity-50"
              >
                {isAcceptingAll ? "Accepting..." : `Accept All (${changeRequests.length})`}
              </button>
            )}
            <Link
              to="/dashboard/evidence/add"
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors"
            >
              + Add Evidence
            </Link>
            <Link
              to="/dashboard/change-request/new"
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-xl hover:bg-slate-800 transition-colors shadow-sm"
            >
              + New Request
            </Link>
          </div>
        </div>

        {changeRequests.length > 0 && (
          <input
            type="text"
            value={inboxFilter}
            onChange={(e) => setInboxFilter(e.target.value)}
            placeholder="Filter change requests..."
            className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        )}

        {isLoading || (isFetching && isAcceptingAll) ? (
          <div className="bg-white rounded-2xl border border-slate-200/60 p-12 text-center shadow-sm">
            <p className="text-slate-500">Loading change requests...</p>
          </div>
        ) : isError ? (
          <div className="bg-white rounded-2xl border border-red-200/60 p-12 text-center shadow-sm">
            <div className="w-16 h-16 bg-red-50 rounded-full flex items-center justify-center mx-auto mb-4">
              <span className="text-2xl text-red-400">!</span>
            </div>
            <p className="text-red-600 font-medium">Could not load change requests</p>
            <p className="text-slate-400 text-sm mt-1">
              Check your connection and try again
            </p>
          </div>
        ) : changeRequests.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/60 p-12 text-center shadow-sm">
            <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <span className="text-2xl">✓</span>
            </div>
            <p className="text-slate-500">No pending change requests</p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredChangeRequests.map((change) => (
              <InlineChangeRequest
                key={change.id}
                change={change}
                entityMeta={entityMeta}
                gates={gates}
                onActioned={handleActioned}
                onSearchDuplicate={handleSearchDuplicate}
              />
            ))}
          </div>
        )}
      </div>

      <div className="w-1/2 min-w-0">
        <RecordSearchPanel
          table={searchTable}
          query={searchQuery}
          onTableChange={setSearchTable}
          onQueryChange={setSearchQuery}
          entityMeta={entityMeta}
        />
      </div>
    </div>
  );
}
