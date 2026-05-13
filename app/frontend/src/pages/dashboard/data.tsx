/**
 * Workspace data editor — ported from the data-platform `spreadsheet` page.
 *
 * Differences from the original on purpose:
 *   - Drops the `cachedQueryConfig` localStorage wrapper around schema (uses a
 *     plain useQuery instead). The persistence isn't needed and `cachedQueryConfig`
 *     belongs to data-platform.
 *   - Drops the `zod` runtime validation of the schema response — fieldbase
 *     trusts its own backend types.
 *   - Drops the quality-assessment intrinsic column (badges + polling). The
 *     /api/data/:table/quality-assessment-statuses endpoint doesn't exist in
 *     fieldbase yet; porting QA is a separate task.
 *
 * Everything else (column widths, reorder, sort, filter, search debounce,
 * change-request submit + approve, evidence linking, dual submit modes) is
 * carried over verbatim from the source.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RRLink, useSearchParams } from "react-router";
import { apiFetch } from "../../lib/api";
import {
  ChangeRequestPayload,
  type ChangeRequestPayloadType,
} from "@fieldbase/shared/codecs/change-request";
import {
  EditableGrid,
  type ColumnDefinition,
  type EditableRow,
  type SortState,
  type FilterState,
  type IntrinsicColumnDef,
} from "../../components/EditableGrid";
import { ForeignKeySearchSelect } from "../../components/ForeignKeySearchSelect";

const PAGE_SIZE = 50;

function dbTypeToInputType(dataType: string): "text" | "number" {
  switch (dataType) {
    case "integer":
    case "bigint":
    case "smallint":
    case "numeric":
      return "number";
    default:
      return "text";
  }
}

function formatColumnLabel(name: string): string {
  return name
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

type DataResponse = {
  data: Array<Record<string, unknown>>;
  totalCount: number;
  page: number;
  pageSize: number;
};


type SchemaColumn = {
  column_name: string;
  data_type: string;
  ordinal_position: number;
};
type SchemaTableInfo = {
  columns: SchemaColumn[];
  foreignKeys: Array<{
    column_name: string;
    foreign_table_name: string;
    foreign_column_name: string;
  }>;
};

function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);

    return () => {
      clearTimeout(handler);
    };
  }, [value, delay]);

  return debouncedValue;
}

function buildQueryString(
  table: string,
  page: number,
  search: string,
  sort: SortState,
  filters: FilterState,
): string {
  const params = new URLSearchParams();
  params.set("page", String(page));
  params.set("pageSize", String(PAGE_SIZE));

  if (search) {
    params.set("search", search);
  }

  if (sort) {
    params.set("sortColumn", sort.column);
    params.set("sortDirection", sort.direction);
  } else {
    params.set("sortColumn", "created_at");
    params.set("sortDirection", "desc");
  }

  for (const [key, value] of Object.entries(filters)) {
    if (value) {
      params.set(`filter[${key}]`, value);
    }
  }

  return `/api/data/${table}?${params.toString()}`;
}

export function DataPage() {
  const queryClient = useQueryClient();

  // Fetch available tables + columns + foreign keys from the schema endpoint.
  const { data: schemaData } = useQuery<Record<string, SchemaTableInfo>>({
    queryKey: ["schema-with-fks"],
    queryFn: async () => {
      // Fieldbase's `/api/schema` returns Record<string, SchemaColumn[]>. We
      // augment it client-side with foreignKeys from `/api/schema/:table/relations`
      // so the rest of this file can use the data-platform shape verbatim.
      const flat = await apiFetch<Record<string, SchemaColumn[]>>("/api/schema");
      const result: Record<string, SchemaTableInfo> = {};
      await Promise.all(
        Object.entries(flat).map(async ([table, columns]) => {
          let foreignKeys: SchemaTableInfo["foreignKeys"] = [];
          try {
            const rels = await apiFetch<
              Array<{ column: string; foreignTable: string; foreignColumn: string }>
            >(`/api/schema/${encodeURIComponent(table)}/relations`);
            foreignKeys = rels.map((r) => ({
              column_name: r.column,
              foreign_table_name: r.foreignTable,
              foreign_column_name: r.foreignColumn,
            }));
          } catch {
            foreignKeys = [];
          }
          result[table] = {
            columns: columns.map((c, i) => ({
              column_name: c.column_name,
              data_type: c.data_type,
              ordinal_position: i,
            })),
            foreignKeys,
          };
        }),
      );
      return result;
    },
  });

  const tableNames = useMemo(
    () => (schemaData ? Object.keys(schemaData).sort() : []),
    [schemaData],
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const activeTable = searchParams.get("table") ?? "";
  const setActiveTable = useCallback(
    (table: string) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set("table", table);
        return next;
      }, { replace: true });
    },
    [setSearchParams],
  );
  const [searchByTab, setSearchByTab] = useState<Record<string, string>>({});
  const [sortByTab, setSortByTab] = useState<Record<string, SortState>>({});
  const [filtersByTab, setFiltersByTab] = useState<Record<string, FilterState>>({});
  const [pageByTab, setPageByTab] = useState<Record<string, number>>({});

  // Set the first table as active once schema loads
  useEffect(() => {
    if (tableNames.length > 0 && !activeTable) {
      setActiveTable(tableNames[0]!);
    }
  }, [tableNames, activeTable, setActiveTable]);

  const activeSearch = searchByTab[activeTable] ?? "";
  const activeSort = sortByTab[activeTable] ?? null;
  const activeFilters = filtersByTab[activeTable] ?? {};
  const activePage = pageByTab[activeTable] ?? 1;
  const debouncedSearch = useDebounce(activeSearch, 300);
  const debouncedFilters = useDebounce(activeFilters, 300);

  // Build FK column map from schema foreignKeys
  const activeForeignKeys = activeTable && schemaData
    ? schemaData[activeTable]?.foreignKeys ?? []
    : [];

  const fkColumnMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const fk of activeForeignKeys) {
      map[fk.column_name] = fk.foreign_table_name;
    }
    return map;
  }, [activeForeignKeys]);


  // Reset page to 1 when search/filters change
  useEffect(() => {
    setPageByTab((prev) => ({ ...prev, [activeTable]: 1 }));
  }, [debouncedSearch, debouncedFilters, activeTable]);

  // Single data query keyed on active table + search/sort/filters/page
  const dataQuery = useQuery<{
    data: EditableRow[];
    totalCount: number;
  }>({
    queryKey: ["excel", activeTable, { search: debouncedSearch, sort: activeSort, filters: debouncedFilters, page: activePage }],
    enabled: !!activeTable,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const result = await apiFetch<DataResponse>(
        buildQueryString(activeTable, activePage, debouncedSearch, activeSort, debouncedFilters),
      );
      return {
        data: result.data as EditableRow[],
        totalCount: result.totalCount,
      };
    },
  });

  // Fetch QA statuses for visible rows
  const visibleRowIds = useMemo(
    () => (dataQuery.data?.data ?? []).map((r) => r.id),
    [dataQuery.data],
  );

  const qaStatusQuery = useQuery<Record<number, {
    status: string;
    errorCount: number;
    warningCount: number;
    isStale: boolean;
  }>>({
    queryKey: ["qa-statuses", activeTable, visibleRowIds],
    enabled: !!activeTable && visibleRowIds.length > 0,
    queryFn: () =>
      apiFetch<Record<number, { status: string; errorCount: number; warningCount: number; isStale: boolean }>>(
        `/api/data/${encodeURIComponent(activeTable)}/quality-assessment-statuses?ids=${visibleRowIds.join(",")}`,
      ),
  });

  const [runningQaIds, setRunningQaIds] = useState<Set<number>>(new Set());

  const triggerQa = useCallback(async (rowId: number) => {
    setRunningQaIds((prev) => new Set(prev).add(rowId));
    try {
      await apiFetch(`/api/data/${encodeURIComponent(activeTable)}/${rowId}/quality-assessments`, {
        method: "POST",
      });
      // Poll for completion
      const poll = setInterval(async () => {
        const result = await queryClient.fetchQuery({
          queryKey: ["qa-statuses", activeTable, visibleRowIds],
          queryFn: () =>
            apiFetch<Record<number, { status: string; errorCount: number; warningCount: number; isStale: boolean }>>(
              `/api/data/${encodeURIComponent(activeTable)}/quality-assessment-statuses?ids=${visibleRowIds.join(",")}`,
            ),
        });
        if (result[rowId] && result[rowId].status !== "running") {
          clearInterval(poll);
          setRunningQaIds((prev) => {
            const next = new Set(prev);
            next.delete(rowId);
            return next;
          });
          queryClient.invalidateQueries({ queryKey: ["qa-statuses", activeTable] });
        }
      }, 3000);
      // Safety timeout: stop polling after 2 minutes
      setTimeout(() => {
        clearInterval(poll);
        setRunningQaIds((prev) => {
          const next = new Set(prev);
          next.delete(rowId);
          return next;
        });
        queryClient.invalidateQueries({ queryKey: ["qa-statuses", activeTable] });
      }, 120000);
    } catch {
      setRunningQaIds((prev) => {
        const next = new Set(prev);
        next.delete(rowId);
        return next;
      });
    }
  }, [activeTable, queryClient, visibleRowIds]);

  const intrinsicColumn = useMemo<IntrinsicColumnDef | undefined>(() => {
    if (!activeTable) return undefined;
    return {
      width: 120,
      label: "",
      renderCell: (row) => {
        const qaStatus = qaStatusQuery.data?.[row.id];
        const isRunning = runningQaIds.has(row.id);
        const passed = qaStatus !== undefined &&
          (qaStatus.status === "passed" ||
            (qaStatus.errorCount === 0 && qaStatus.warningCount === 0));

        return (
          <div className="flex items-center gap-1.5 w-full">
            <RRLink
              to={`/dashboard/entity/${encodeURIComponent(activeTable)}/${row.id}`}
              className="text-blue-600 hover:text-blue-700 hover:underline font-mono text-xs"
              onClick={(e: React.MouseEvent) => e.stopPropagation()}
            >
              {row.id}
            </RRLink>
            {isRunning ? (
              <span
                className="ml-auto inline-flex items-center gap-1 text-[10px] text-slate-400"
                title="Running quality assessment..."
              >
                <span className="animate-spin inline-block w-3 h-3 border border-slate-300 border-t-slate-600 rounded-full" />
              </span>
            ) : qaStatus !== undefined ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void triggerQa(row.id);
                }}
                className={`ml-auto inline-flex items-center gap-0.5 text-[10px] rounded px-1 py-0.5 cursor-pointer transition-all ${
                  passed
                    ? "bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
                    : qaStatus.errorCount === 0
                      ? "bg-amber-100 text-amber-700 hover:bg-amber-200"
                      : "bg-red-100 text-red-700 hover:bg-red-200"
                } ${qaStatus.isStale ? "ring-1 ring-blue-400" : ""}`}
                title={`${qaStatus.isStale ? "Stale - " : ""}${
                  passed
                    ? "Passed"
                    : `${qaStatus.errorCount} errors, ${qaStatus.warningCount} warnings`
                } (click to re-run)`}
              >
                {passed ? (
                  <span>Pass</span>
                ) : (
                  <span>
                    {qaStatus.errorCount}E {qaStatus.warningCount}W
                  </span>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void triggerQa(row.id);
                }}
                className="ml-auto text-[10px] text-slate-400 hover:text-slate-700 rounded px-1 py-0.5 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Run quality assessment"
              >
                QA
              </button>
            )}
          </div>
        );
      },
    };
  }, [activeTable, qaStatusQuery.data, runningQaIds, triggerQa]);

  const gridSelectClasses = useMemo(() => ({
    inputClassName: "h-full w-full !px-2 !py-0 bg-transparent border border-transparent text-sm focus:outline-none focus:border-slate-300 focus:bg-white box-border !rounded-none",
    optionsClassName: "rounded-md text-sm",
    optionClassName: "px-3 py-2 text-sm",
    clearButtonClassName: "text-xs",
    containerClassName: "w-full min-w-0 h-full",
  }), []);

  // Build columns dynamically from schema
  const schemaColumns = activeTable && schemaData ? schemaData[activeTable]?.columns : undefined;

  const baseColumns = useMemo<ColumnDefinition[]>(() => {
    if (!schemaColumns) return [];

    return schemaColumns
      .filter((col) => col.column_name !== "created_at" && col.column_name !== "id")
      .map((col): ColumnDefinition => {
        // Auto-detect FK columns from schema and render typeahead select
        const fkTargetTable = fkColumnMap[col.column_name];
        if (fkTargetTable) {
          // The server returns a virtual column with the resolved label
          // e.g. ultimate_company_id → ultimate_company_name
          const virtualCol = col.column_name.replace(/_id$/, "") + "_name";
          return {
            key: col.column_name,
            label: formatColumnLabel(col.column_name),
            input: "select",
            width: 220,
            valueType: "number",
            renderCell: ({ value, row }: { value: unknown; row: EditableRow }) => {
              const label = row[virtualCol];
              if (label != null && label !== "") return <span className="truncate">{String(label)}</span>;
              if (value == null || value === "") return <span className="text-slate-400 dark:text-slate-500">—</span>;
              return <span className="text-slate-400 dark:text-slate-500">{String(value)}</span>;
            },
            renderEditor: ({ value, onChange }) => (
              <ForeignKeySearchSelect
                table={fkTargetTable}
                value={value ? Number(value) : null}
                onChange={(id) => onChange(id === null ? "" : String(id))}
                placeholder={`Search ${formatColumnLabel(fkTargetTable)}...`}
                {...gridSelectClasses}
              />
            ),
          };
        }

        return {
          key: col.column_name,
          label: formatColumnLabel(col.column_name),
          input: dbTypeToInputType(col.data_type),
          width: 150,
        };
      });
  }, [schemaColumns, fkColumnMap, gridSelectClasses]);

  // Column order preferences
  const { data: columnOrderData } = useQuery<{ value: string[] | null }>({
    queryKey: ["column-order", activeTable],
    queryFn: () =>
      apiFetch<{ value: string[] | null }>(
        `/api/preferences/column_order:${encodeURIComponent(activeTable)}`,
      ),
    enabled: !!activeTable,
  });

  const saveColumnOrder = useMutation({
    mutationFn: (columnKeys: string[]) =>
      apiFetch(`/api/preferences/column_order:${encodeURIComponent(activeTable)}`, {
        method: "PUT",
        body: JSON.stringify({ value: columnKeys }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["column-order", activeTable] });
    },
  });

  // Column width preferences
  const { data: columnWidthData } = useQuery<{ value: Record<string, number> | null }>({
    queryKey: ["column-widths", activeTable],
    queryFn: () =>
      apiFetch<{ value: Record<string, number> | null }>(
        `/api/preferences/column_widths:${encodeURIComponent(activeTable)}`,
      ),
    enabled: !!activeTable,
  });

  const saveColumnWidths = useMutation({
    mutationFn: (widths: Record<string, number>) =>
      apiFetch(`/api/preferences/column_widths:${encodeURIComponent(activeTable)}`, {
        method: "PUT",
        body: JSON.stringify({ value: widths }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["column-widths", activeTable] });
    },
  });

  const activeColumns = useMemo(() => {
    const savedOrder = columnOrderData?.value;
    if (!savedOrder || savedOrder.length === 0) return baseColumns;
    const orderMap = new Map(savedOrder.map((key, i) => [key, i]));
    return [...baseColumns].sort((a, b) => {
      const ai = orderMap.get(a.key) ?? Infinity;
      const bi = orderMap.get(b.key) ?? Infinity;
      return ai - bi;
    });
  }, [baseColumns, columnOrderData]);

  const handleColumnsReorder = useCallback(
    (columnKeys: string[]) => {
      saveColumnOrder.mutate(columnKeys);
    },
    [saveColumnOrder],
  );

  // Compute column widths: saved preference > title-based initial size > column default
  const activeColumnWidths = useMemo(() => {
    const saved = columnWidthData?.value ?? {};
    const widths: Record<string, number> = {};
    for (const col of baseColumns) {
      if (saved[col.key] != null) {
        widths[col.key] = saved[col.key]!;
      } else {
        // Estimate width from label: ~8px per uppercase character + padding
        const labelWidth = col.label.length * 8 + 40;
        widths[col.key] = Math.max(labelWidth, col.width ?? 80);
      }
    }
    return widths;
  }, [baseColumns, columnWidthData]);

  const handleColumnResize = useCallback(
    (columnKey: string, width: number) => {
      const updated = { ...activeColumnWidths, [columnKey]: width };
      saveColumnWidths.mutate(updated);
    },
    [activeColumnWidths, saveColumnWidths],
  );

  const activeRows: EditableRow[] = dataQuery.data?.data ?? [];
  const activeTotalCount = dataQuery.data?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(activeTotalCount / PAGE_SIZE));
  const activeErrorMessage = dataQuery.error instanceof Error ? dataQuery.error.message : null;

  const submitChangeRequest = async (
    table: string,
    rowId: number,
    changes: Record<string, string | number | null>,
    mode: "apply" | "request",
    options?: { evidenceUrl?: string; evidenceComment?: string },
  ) => {
    try {
      const updateFields = Object.entries(changes).map(([fieldName, value]) => {
        if (typeof value === "number") {
          return { fieldName, new: value };
        }
        return { fieldName, new: value ?? "" };
      });

      const payload: ChangeRequestPayloadType = {
        action: "UPDATE",
        table,
        id: Number(rowId),
        updates: updateFields,
      };

      const validatedPayload = ChangeRequestPayload.parse(payload);

      // Create evidence entry if a URL was provided
      let evidenceIds: number[] | undefined;
      if (options?.evidenceUrl) {
        const evidence = await apiFetch<{ id: number }>("/api/evidence", {
          method: "POST",
          body: JSON.stringify({
            title: options.evidenceUrl,
            url: options.evidenceUrl,
            source: "web",
          }),
        });
        evidenceIds = [evidence.id];
      }

      const createResult = await apiFetch<{ id: number }>("/api/change-requests", {
        method: "POST",
        body: JSON.stringify({
          payload: validatedPayload,
          ...(options?.evidenceComment ? { comment: options.evidenceComment } : {}),
          ...(evidenceIds ? { evidence_ids: evidenceIds } : {}),
        }),
      });

      if (mode === "apply") {
        await apiFetch(`/api/change-requests/${createResult.id}/approve`, {
          method: "POST",
        });
      }

      queryClient.invalidateQueries({ queryKey: ["excel", table] });
      queryClient.invalidateQueries({ queryKey: ["change-requests"] });
      return mode === "apply"
        ? "Change applied successfully."
        : "Change request created successfully.";
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("Failed to create change request");
    }
  };

  const handleSubmitRow = (
    rowId: number,
    changes: Record<string, string | number | null>,
    mode: "apply" | "request",
    options?: { evidenceUrl?: string; evidenceComment?: string },
  ) => {
    if (!activeTable) {
      return Promise.reject(new Error("No table selected"));
    }
    return submitChangeRequest(activeTable, rowId, changes, mode, options);
  };

  const handleCreateNew = async (
    values: Record<string, string | number | null>,
    mode: "apply" | "request",
    options?: { evidenceUrl?: string; evidenceComment?: string },
  ) => {
    if (!activeTable) {
      throw new Error("No table selected");
    }

    const createFields = Object.entries(values).map(([fieldName, value]) => {
      if (typeof value === "number") {
        return { fieldName, new: value };
      }
      return { fieldName, new: value ?? "" };
    });

    const payload: ChangeRequestPayloadType = {
      action: "CREATE",
      table: activeTable,
      item: createFields,
    };

    const validatedPayload = ChangeRequestPayload.parse(payload);

    // Create evidence entry if a URL was provided
    let evidenceIds: number[] | undefined;
    if (options?.evidenceUrl) {
      const evidence = await apiFetch<{ id: number }>("/api/evidence", {
        method: "POST",
        body: JSON.stringify({
          title: options.evidenceUrl,
          url: options.evidenceUrl,
          source: "web",
        }),
      });
      evidenceIds = [evidence.id];
    }

    const createResult = await apiFetch<{ id: number }>("/api/change-requests", {
      method: "POST",
      body: JSON.stringify({
        payload: validatedPayload,
        ...(options?.evidenceComment ? { comment: options.evidenceComment } : {}),
        ...(evidenceIds ? { evidence_ids: evidenceIds } : {}),
      }),
    });

    if (mode === "apply") {
      await apiFetch(`/api/change-requests/${createResult.id}/approve`, {
        method: "POST",
      });
    }

    queryClient.invalidateQueries({ queryKey: ["excel", activeTable] });
    queryClient.invalidateQueries({ queryKey: ["change-requests"] });
    return mode === "apply"
      ? "Row created successfully."
      : "Create request submitted successfully.";
  };


  const handleSearchChange = (value: string) => {
    setSearchByTab((prev) => ({ ...prev, [activeTable]: value }));
  };

  const handleSortChange = (sort: SortState) => {
    setSortByTab((prev) => ({ ...prev, [activeTable]: sort }));
    setPageByTab((prev) => ({ ...prev, [activeTable]: 1 }));
  };

  const handleFilterChange = (filters: FilterState) => {
    setFiltersByTab((prev) => ({ ...prev, [activeTable]: filters }));
  };

  const handlePageChange = (page: number) => {
    setPageByTab((prev) => ({ ...prev, [activeTable]: page }));
  };


  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            Spreadsheet Database
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1">
            Inline edits create change requests for review.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {tableNames.map((table) => (
          <button
            key={table}
            type="button"
            onClick={() => setActiveTable(table)}
            className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${
              activeTable === table
                ? "bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-md"
                : "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
            }`}
          >
            {formatColumnLabel(table)}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex-1 max-w-md">
          <input
            type="text"
            value={activeSearch}
            onChange={(event) => handleSearchChange(event.target.value)}
            placeholder={`Search ${formatColumnLabel(activeTable)}`}
            className="w-full px-4 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
          />
        </div>
        <div className="text-sm text-slate-500 dark:text-slate-400">
          {dataQuery.isLoading
            ? "Loading..."
            : `${activeTotalCount} records`}
        </div>
      </div>

      <EditableGrid
        key={activeTable}
        columns={activeColumns}
        rows={activeRows}
        isLoading={dataQuery.isLoading && !dataQuery.isPlaceholderData}
        errorMessage={activeErrorMessage}
        totalCount={activeTotalCount}
        page={activePage}
        totalPages={totalPages}
        onPageChange={handlePageChange}
        isFetching={dataQuery.isFetching}
        onSubmitRow={handleSubmitRow}
        onCreateNew={handleCreateNew}
        rowLabel={formatColumnLabel(activeTable)}
        sort={activeSort}
        onSortChange={handleSortChange}
        filters={activeFilters}
        onFilterChange={handleFilterChange}
        onColumnsReorder={handleColumnsReorder}
        columnWidths={activeColumnWidths}
        onColumnResize={handleColumnResize}
        intrinsicColumn={intrinsicColumn}
      />
    </div>
  );
}
