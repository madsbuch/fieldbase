/**
 * Create a new CREATE change request for any workspace table. The form is
 * driven by `/api/schema` + `/api/schema/relations` so it adapts to whatever
 * tables and FKs exist. Two submit paths:
 *
 *   - "Create Change Request" → POSTs the CR and returns to the inbox
 *   - "Apply Now"             → POSTs + immediately approves (auto-applied
 *                                CRs are how power users skip the queue)
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { toast } from "react-toastify";
import { api, type ForeignKeyRow, type SchemaColumn } from "../../api";
import { ForeignKeySearchSelect } from "../../components/ForeignKeySearchSelect";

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

export function ChangeRequestNewPage() {
  const navigate = useNavigate();

  const { data: schemaData, isLoading: schemaLoading } = useQuery({
    queryKey: ["schema"],
    queryFn: () => api.schema.get(),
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

  const [activeTable, setActiveTable] = useState<string>("");
  const [formData, setFormData] = useState<Record<string, string>>({});
  const [fkValues, setFkValues] = useState<Record<string, number | null>>({});
  const [submitMode, setSubmitMode] = useState<"request" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (tableNames.length > 0 && activeTable === "") {
      const first = tableNames[0];
      if (first !== undefined) setActiveTable(first);
    }
  }, [tableNames, activeTable]);

  useEffect(() => {
    setFormData({});
    setFkValues({});
    setError(null);
  }, [activeTable]);

  const editableColumns = useMemo<SchemaColumn[]>(() => {
    if (activeTable === "" || schemaData === undefined) return [];
    return (schemaData[activeTable] ?? []).filter(
      (col) => !HIDDEN_COLUMNS.has(col.column_name),
    );
  }, [activeTable, schemaData]);

  const fkMap = useMemo(() => {
    const map = new Map<string, ForeignKeyRow>();
    if (activeTable === "" || relations === undefined) return map;
    for (const fk of relations[activeTable] ?? []) map.set(fk.column_name, fk);
    return map;
  }, [activeTable, relations]);

  const setField = (key: string, value: string): void => {
    setFormData((prev) => ({ ...prev, [key]: value }));
  };
  const setFk = (key: string, value: number | null): void => {
    setFkValues((prev) => ({ ...prev, [key]: value }));
  };

  const submitChanges = async (mode: "request" | "apply"): Promise<void> => {
    if (submitMode !== null || activeTable === "") return;
    setError(null);
    setSubmitMode(mode);
    try {
      const itemFields: Array<
        | { fieldName: string; old: string; new: string }
        | { fieldName: string; old: number; new: number }
      > = [];

      for (const col of editableColumns) {
        const colName = col.column_name;
        if (fkMap.has(colName)) {
          const fkVal = fkValues[colName];
          if (fkVal != null) {
            itemFields.push({ fieldName: colName, old: 0, new: fkVal });
          }
        } else {
          const raw = formData[colName];
          if (raw !== undefined && raw !== "") {
            if (isNumericType(col.data_type)) {
              const parsed = Number(raw);
              if (!Number.isNaN(parsed)) {
                itemFields.push({ fieldName: colName, old: 0, new: parsed });
              }
            } else {
              itemFields.push({ fieldName: colName, old: "", new: raw });
            }
          }
        }
      }

      if (itemFields.length === 0) {
        setError("Please fill in at least one field.");
        setSubmitMode(null);
        return;
      }

      const payload = {
        action: "CREATE" as const,
        table: activeTable,
        item: itemFields,
      };

      const created = await api.changeRequests.create(payload);

      if (mode === "apply") {
        await api.changeRequests.approve(created.id);
        toast.success("Change request created and applied");
      } else {
        toast.success("Change request created");
      }
      navigate("/dashboard");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to create change request";
      setError(message);
      toast.error(message);
    } finally {
      setSubmitMode(null);
    }
  };

  if (schemaLoading) {
    return (
      <div className="max-w-2xl mx-auto py-20 text-center text-slate-500">
        Loading schema...
      </div>
    );
  }

  const filledFieldCount = editableColumns.filter((col) => {
    if (fkMap.has(col.column_name)) return fkValues[col.column_name] != null;
    return (formData[col.column_name] ?? "") !== "";
  }).length;

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-8">
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-700 mb-4 group"
        >
          <svg className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          Back to Inbox
        </Link>
        <h1 className="text-2xl font-bold text-slate-900">Create Change Request</h1>
        <p className="text-slate-500 mt-1">Add a new record to any table in the database</p>
      </div>

      <div className="mb-6">
        <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">
          Target Table
        </label>
        <div className="flex flex-wrap gap-2">
          {tableNames.length === 0 ? (
            <p className="text-sm text-slate-400">No workspace tables found.</p>
          ) : (
            tableNames.map((table) => (
              <button
                key={table}
                type="button"
                onClick={() => setActiveTable(table)}
                className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${
                  activeTable === table
                    ? "bg-slate-900 text-white shadow-md"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                {formatColumnLabel(table)}
              </button>
            ))
          )}
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitChanges("request");
        }}
        className="space-y-6"
      >
        {error !== null && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        {activeTable !== "" && editableColumns.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm overflow-visible">
            <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                {formatColumnLabel(activeTable)} Fields
              </h3>
              <span className="text-xs text-slate-400">
                {filledFieldCount} of {editableColumns.length} filled
              </span>
            </div>
            <div className="divide-y divide-slate-100">
              {editableColumns.map((col) => {
                const fk = fkMap.get(col.column_name);
                return (
                  <div key={col.column_name} className="px-6 py-4 flex items-center gap-4">
                    <label className="w-40 shrink-0 text-sm font-medium text-slate-500">
                      {formatColumnLabel(col.column_name)}
                    </label>
                    <div className="flex-1">
                      {fk !== undefined ? (
                        <ForeignKeySearchSelect
                          table={fk.foreign_table_name}
                          value={fkValues[col.column_name] ?? null}
                          onChange={(v) => setFk(col.column_name, v)}
                        />
                      ) : isNumericType(col.data_type) ? (
                        <input
                          type="number"
                          value={formData[col.column_name] ?? ""}
                          onChange={(e) => setField(col.column_name, e.target.value)}
                          placeholder={`Enter ${formatColumnLabel(col.column_name).toLowerCase()}`}
                          className="w-full px-4 py-2 bg-slate-50 border-0 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all"
                        />
                      ) : (
                        <input
                          type="text"
                          value={formData[col.column_name] ?? ""}
                          onChange={(e) => setField(col.column_name, e.target.value)}
                          placeholder={`Enter ${formatColumnLabel(col.column_name).toLowerCase()}`}
                          className="w-full px-4 py-2 bg-slate-50 border-0 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all"
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTable !== "" && editableColumns.length === 0 && !schemaLoading && (
          <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm p-12 text-center">
            <p className="text-slate-400 text-sm">No editable columns found for this table.</p>
          </div>
        )}

        <div className="flex items-center justify-between pt-4">
          <Link
            to="/dashboard"
            className="px-4 py-2.5 text-sm font-medium text-slate-500 hover:text-slate-700"
          >
            Cancel
          </Link>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={submitMode !== null || activeTable === ""}
              onClick={() => void submitChanges("apply")}
              className="px-6 py-2.5 text-sm font-medium text-white bg-emerald-600 rounded-xl hover:bg-emerald-700 transition-all shadow-md disabled:opacity-50"
            >
              {submitMode === "apply" ? "Applying..." : "Apply Now"}
            </button>
            <button
              type="submit"
              disabled={submitMode !== null || activeTable === ""}
              className="px-6 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-xl hover:bg-blue-700 transition-all shadow-md disabled:opacity-50"
            >
              {submitMode === "request" ? "Submitting..." : "Create Change Request"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
