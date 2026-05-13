/**
 * Editable grid — simplified after the previous floating-overlay version
 * proved fiddly. New model:
 *
 *   - Click any cell in a row → the entire row enters edit mode and EVERY
 *     editable cell in that row shows an inline input simultaneously. You
 *     can tab between them.
 *   - Save / Cancel buttons in an action row directly beneath.
 *   - A persistent "new row" sits at the top whenever `onCreateNew` is set;
 *     its inputs are always visible, plus an action row beneath when any
 *     field has been touched.
 *
 * The table uses `table-layout: fixed` with a `<colgroup>` so column widths
 * are stable regardless of input content — typing a long value doesn't push
 * other columns around.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "react-toastify";

export type EditableRow = Record<string, string | number | null> & { id: number };

export type SortState = { column: string; direction: "asc" | "desc" } | null;

export type ColumnDefinition = {
  key: string;
  label: string;
  input: "text" | "number" | "select";
  options?: Array<{ value: string; label: string }>;
  valueType?: "string" | "number";
  required?: boolean;
  readOnly?: boolean;
  width?: number;
  sortable?: boolean;
  renderCell?: (params: {
    value: string | number | null;
    row: EditableRow;
  }) => ReactNode;
  renderEditor?: (params: {
    value: string;
    onChange: (value: string) => void;
    autoFocus: boolean;
  }) => ReactNode;
};

type Props = {
  columns: ColumnDefinition[];
  rows: EditableRow[];
  isLoading: boolean;
  isFetching?: boolean;
  errorMessage?: string | null;
  totalCount: number;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onSubmitRow: (
    rowId: number,
    changes: Record<string, string | number | null>
  ) => Promise<string | void>;
  onCreateNew?: (values: Record<string, string | number | null>) => Promise<string | void>;
  onDeleteRow?: (rowId: number) => Promise<void>;
  sort?: SortState;
  onSortChange?: (sort: SortState) => void;
};

export function EditableGrid({
  columns,
  rows,
  isLoading,
  isFetching,
  errorMessage,
  totalCount,
  page,
  totalPages,
  onPageChange,
  onSubmitRow,
  onCreateNew,
  onDeleteRow,
  sort,
  onSortChange,
}: Props) {
  const [editingRowId, setEditingRowId] = useState<number | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [savingRowId, setSavingRowId] = useState<number | null>(null);

  const showNewRow = onCreateNew !== undefined;
  const [newRowValues, setNewRowValues] = useState<Record<string, string>>({});
  const [isSavingNewRow, setIsSavingNewRow] = useState(false);

  const optionsByKey = useMemo(() => {
    const map = new Map<string, Map<string, string>>();
    for (const col of columns) {
      if (col.input === "select" && col.options !== undefined) {
        map.set(col.key, new Map(col.options.map((o) => [o.value, o.label])));
      }
    }
    return map;
  }, [columns]);

  const firstEditableKey =
    columns.find((c) => c.readOnly !== true)?.key ?? null;

  const startEdit = (row: EditableRow) => {
    const draft: Record<string, string> = {};
    for (const col of columns) {
      const raw = row[col.key];
      draft[col.key] = raw === null || raw === undefined ? "" : String(raw);
    }
    setEditValues(draft);
    setEditingRowId(row.id);
  };

  const cancelEdit = () => {
    setEditingRowId(null);
    setEditValues({});
  };

  const cancelNewRow = () => setNewRowValues({});

  const parseValue = (
    col: ColumnDefinition,
    raw: string
  ): string | number | undefined => {
    if (col.readOnly === true) return undefined;
    const t = raw.trim();
    if (t === "") {
      if (col.required === true) throw new Error(`${col.label} is required`);
      return undefined;
    }
    if (col.input === "number" || (col.input === "select" && col.valueType === "number")) {
      const n = Number(t);
      if (Number.isNaN(n)) throw new Error(`${col.label} must be a number`);
      return n;
    }
    return t;
  };

  const handleSubmit = async (row: EditableRow) => {
    if (savingRowId !== null) return;
    try {
      const changes: Record<string, string | number | null> = {};
      for (const col of columns) {
        if (col.readOnly === true) continue;
        const raw = editValues[col.key] ?? "";
        const parsed = parseValue(col, raw);
        if (parsed === undefined) continue;
        const original = row[col.key];
        if (col.input === "number" && typeof original === "number" && original === parsed) continue;
        if (String(original ?? "") === String(parsed)) continue;
        changes[col.key] = parsed;
      }
      if (Object.keys(changes).length === 0) {
        throw new Error("No changes detected. Modify at least one field.");
      }
      setSavingRowId(row.id);
      const msg = await onSubmitRow(row.id, changes);
      toast.success(msg ?? "Saved.");
      cancelEdit();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSavingRowId(null);
    }
  };

  const handleSubmitNew = async () => {
    if (isSavingNewRow || onCreateNew === undefined) return;
    try {
      const values: Record<string, string | number | null> = {};
      for (const col of columns) {
        if (col.readOnly === true) continue;
        const raw = newRowValues[col.key] ?? "";
        const parsed = parseValue(col, raw);
        if (parsed === undefined) continue;
        values[col.key] = parsed;
      }
      if (Object.keys(values).length === 0) throw new Error("Fill in at least one field.");
      setIsSavingNewRow(true);
      const msg = await onCreateNew(values);
      toast.success(msg ?? "Created.");
      cancelNewRow();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create");
    } finally {
      setIsSavingNewRow(false);
    }
  };

  if (errorMessage !== null && errorMessage !== undefined) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        {errorMessage}
      </div>
    );
  }

  const totalCols = columns.length + (onDeleteRow !== undefined ? 1 : 0);
  const hasNewRowInput = Object.values(newRowValues).some((v) => v.trim() !== "");

  return (
    <div className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
      <div className="overflow-x-auto">
        <table
          className="border-collapse text-sm"
          style={{ tableLayout: "fixed", width: totalWidth(columns, onDeleteRow !== undefined) }}
        >
          <colgroup>
            {columns.map((c) => (
              <col key={c.key} width={c.width ?? 180} />
            ))}
            {onDeleteRow !== undefined ? <col width={40} /> : null}
          </colgroup>

          <thead className="bg-slate-50">
            <tr>
              {columns.map((col) => {
                const sortable = col.sortable !== false && onSortChange !== undefined;
                const sorted = sort?.column === col.key;
                return (
                  <th
                    key={col.key}
                    onClick={
                      sortable
                        ? () => {
                            if (!sorted) {
                              onSortChange?.({ column: col.key, direction: "asc" });
                            } else if (sort?.direction === "asc") {
                              onSortChange?.({ column: col.key, direction: "desc" });
                            } else {
                              onSortChange?.(null);
                            }
                          }
                        : undefined
                    }
                    className={`px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider border-b border-slate-200 ${
                      sortable ? "cursor-pointer select-none hover:text-slate-900 hover:bg-slate-100" : ""
                    }`}
                  >
                    <span className="flex items-center gap-1">
                      {col.label}
                      {sorted ? (
                        <span className="text-slate-700">{sort?.direction === "asc" ? "↑" : "↓"}</span>
                      ) : null}
                    </span>
                  </th>
                );
              })}
              {onDeleteRow !== undefined ? <th className="border-b border-slate-200" /> : null}
            </tr>
          </thead>

          <tbody>
            {showNewRow ? (
              <>
                <tr className="bg-emerald-50/40 border-l-2 border-l-emerald-500">
                  {columns.map((col, idx) => {
                    const value = newRowValues[col.key] ?? "";
                    return (
                      <td key={col.key} className="align-middle h-10 border-r border-slate-100 p-1">
                        {col.readOnly === true ? (
                          <span className="text-slate-400 italic px-2">—</span>
                        ) : (
                          <InlineEditor
                            col={col}
                            value={value}
                            autoFocus={idx === 0 && hasNewRowInput === false}
                            onChange={(v) =>
                              setNewRowValues((prev) => ({ ...prev, [col.key]: v }))
                            }
                            tone="emerald"
                          />
                        )}
                      </td>
                    );
                  })}
                  {onDeleteRow !== undefined ? <td className="border-r border-slate-100" /> : null}
                </tr>
                {hasNewRowInput ? (
                  <tr className="bg-emerald-50">
                    <td colSpan={totalCols} className="px-3 py-2">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="text-emerald-700 font-medium">New row:</span>
                        <button
                          type="button"
                          onClick={() => void handleSubmitNew()}
                          disabled={isSavingNewRow}
                          className="h-7 px-3 rounded border border-emerald-300 bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                        >
                          {isSavingNewRow ? "Creating…" : "Create"}
                        </button>
                        <button
                          type="button"
                          onClick={cancelNewRow}
                          disabled={isSavingNewRow}
                          className="h-7 px-3 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </>
            ) : null}

            {isLoading ? (
              <tr>
                <td colSpan={totalCols} className="p-6 text-center text-slate-500">
                  Loading…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={totalCols} className="p-6 text-center text-slate-500 italic">
                  No rows.
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const isEditing = editingRowId === row.id;
                return (
                  <Fragment key={row.id}>
                    <tr
                      className={`border-t border-slate-100 ${
                        isEditing
                          ? "bg-blue-50/40"
                          : "odd:bg-white even:bg-slate-50/40 hover:bg-blue-50/30"
                      } group`}
                    >
                      {columns.map((col) => {
                        const rawCell = row[col.key];
                        const original: string | number | null =
                          rawCell === undefined ? null : rawCell;
                        const draftValue = editValues[col.key] ?? "";
                        if (isEditing) {
                          return (
                            <td
                              key={col.key}
                              className="align-middle h-10 border-r border-slate-100 p-1"
                            >
                              {col.readOnly === true ? (
                                <DisplayValue
                                  col={col}
                                  value={original}
                                  row={row}
                                  options={optionsByKey.get(col.key)}
                                />
                              ) : (
                                <InlineEditor
                                  col={col}
                                  value={draftValue}
                                  autoFocus={col.key === firstEditableKey}
                                  onChange={(v) =>
                                    setEditValues((prev) => ({ ...prev, [col.key]: v }))
                                  }
                                  tone="blue"
                                />
                              )}
                            </td>
                          );
                        }
                        return (
                          <td
                            key={col.key}
                            onClick={
                              col.readOnly === true ? undefined : () => startEdit(row)
                            }
                            className={`align-middle h-10 border-r border-slate-100 ${
                              col.readOnly === true ? "bg-slate-50" : "cursor-text"
                            }`}
                          >
                            <DisplayValue
                              col={col}
                              value={original}
                              row={row}
                              options={optionsByKey.get(col.key)}
                            />
                          </td>
                        );
                      })}
                      {onDeleteRow !== undefined ? (
                        <td className="align-middle text-right pr-2">
                          {!isEditing ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                if (confirm(`Delete row #${row.id}?`)) void onDeleteRow(row.id);
                              }}
                              className="opacity-0 group-hover:opacity-100 text-xs text-rose-600 hover:text-rose-800"
                            >
                              ✕
                            </button>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                    {isEditing ? (
                      <tr className="bg-blue-50">
                        <td colSpan={totalCols} className="px-3 py-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="text-blue-700 font-medium">Edit row #{row.id}:</span>
                            <button
                              type="button"
                              onClick={() => void handleSubmit(row)}
                              disabled={savingRowId === row.id}
                              className="h-7 px-3 rounded border border-blue-300 bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                            >
                              {savingRowId === row.id ? "Saving…" : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={cancelEdit}
                              disabled={savingRowId === row.id}
                              className="h-7 px-3 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="px-3 py-2 border-t border-slate-100 flex items-center justify-between text-sm">
        <span className="text-slate-500">
          <span className="font-medium text-slate-700">{totalCount}</span> records
          {isFetching === true ? <span className="ml-2 text-xs text-slate-400">Loading…</span> : null}
        </span>
        {totalPages > 1 ? (
          <div className="flex items-center gap-1">
            <PageBtn disabled={page <= 1} onClick={() => onPageChange(1)}>First</PageBtn>
            <PageBtn disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Prev</PageBtn>
            <span className="px-2 text-xs text-slate-600">
              Page <span className="font-medium text-slate-900">{page}</span> of{" "}
              <span className="font-medium text-slate-900">{totalPages}</span>
            </span>
            <PageBtn disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>Next</PageBtn>
            <PageBtn disabled={page >= totalPages} onClick={() => onPageChange(totalPages)}>Last</PageBtn>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function InlineEditor({
  col,
  value,
  autoFocus,
  onChange,
  tone,
}: {
  col: ColumnDefinition;
  value: string;
  autoFocus: boolean;
  onChange: (next: string) => void;
  tone: "blue" | "emerald";
}) {
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);

  useEffect(() => {
    if (autoFocus) {
      // setTimeout 0 to outrun any focus-stealing that happens during the
      // initial render (browser default focus from the click, react-toastify
      // reflow, etc.).
      const id = setTimeout(() => inputRef.current?.focus(), 0);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [autoFocus]);

  if (col.renderEditor !== undefined) {
    return col.renderEditor({ value, onChange, autoFocus });
  }

  const borderClass =
    tone === "emerald"
      ? "border-emerald-300 focus:border-emerald-500"
      : "border-slate-300 focus:border-blue-500";
  const className = `w-full h-8 px-2 text-sm bg-white border ${borderClass} rounded focus:outline-none box-border`;

  if (col.input === "select") {
    return (
      <select
        ref={(el) => {
          inputRef.current = el;
        }}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
        className={`${className} appearance-none`}
      >
        <option value="">Select…</option>
        {(col.options ?? []).map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  }

  return (
    <input
      ref={(el) => {
        inputRef.current = el;
      }}
      type={col.input === "number" ? "number" : "text"}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoFocus={autoFocus}
      className={className}
    />
  );
}

function DisplayValue({
  col,
  value,
  row,
  options,
}: {
  col: ColumnDefinition;
  value: string | number | null;
  row: EditableRow;
  options?: Map<string, string>;
}) {
  if (col.renderCell !== undefined) {
    return <div className="px-3 py-2 truncate">{col.renderCell({ value, row })}</div>;
  }
  const text =
    value === null || value === undefined || value === ""
      ? "—"
      : options?.get(String(value)) ?? String(value);
  return (
    <div
      className={`px-3 py-2 truncate ${text === "—" ? "text-slate-400" : ""}`}
      title={String(value ?? "")}
    >
      {text}
    </div>
  );
}

function PageBtn({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="h-8 px-2 text-xs rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 disabled:opacity-40 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

function totalWidth(columns: ColumnDefinition[], withDeleteCol: boolean): number {
  return columns.reduce((s, c) => s + (c.width ?? 180), 0) + (withDeleteCol ? 40 : 0);
}
