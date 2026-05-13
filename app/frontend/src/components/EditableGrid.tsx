import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "react-toastify";

export type EditableRow = Record<string, string | number | null> & {
  id: number;
};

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
  filterable?: boolean;
  renderCell?: (params: {
    value: string | number | null;
    row: EditableRow;
  }) => ReactNode;
  renderEditor?: (params: {
    value: string;
    onChange: (value: string) => void;
    isActive: boolean;
  }) => ReactNode;
};

export type SortState = {
  column: string;
  direction: "asc" | "desc";
} | null;

export type FilterState = Record<string, string>;

export type IntrinsicColumnDef = {
  width: number;
  label: string;
  renderCell: (row: EditableRow) => ReactNode;
  renderNewRow?: () => ReactNode;
};

type EditableGridProps = {
  columns: ColumnDefinition[];
  rows: EditableRow[];
  isLoading: boolean;
  errorMessage?: string | null;
  totalCount: number;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  isFetching?: boolean;
  onSubmitRow: (
    rowId: number,
    changes: Record<string, string | number | null>,
    mode: "apply" | "request",
    options?: { evidenceUrl?: string; evidenceComment?: string },
  ) => Promise<string | void>;
  onCreateNew?: (
    values: Record<string, string | number | null>,
    mode: "apply" | "request",
    options?: { evidenceUrl?: string; evidenceComment?: string },
  ) => Promise<string | void>;
  rowLabel: string;
  sort?: SortState;
  onSortChange?: (sort: SortState) => void;
  filters?: FilterState;
  onFilterChange?: (filters: FilterState) => void;
  onColumnsReorder?: (columnKeys: string[]) => void;
  columnWidths?: Record<string, number>;
  onColumnResize?: (columnKey: string, width: number) => void;
  intrinsicColumn?: IntrinsicColumnDef;
};

function formatValue(value: string | number | null): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  return String(value);
}

function buildOptionLabelMap(
  options: Array<{ value: string; label: string }> | undefined,
): Map<string, string> {
  if (!options) {
    return new Map();
  }
  return new Map(options.map((option) => [option.value, option.label]));
}

export function EditableGrid({
  columns,
  rows,
  isLoading,
  errorMessage,
  totalCount,
  page,
  totalPages,
  onPageChange,
  isFetching,
  onSubmitRow,
  onCreateNew,
  sort,
  onSortChange,
  filters,
  onFilterChange,
  onColumnsReorder,
  columnWidths,
  onColumnResize,
  intrinsicColumn,
}: EditableGridProps) {
  const [editingRowId, setEditingRowId] = useState<number | null>(null);
  const [activeCellKey, setActiveCellKey] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [savingRowId, setSavingRowId] = useState<number | null>(null);
  const showNewRow = !!onCreateNew;
  const [newRowValues, setNewRowValues] = useState<Record<string, string>>({});
  const [newRowActiveCellKey, setNewRowActiveCellKey] = useState<string | null>(
    null,
  );
  const [isSavingNewRow, setIsSavingNewRow] = useState(false);
  const [newRowEvidenceUrl, setNewRowEvidenceUrl] = useState("");
  const [newRowEvidenceComment, setNewRowEvidenceComment] = useState("");
  const [editRowEvidenceUrl, setEditRowEvidenceUrl] = useState("");
  const [editRowEvidenceComment, setEditRowEvidenceComment] = useState("");
  const newRowRef = useRef<HTMLTableRowElement | null>(null);
  const newRowCellRefs = useRef(new Map<string, HTMLTableCellElement>());
  const [newRowCellOverlayStyle, setNewRowCellOverlayStyle] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);
  const [newRowActionOverlayStyle, setNewRowActionOverlayStyle] = useState<{
    top: number;
  } | null>(null);
  const tableWrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<number, HTMLTableRowElement>());
  const cellRefs = useRef(new Map<string, HTMLTableCellElement>());
  const [cellOverlayStyle, setCellOverlayStyle] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);
  const [actionOverlayStyle, setActionOverlayStyle] = useState<{
    top: number;
  } | null>(null);

  // Column resize state
  const resizeRef = useRef<{
    columnKey: string;
    startX: number;
    startWidth: number;
  } | null>(null);
  const [resizingColumnKey, setResizingColumnKey] = useState<string | null>(null);
  const [resizeDelta, setResizeDelta] = useState(0);

  const getColumnWidth = (col: ColumnDefinition) =>
    columnWidths?.[col.key] ?? col.width ?? 180;

  useEffect(() => {
    if (!resizingColumnKey) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!resizeRef.current) return;
      setResizeDelta(e.clientX - resizeRef.current.startX);
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (!resizeRef.current) return;
      const { columnKey, startWidth, startX } = resizeRef.current;
      const newWidth = Math.max(40, startWidth + (e.clientX - startX));
      resizeRef.current = null;
      setResizingColumnKey(null);
      setResizeDelta(0);
      onColumnResize?.(columnKey, newWidth);
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [resizingColumnKey, onColumnResize]);

  // Column drag-and-drop reordering state
  const [draggedColumnKey, setDraggedColumnKey] = useState<string | null>(null);
  const [dragOverColumnKey, setDragOverColumnKey] = useState<string | null>(
    null,
  );
  const [dragOverSide, setDragOverSide] = useState<"left" | "right" | null>(
    null,
  );

  const optionsByKey = useMemo(() => {
    const map = new Map<string, Map<string, string>>();
    columns.forEach((column) => {
      if (column.input === "select") {
        map.set(column.key, buildOptionLabelMap(column.options));
      }
    });
    return map;
  }, [columns]);

  const getFirstEditableKey = () =>
    columns.find((column) => !column.readOnly)?.key ?? columns[0]?.key ?? "";

  const startEdit = (row: EditableRow, columnKey?: string) => {
    setNewRowActiveCellKey(null);
    const initialValues: Record<string, string> = {};
    columns.forEach((column) => {
      const rawValue = row[column.key];
      initialValues[column.key] =
        rawValue === null || rawValue === undefined ? "" : String(rawValue);
    });
    setEditValues(initialValues);
    setEditingRowId(row.id);
    if (columnKey && !columns.find((col) => col.key === columnKey)?.readOnly) {
      setActiveCellKey(columnKey);
    } else {
      setActiveCellKey(getFirstEditableKey());
    }
  };

  const cancelEdit = () => {
    setEditingRowId(null);
    setEditValues({});
    setActiveCellKey(null);
    setEditRowEvidenceUrl("");
    setEditRowEvidenceComment("");
  };

  const parseValue = (
    column: ColumnDefinition,
    rawValue: string,
  ): string | number | null | undefined => {
    if (column.readOnly) {
      return undefined;
    }

    const trimmedValue = rawValue.trim();
    if (trimmedValue.length === 0) {
      if (column.required) {
        throw new Error(`${column.label} is required`);
      }
      return undefined;
    }

    if (column.input === "number") {
      const parsed = Number(trimmedValue);
      if (Number.isNaN(parsed)) {
        throw new Error(`${column.label} must be a number`);
      }
      return parsed;
    }

    if (column.input === "select") {
      if (column.valueType === "number") {
        const parsed = Number(trimmedValue);
        if (Number.isNaN(parsed)) {
          throw new Error(`${column.label} must be a number`);
        }
        return parsed;
      }
      return trimmedValue;
    }

    return trimmedValue;
  };

  const handleSubmit = async (row: EditableRow, mode: "apply" | "request") => {
    if (savingRowId) return;

    try {
      const changes: Record<string, string | number | null> = {};
      columns.forEach((column) => {
        if (column.readOnly) {
          return;
        }

        const rawValue = editValues[column.key] ?? "";
        const parsedValue = parseValue(column, rawValue);

        if (parsedValue === undefined) {
          return;
        }

        const originalValue = row[column.key];
        if (column.input === "number") {
          if (
            typeof originalValue === "number" &&
            originalValue === parsedValue
          ) {
            return;
          }
          if (originalValue === null && parsedValue === null) {
            return;
          }
        } else if (String(originalValue ?? "") === String(parsedValue)) {
          return;
        }

        changes[column.key] = parsedValue;
      });

      if (Object.keys(changes).length === 0) {
        throw new Error(
          "No changes detected. Please modify at least one field.",
        );
      }

      setSavingRowId(row.id);
      const options = {
        evidenceUrl: editRowEvidenceUrl.trim() || undefined,
        evidenceComment: editRowEvidenceComment.trim() || undefined,
      };
      const success = await onSubmitRow(row.id, changes, mode, options);
      toast.success(
        success ||
          (mode === "apply"
            ? "Change applied successfully."
            : "Change request created successfully."),
      );
      setEditingRowId(null);
      setEditValues({});
      setActiveCellKey(null);
      setEditRowEvidenceUrl("");
      setEditRowEvidenceComment("");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to submit change request",
      );
    } finally {
      setSavingRowId(null);
    }
  };

  const cancelCreateNew = () => {
    setNewRowValues({});
    setNewRowActiveCellKey(null);
    setNewRowEvidenceUrl("");
    setNewRowEvidenceComment("");
  };

  const handleSubmitNewRow = async (mode: "apply" | "request") => {
    if (isSavingNewRow || !onCreateNew) return;

    try {
      const values: Record<string, string | number | null> = {};
      columns.forEach((column) => {
        if (column.readOnly) {
          return;
        }

        const rawValue = newRowValues[column.key] ?? "";
        const parsedValue = parseValue(column, rawValue);

        if (parsedValue === undefined) {
          return;
        }

        values[column.key] = parsedValue;
      });

      // Check that at least one field has a value
      if (Object.keys(values).length === 0) {
        throw new Error("Please fill in at least one field.");
      }

      setIsSavingNewRow(true);
      const options = {
        evidenceUrl: newRowEvidenceUrl.trim() || undefined,
        evidenceComment: newRowEvidenceComment.trim() || undefined,
      };
      const success = await onCreateNew(values, mode, options);
      toast.success(
        success ||
          (mode === "apply"
            ? "Item created successfully."
            : "Create request submitted successfully."),
      );
      setNewRowValues({});
      setNewRowActiveCellKey(null);
      setNewRowEvidenceUrl("");
      setNewRowEvidenceComment("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create item");
    } finally {
      setIsSavingNewRow(false);
    }
  };

  // WHY: position overlays for the new row being created
  const updateNewRowOverlayPosition = () => {
    if (!showNewRow || !newRowActiveCellKey) {
      setNewRowActionOverlayStyle(null);
      return;
    }

    const rowElement = newRowRef.current;
    const wrapperElement = tableWrapperRef.current;
    if (!rowElement || !wrapperElement) {
      setNewRowActionOverlayStyle(null);
      return;
    }

    const rowRect = rowElement.getBoundingClientRect();
    const wrapperRect = wrapperElement.getBoundingClientRect();
    setNewRowActionOverlayStyle({
      top: rowRect.bottom - wrapperRect.top,
    });
  };

  const updateNewRowCellOverlayPosition = () => {
    if (!showNewRow || !newRowActiveCellKey) {
      setNewRowCellOverlayStyle(null);
      return;
    }

    const cellElement = newRowCellRefs.current.get(newRowActiveCellKey);
    const wrapperElement = tableWrapperRef.current;
    if (!cellElement || !wrapperElement) {
      setNewRowCellOverlayStyle(null);
      return;
    }

    const cellRect = cellElement.getBoundingClientRect();
    const wrapperRect = wrapperElement.getBoundingClientRect();
    setNewRowCellOverlayStyle({
      top: cellRect.top - wrapperRect.top,
      left: cellRect.left - wrapperRect.left,
      width: cellRect.width,
      height: cellRect.height,
    });
  };

  useLayoutEffect(() => {
    updateNewRowOverlayPosition();
    updateNewRowCellOverlayPosition();
  }, [showNewRow, newRowActiveCellKey, columns]);

  // WHY: the action overlay is positioned absolutely so it doesn't affect row
  // layout, keeping the grid dimensions stable during edits.
  const updateOverlayPosition = () => {
    if (!editingRowId) {
      setActionOverlayStyle(null);
      return;
    }

    const rowElement = rowRefs.current.get(editingRowId);
    const wrapperElement = tableWrapperRef.current;
    if (!rowElement || !wrapperElement) {
      setActionOverlayStyle(null);
      return;
    }

    const rowRect = rowElement.getBoundingClientRect();
    const wrapperRect = wrapperElement.getBoundingClientRect();
    setActionOverlayStyle({
      top: rowRect.bottom - wrapperRect.top,
    });
  };

  // WHY: measure the edited row after render so the overlay aligns with it
  // without pushing table layout around.
  useLayoutEffect(() => {
    updateOverlayPosition();
  }, [editingRowId, rows, columns]);

  // WHY: compute active cell overlay so inputs can float over the grid
  // without changing any table cell sizing.
  const updateCellOverlayPosition = () => {
    if (!editingRowId || !activeCellKey) {
      setCellOverlayStyle(null);
      return;
    }

    const cellKey = `${editingRowId}-${activeCellKey}`;
    const cellElement = cellRefs.current.get(cellKey);
    const wrapperElement = tableWrapperRef.current;
    if (!cellElement || !wrapperElement) {
      setCellOverlayStyle(null);
      return;
    }

    const cellRect = cellElement.getBoundingClientRect();
    const wrapperRect = wrapperElement.getBoundingClientRect();
    setCellOverlayStyle({
      top: cellRect.top - wrapperRect.top,
      left: cellRect.left - wrapperRect.left,
      width: cellRect.width,
      height: cellRect.height,
    });
  };

  // WHY: re-measure the active cell after render so overlay stays pinned.
  useLayoutEffect(() => {
    updateCellOverlayPosition();
  }, [editingRowId, activeCellKey, rows, columns]);

  // WHY: keep overlays aligned on viewport resizes.
  useEffect(() => {
    if (!editingRowId && !showNewRow) {
      return;
    }

    const handleResize = () => {
      updateOverlayPosition();
      updateCellOverlayPosition();
      updateNewRowOverlayPosition();
      updateNewRowCellOverlayPosition();
    };

    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, [editingRowId, showNewRow]);

  // WHY: horizontal/vertical scrolling can move the table; re-measure overlays.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || (!editingRowId && !showNewRow)) {
      return;
    }

    const handleScroll = () => {
      updateOverlayPosition();
      updateCellOverlayPosition();
      updateNewRowOverlayPosition();
      updateNewRowCellOverlayPosition();
    };

    container.addEventListener("scroll", handleScroll);
    return () => {
      container.removeEventListener("scroll", handleScroll);
    };
  }, [editingRowId, showNewRow]);

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/60 dark:border-slate-700/60 shadow-sm">
      {errorMessage ? (
        <div className="p-8 text-center text-sm text-red-600 dark:text-red-400">
          {errorMessage}
        </div>
      ) : isLoading ? (
        <div className="p-8 text-center">
          <div className="animate-pulse">
            <div className="h-8 bg-slate-200 dark:bg-slate-700 rounded w-1/3 mx-auto mb-4"></div>
            <div className="h-4 bg-slate-100 dark:bg-slate-800 rounded w-1/2 mx-auto"></div>
          </div>
        </div>
      ) : (
        <>
          <div ref={scrollContainerRef}>
            <div ref={tableWrapperRef} className="relative min-w-full">
              <table
                className="border-collapse"
                style={{
                  tableLayout: "fixed",
                  width: columns.reduce(
                    (sum, col) => {
                      const base = getColumnWidth(col);
                      const delta = resizingColumnKey === col.key ? resizeDelta : 0;
                      return sum + Math.max(40, base + delta);
                    },
                    intrinsicColumn ? intrinsicColumn.width : 0,
                  ),
                }}
              >
                <colgroup>
                  {intrinsicColumn && (
                    <col key="__intrinsic" width={intrinsicColumn.width} />
                  )}
                  {columns.map((column) => {
                    const base = getColumnWidth(column);
                    const delta = resizingColumnKey === column.key ? resizeDelta : 0;
                    return (
                      <col key={column.key} width={Math.max(40, base + delta)} />
                    );
                  })}
                </colgroup>
                <thead className="sticky top-0 z-10">
                  <tr className="bg-slate-50/80 dark:bg-slate-900/80">
                    {intrinsicColumn && (
                      <th
                        className="px-3 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/80"
                      >
                        {intrinsicColumn.label}
                      </th>
                    )}
                    {columns.map((column) => {
                      const isSortable =
                        column.sortable !== false && onSortChange;
                      const isSorted = sort?.column === column.key;
                      const isDragTarget =
                        dragOverColumnKey === column.key &&
                        draggedColumnKey !== column.key;
                      return (
                        <th
                          key={column.key}
                          draggable={!!onColumnsReorder}
                          onDragStart={
                            onColumnsReorder
                              ? (e) => {
                                  setDraggedColumnKey(column.key);
                                  e.dataTransfer.effectAllowed = "move";
                                }
                              : undefined
                          }
                          onDragOver={
                            onColumnsReorder
                              ? (e) => {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = "move";
                                  const rect =
                                    e.currentTarget.getBoundingClientRect();
                                  const midX = rect.left + rect.width / 2;
                                  setDragOverColumnKey(column.key);
                                  setDragOverSide(
                                    e.clientX < midX ? "left" : "right",
                                  );
                                }
                              : undefined
                          }
                          onDragLeave={
                            onColumnsReorder
                              ? () => {
                                  if (dragOverColumnKey === column.key) {
                                    setDragOverColumnKey(null);
                                    setDragOverSide(null);
                                  }
                                }
                              : undefined
                          }
                          onDrop={
                            onColumnsReorder
                              ? (e) => {
                                  e.preventDefault();
                                  if (
                                    draggedColumnKey &&
                                    draggedColumnKey !== column.key
                                  ) {
                                    const keys = columns.map((c) => c.key);
                                    const fromIndex =
                                      keys.indexOf(draggedColumnKey);
                                    const toIndex = keys.indexOf(column.key);
                                    if (fromIndex !== -1 && toIndex !== -1) {
                                      const newKeys = keys.filter(
                                        (_, i) => i !== fromIndex,
                                      );
                                      const insertAt =
                                        dragOverSide === "left"
                                          ? newKeys.indexOf(column.key)
                                          : newKeys.indexOf(column.key) + 1;
                                      newKeys.splice(
                                        insertAt,
                                        0,
                                        draggedColumnKey,
                                      );
                                      onColumnsReorder(newKeys);
                                    }
                                  }
                                  setDraggedColumnKey(null);
                                  setDragOverColumnKey(null);
                                  setDragOverSide(null);
                                }
                              : undefined
                          }
                          onDragEnd={
                            onColumnsReorder
                              ? () => {
                                  setDraggedColumnKey(null);
                                  setDragOverColumnKey(null);
                                  setDragOverSide(null);
                                }
                              : undefined
                          }
                          className={`px-3 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200 dark:border-slate-700 relative ${
                            isSortable
                              ? "cursor-pointer select-none hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/60 dark:hover:bg-slate-800/60"
                              : ""
                          } ${onColumnsReorder ? "cursor-grab active:cursor-grabbing" : ""} ${
                            draggedColumnKey === column.key ? "opacity-40" : ""
                          } ${isDragTarget && dragOverSide === "left" ? "border-l-2 border-l-blue-500" : ""} ${
                            isDragTarget && dragOverSide === "right"
                              ? "border-r-2 border-r-blue-500"
                              : ""
                          }`}
                          onClick={
                            isSortable
                              ? () => {
                                  if (isSorted) {
                                    onSortChange(
                                      sort.direction === "asc"
                                        ? {
                                            column: column.key,
                                            direction: "desc",
                                          }
                                        : null,
                                    );
                                  } else {
                                    onSortChange({
                                      column: column.key,
                                      direction: "asc",
                                    });
                                  }
                                }
                              : undefined
                          }
                        >
                          <span className="flex items-center gap-1">
                            {onColumnsReorder && (
                              <span
                                className="text-slate-300 dark:text-slate-600 mr-0.5"
                                title="Drag to reorder"
                              >
                                &#x2630;
                              </span>
                            )}
                            {column.label}
                            {isSorted && (
                              <span className="text-slate-700 dark:text-slate-200">
                                {sort.direction === "asc" ? "\u2191" : "\u2193"}
                              </span>
                            )}
                          </span>
                          {onColumnResize && (
                            <div
                              role="separator"
                              aria-orientation="vertical"
                              className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize z-10 group/handle hover:bg-blue-500/30 active:bg-blue-500/50"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                resizeRef.current = {
                                  columnKey: column.key,
                                  startX: e.clientX,
                                  startWidth: getColumnWidth(column),
                                };
                                setResizingColumnKey(column.key);
                                setResizeDelta(0);
                              }}
                            >
                              <div className="absolute right-0 top-0 w-px h-full bg-slate-200 dark:bg-slate-700 group-hover/handle:bg-blue-500 group-active/handle:bg-blue-500" />
                            </div>
                          )}
                        </th>
                      );
                    })}
                  </tr>
                  {onFilterChange &&
                    columns.some((col) => col.filterable !== false) && (
                      <tr className="bg-slate-50/60 dark:bg-slate-900/60">
                        {intrinsicColumn && (
                          <th className="px-1 py-1 border-b border-slate-200 dark:border-slate-700" />
                        )}
                        {columns.map((column) => {
                          const isFilterable =
                            column.filterable !== false && onFilterChange;
                          return (
                            <th
                              key={`filter-${column.key}`}
                              className="px-1 py-1 border-b border-slate-200 dark:border-slate-700"
                            >
                              {isFilterable ? (
                                <input
                                  type="text"
                                  value={filters?.[column.key] ?? ""}
                                  onChange={(e) =>
                                    onFilterChange({
                                      ...filters,
                                      [column.key]: e.target.value,
                                    })
                                  }
                                  placeholder="Filter..."
                                  className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded focus:outline-none focus:border-slate-400 font-normal normal-case tracking-normal"
                                />
                              ) : null}
                            </th>
                          );
                        })}
                      </tr>
                    )}
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {/* New row being created */}
                  {showNewRow && (
                    <tr
                      ref={newRowRef}
                      className="bg-emerald-50/50 dark:bg-emerald-950/40 border-l-2 border-l-emerald-500"
                    >
                      {intrinsicColumn && (
                        <td className="p-0 text-sm border-r border-slate-100 dark:border-slate-800 align-middle h-10 text-slate-400 dark:text-slate-500 bg-slate-100 dark:bg-slate-800">
                          <div className="h-10 px-2 flex items-center">
                            {intrinsicColumn.renderNewRow?.() ?? <span className="text-slate-400 dark:text-slate-500">—</span>}
                          </div>
                        </td>
                      )}
                      {columns.map((column) => {
                        const isActiveCell = newRowActiveCellKey === column.key;

                        return (
                          <td
                            key={column.key}
                            ref={(node) => {
                              if (node) {
                                newRowCellRefs.current.set(column.key, node);
                              } else {
                                newRowCellRefs.current.delete(column.key);
                              }
                            }}
                            className={`p-0 text-sm border-r border-slate-100 dark:border-slate-800 align-middle h-10 ${
                              column.readOnly
                                ? "text-slate-400 dark:text-slate-500 bg-slate-100 dark:bg-slate-800"
                                : "text-slate-700 dark:text-slate-200 cursor-text"
                            }`}
                            onClick={
                              column.readOnly
                                ? undefined
                                : () => {
                                    cancelEdit();
                                    setNewRowActiveCellKey(column.key);
                                  }
                            }
                          >
                            <div className="h-10 px-2 flex items-center">
                              <div
                                className="h-8 w-full flex items-center overflow-hidden"
                                style={{
                                  visibility: isActiveCell
                                    ? "hidden"
                                    : "visible",
                                }}
                              >
                                {column.readOnly ? (
                                  <span className="truncate text-slate-400 dark:text-slate-500">
                                    —
                                  </span>
                                ) : newRowValues[column.key] ? (
                                  <span className="truncate text-slate-700 dark:text-slate-200">
                                    {column.input === "select"
                                      ? (optionsByKey
                                          .get(column.key)
                                          ?.get(newRowValues[column.key] ?? "") ??
                                        newRowValues[column.key])
                                      : newRowValues[column.key]}
                                  </span>
                                ) : (
                                  <span className="truncate text-slate-400 dark:text-slate-500">
                                    Enter value...
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  )}
                  {rows.map((row) => {
                    const isEditing = editingRowId === row.id;

                    return (
                      <tr
                        key={row.id}
                        ref={(node) => {
                          if (node) {
                            rowRefs.current.set(row.id, node);
                          } else {
                            rowRefs.current.delete(row.id);
                          }
                        }}
                        className="odd:bg-white dark:odd:bg-slate-900 even:bg-slate-50/40 dark:even:bg-slate-900/40 hover:bg-blue-50/30 dark:hover:bg-blue-950/40 transition-colors"
                      >
                        {intrinsicColumn && (
                          <td className="p-0 text-sm border-r border-slate-100 dark:border-slate-800 align-middle h-10 bg-slate-50/60 dark:bg-slate-900/60">
                            <div className="h-10 px-2 flex items-center">
                              {intrinsicColumn.renderCell(row)}
                            </div>
                          </td>
                        )}
                        {columns.map((column) => {
                          const optionMap = optionsByKey.get(column.key);
                          const isActiveCell =
                            isEditing && activeCellKey === column.key;

                          // Always use original row value for the underlying cell display
                          // to prevent layout shifts when typing long values
                          const originalValue = row[column.key] ?? null;
                          const optionLabel = optionMap?.get(
                            String(originalValue ?? ""),
                          );
                          const displayText =
                            optionLabel ?? formatValue(originalValue);

                          return (
                            <td
                              key={column.key}
                              ref={(node) => {
                                const cellKey = `${row.id}-${column.key}`;
                                if (node) {
                                  cellRefs.current.set(cellKey, node);
                                } else {
                                  cellRefs.current.delete(cellKey);
                                }
                              }}
                              className={`p-0 text-sm border-r border-slate-100 dark:border-slate-800 align-middle h-10 ${
                                column.readOnly
                                  ? "text-slate-400 dark:text-slate-500 bg-slate-100 dark:bg-slate-800"
                                  : "text-slate-700 dark:text-slate-200 cursor-text"
                              }`}
                              onClick={
                                column.readOnly
                                  ? undefined
                                  : () =>
                                      editingRowId
                                        ? setActiveCellKey(column.key)
                                        : startEdit(row, column.key)
                              }
                            >
                              <div className="h-10 px-2 flex items-center">
                                <div
                                  className="h-8 w-full flex items-center overflow-hidden"
                                  style={{
                                    visibility: isActiveCell
                                      ? "hidden"
                                      : "visible",
                                  }}
                                >
                                  {column.renderCell && !isEditing ? (
                                    column.renderCell({
                                      value: originalValue,
                                      row,
                                    })
                                  ) : (
                                    <span
                                      className="truncate"
                                      title={String(originalValue ?? "")}
                                    >
                                      {displayText}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {editingRowId && activeCellKey && cellOverlayStyle && (
                // WHY: render the editor in a floating layer so the table layout
                // never changes when editing. We avoid overflow-hidden here so
                // dropdown menus can extend beyond cell bounds.
                <div
                  className="absolute z-30"
                  style={{
                    top: cellOverlayStyle.top,
                    left: cellOverlayStyle.left,
                    width: cellOverlayStyle.width,
                    height: cellOverlayStyle.height,
                  }}
                >
                  {(() => {
                    const activeColumn = columns.find(
                      (column) => column.key === activeCellKey,
                    );
                    if (!activeColumn) {
                      return null;
                    }

                    const inputValue = editValues[activeColumn.key] ?? "";
                    const inputClass =
                      "w-full h-full px-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-sm focus:outline-none focus:border-slate-400 box-border overflow-hidden";

                    // WHY: custom editors (like search selects) may have dropdown
                    // menus that need to overflow the cell bounds, so we don't
                    // wrap them in overflow-hidden.
                    if (activeColumn.renderEditor) {
                      return (
                        <div className="w-full h-full">
                          {activeColumn.renderEditor({
                            value: inputValue,
                            onChange: (value) =>
                              setEditValues((prev) => ({
                                ...prev,
                                [activeColumn.key]: value,
                              })),
                            isActive: true,
                          })}
                        </div>
                      );
                    }

                    // WHY: native inputs/selects are wrapped with overflow-hidden
                    // to prevent long text from expanding the cell.
                    if (activeColumn.input === "select") {
                      return (
                        <div className="w-full h-full overflow-hidden">
                          <select
                            value={inputValue}
                            onChange={(event) =>
                              setEditValues((prev) => ({
                                ...prev,
                                [activeColumn.key]: event.target.value,
                              }))
                            }
                            autoFocus
                            onFocus={() => setActiveCellKey(activeColumn.key)}
                            className={`${inputClass} appearance-none`}
                          >
                            <option value="">Select...</option>
                            {(activeColumn.options ?? []).map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }

                    return (
                      <div className="w-full h-full overflow-hidden">
                        <input
                          type={
                            activeColumn.input === "number" ? "number" : "text"
                          }
                          value={inputValue}
                          onChange={(event) =>
                            setEditValues((prev) => ({
                              ...prev,
                              [activeColumn.key]: event.target.value,
                            }))
                          }
                          onFocus={() => setActiveCellKey(activeColumn.key)}
                          autoFocus
                          className={inputClass}
                        />
                      </div>
                    );
                  })()}
                </div>
              )}
              {editingRowId && actionOverlayStyle && (
                <div
                  className="absolute left-0 z-20 flex flex-col gap-1.5 px-2 py-1.5 text-xs text-slate-600 dark:text-slate-300 bg-blue-50/95 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 shadow-sm"
                  style={{ top: actionOverlayStyle.top }}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-blue-700 dark:text-blue-300 font-medium">
                      Edit:
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const row = rows.find((item) => item.id === editingRowId);
                        if (row) {
                          void handleSubmit(row, "apply");
                        }
                      }}
                      disabled={savingRowId === editingRowId}
                      className="h-7 px-2 rounded-md border border-blue-300 dark:border-blue-800 bg-blue-500 hover:bg-blue-600 text-white disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {savingRowId === editingRowId ? "Saving..." : "Submit now"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const row = rows.find((item) => item.id === editingRowId);
                        if (row) {
                          void handleSubmit(row, "request");
                        }
                      }}
                      disabled={savingRowId === editingRowId}
                      className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Create change request
                    </button>
                    <button
                      type="button"
                      onClick={cancelEdit}
                      disabled={savingRowId === editingRowId}
                      className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      Evidence URL:
                    </label>
                    <input
                      type="url"
                      value={editRowEvidenceUrl}
                      onChange={(e) => setEditRowEvidenceUrl(e.target.value)}
                      placeholder="https://..."
                      className="h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex-1 min-w-[200px]"
                    />
                    <label className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      Comment:
                    </label>
                    <input
                      type="text"
                      value={editRowEvidenceComment}
                      onChange={(e) => setEditRowEvidenceComment(e.target.value)}
                      placeholder="Why this source supports the data..."
                      className="h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex-1 min-w-[200px]"
                    />
                  </div>
                </div>
              )}
              {/* New row cell overlay */}
              {showNewRow && newRowActiveCellKey && newRowCellOverlayStyle && (
                <div
                  className="absolute z-30"
                  style={{
                    top: newRowCellOverlayStyle.top,
                    left: newRowCellOverlayStyle.left,
                    width: newRowCellOverlayStyle.width,
                    height: newRowCellOverlayStyle.height,
                  }}
                >
                  {(() => {
                    const activeColumn = columns.find(
                      (column) => column.key === newRowActiveCellKey,
                    );
                    if (!activeColumn) {
                      return null;
                    }

                    const inputValue = newRowValues[activeColumn.key] ?? "";
                    const inputClass =
                      "w-full h-full px-2 bg-white dark:bg-slate-900 border border-emerald-400 text-sm focus:outline-none focus:border-emerald-500 box-border overflow-hidden";

                    if (activeColumn.renderEditor) {
                      return (
                        <div className="w-full h-full">
                          {activeColumn.renderEditor({
                            value: inputValue,
                            onChange: (value) =>
                              setNewRowValues((prev) => ({
                                ...prev,
                                [activeColumn.key]: value,
                              })),
                            isActive: true,
                          })}
                        </div>
                      );
                    }

                    if (activeColumn.input === "select") {
                      return (
                        <div className="w-full h-full overflow-hidden">
                          <select
                            value={inputValue}
                            onChange={(event) =>
                              setNewRowValues((prev) => ({
                                ...prev,
                                [activeColumn.key]: event.target.value,
                              }))
                            }
                            autoFocus
                            onFocus={() =>
                              setNewRowActiveCellKey(activeColumn.key)
                            }
                            className={`${inputClass} appearance-none`}
                          >
                            <option value="">Select...</option>
                            {(activeColumn.options ?? []).map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }

                    return (
                      <div className="w-full h-full overflow-hidden">
                        <input
                          type={
                            activeColumn.input === "number" ? "number" : "text"
                          }
                          value={inputValue}
                          onChange={(event) =>
                            setNewRowValues((prev) => ({
                              ...prev,
                              [activeColumn.key]: event.target.value,
                            }))
                          }
                          onFocus={() =>
                            setNewRowActiveCellKey(activeColumn.key)
                          }
                          autoFocus
                          className={inputClass}
                        />
                      </div>
                    );
                  })()}
                </div>
              )}
              {/* New row action overlay */}
              {showNewRow && newRowActionOverlayStyle && (
                <div
                  className="absolute left-0 z-20 flex flex-col gap-1.5 px-2 py-1.5 text-xs text-slate-600 dark:text-slate-300 bg-emerald-50/95 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 shadow-sm"
                  style={{ top: newRowActionOverlayStyle.top }}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                      New item:
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleSubmitNewRow("apply")}
                      disabled={isSavingNewRow}
                      className="h-7 px-2 rounded-md border border-emerald-300 dark:border-emerald-800 bg-emerald-500 hover:bg-emerald-600 text-white disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isSavingNewRow ? "Creating..." : "Create now"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSubmitNewRow("request")}
                      disabled={isSavingNewRow}
                      className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Create change request
                    </button>
                    <button
                      type="button"
                      onClick={cancelCreateNew}
                      disabled={isSavingNewRow}
                      className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      Evidence URL:
                    </label>
                    <input
                      type="url"
                      value={newRowEvidenceUrl}
                      onChange={(e) => setNewRowEvidenceUrl(e.target.value)}
                      placeholder="https://..."
                      className="h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex-1 min-w-[200px]"
                    />
                    <label className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      Comment:
                    </label>
                    <input
                      type="text"
                      value={newRowEvidenceComment}
                      onChange={(e) => setNewRowEvidenceComment(e.target.value)}
                      placeholder="Why this source supports the data..."
                      className="h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex-1 min-w-[200px]"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="px-4 py-3 bg-slate-50/50 dark:bg-slate-900/50 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div className="text-sm text-slate-500 dark:text-slate-400">
              <span className="font-medium text-slate-700 dark:text-slate-200">{totalCount}</span>{" "}
              records
              {isFetching && (
                <span className="ml-2 text-xs text-slate-400 dark:text-slate-500">Loading...</span>
              )}
            </div>
            {totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onPageChange(1)}
                  disabled={page <= 1}
                  className="h-8 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  First
                </button>
                <button
                  type="button"
                  onClick={() => onPageChange(page - 1)}
                  disabled={page <= 1}
                  className="h-8 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Prev
                </button>
                <span className="px-3 text-sm text-slate-600 dark:text-slate-300">
                  Page{" "}
                  <span className="font-medium text-slate-800 dark:text-slate-100">{page}</span> of{" "}
                  <span className="font-medium text-slate-800 dark:text-slate-100">
                    {totalPages}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => onPageChange(page + 1)}
                  disabled={page >= totalPages}
                  className="h-8 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
                <button
                  type="button"
                  onClick={() => onPageChange(totalPages)}
                  disabled={page >= totalPages}
                  className="h-8 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Last
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
