import { useQuery } from "@tanstack/react-query";
import {
  Combobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from "@headlessui/react";
import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api";

interface ForeignKeySearchSelectProps {
  table: string;
  value: number | null;
  onChange: (id: number | null) => void;
  placeholder?: string;
  inputClassName?: string;
  optionsClassName?: string;
  optionClassName?: string;
  clearButtonClassName?: string;
  containerClassName?: string;
}

type OptionRow = {
  id: number;
  label: string;
};

// Fieldbase's options endpoint returns `{ id, display }` at /api/options/:table?q=…
// — adapt that to the `{ id, label }` shape this component was originally
// written against, so the rest of the file stays verbatim from the source.
async function fetchOptions(table: string, search: string): Promise<OptionRow[]> {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  params.set("limit", "50");
  const raw = await apiFetch<Array<{ id: number; display: string | null }>>(
    `/api/options/${encodeURIComponent(table)}?${params}`
  );
  return raw.map((r) => ({ id: r.id, label: r.display ?? `#${r.id}` }));
}

function useDebounce(value: string, delay: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

export function ForeignKeySearchSelect({
  table,
  value,
  onChange,
  placeholder = "Search...",
  inputClassName,
  optionsClassName,
  optionClassName,
  clearButtonClassName,
  containerClassName,
}: ForeignKeySearchSelectProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const debouncedSearch = useDebounce(searchTerm, 200);

  // Server-side search
  const { data: options = [], isLoading } = useQuery<OptionRow[]>({
    queryKey: ["fk-options", table, debouncedSearch],
    queryFn: () => fetchOptions(table, debouncedSearch),
    enabled: !!table,
    staleTime: 60_000,
  });

  // Resolve the currently selected value's label (may not be in search results)
  const { data: selectedOption } = useQuery<OptionRow | null>({
    queryKey: ["fk-option-single", table, value],
    queryFn: async () => {
      if (value == null) return null;
      const results = await fetchOptions(table, "");
      return results.find((o) => o.id === value) ?? null;
    },
    enabled: !!table && value != null,
    staleTime: 5 * 60_000,
  });

  const resolvedSelected =
    options.find((o) => Number(o.id) === value) ?? selectedOption ?? null;

  return (
    <Combobox<OptionRow | null>
      value={resolvedSelected}
      onChange={(option) => {
        onChange(option ? Number(option.id) : null);
        setSearchTerm("");
      }}
      by={(a, b) => a != null && b != null && Number(a.id) === Number(b.id)}
    >
      <div className={`relative ${containerClassName ?? ""}`}>
        <ComboboxInput
          displayValue={(option: OptionRow | null) =>
            option?.label ?? ""
          }
          onChange={(event) => setSearchTerm(event.target.value)}
          placeholder={placeholder}
          className={`w-full px-4 py-2 bg-slate-50 dark:bg-slate-900 border-0 rounded-xl text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:bg-white dark:focus:bg-slate-900 transition-all ${inputClassName ?? ""}`}
        />
        {value !== null && (
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setSearchTerm("");
            }}
            className={`absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 px-1 ${clearButtonClassName ?? ""}`}
          >
            ✕
          </button>
        )}
        <ComboboxOptions
          anchor="bottom start"
          className={`z-50 max-h-60 w-[var(--input-width)] overflow-auto rounded-xl bg-white dark:bg-slate-900 shadow-lg ring-1 ring-slate-200 dark:ring-slate-700 focus:outline-none ${optionsClassName ?? ""}`}
        >
          {isLoading ? (
            <div className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
              Loading...
            </div>
          ) : options.length === 0 ? (
            <div className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
              No results found
            </div>
          ) : (
            options.map((option) => (
              <ComboboxOption
                key={option.id}
                value={option}
                className={({ focus }) =>
                  `w-full text-left px-4 py-3 transition-colors border-b border-slate-100 dark:border-slate-800 last:border-b-0 ${
                    focus ? "bg-blue-50 dark:bg-blue-950/40" : "bg-white dark:bg-slate-900"
                  } ${optionClassName ?? ""}`
                }
              >
                <div className="font-medium text-sm text-slate-900 dark:text-slate-100">
                  {option.label ?? `#${option.id}`}
                </div>
              </ComboboxOption>
            ))
          )}
        </ComboboxOptions>
      </div>
    </Combobox>
  );
}
