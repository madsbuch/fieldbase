/**
 * Foreign-key combobox — fetches (id, display) pairs from /api/options/:table
 * with server-side search. Used by the data editor for any column whose name
 * ends in `_id` (heuristic mirroring the old app). Built on Headless UI's
 * Combobox so keyboard nav and a11y are free.
 */
import { useEffect, useMemo, useState } from "react";
import {
  Combobox,
  ComboboxButton,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from "@headlessui/react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";

interface Option {
  id: number;
  display: string | null;
}

export function FKSelect({
  table,
  value,
  onChange,
  autoFocus,
}: {
  /** Target table name (e.g. for a `customer_id` column, pass "customer"). */
  table: string;
  value: number | null;
  onChange: (next: number | null) => void;
  autoFocus?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 200);
    return () => clearTimeout(t);
  }, [search]);

  const options = useQuery({
    queryKey: ["options", table, debounced],
    queryFn: () => api.options.list(table, debounced),
    enabled: table !== "",
  });

  // We need the *current* value's display label even when it isn't in the
  // search-result page. Fetch it as a separate one-off when the option list
  // doesn't contain it.
  const currentLabel = useQuery({
    queryKey: ["option-label", table, value],
    queryFn: async () => {
      if (value === null) return null;
      const inList = options.data?.find((o) => o.id === value);
      if (inList !== undefined) return inList.display ?? `#${value}`;
      const row = await api.data.get(table, value).catch(() => null);
      if (row === null) return `#${value}`;
      const display =
        (row["name"] as string | undefined) ??
        (row["title"] as string | undefined) ??
        (row["label"] as string | undefined);
      return display ?? `#${value}`;
    },
    enabled: value !== null && table !== "",
  });

  const selectedOption: Option | null = useMemo(() => {
    if (value === null) return null;
    return { id: value, display: currentLabel.data ?? `#${value}` };
  }, [value, currentLabel.data]);

  return (
    <Combobox<Option | null>
      value={selectedOption}
      onChange={(opt) => onChange(opt === null ? null : opt.id)}
    >
      <div className="relative">
        <ComboboxInput<Option | null>
          autoFocus={autoFocus}
          displayValue={(opt) => (opt === null ? "" : opt.display ?? `#${opt.id}`)}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`Search ${table}…`}
          className="w-full rounded border border-slate-200 px-2 py-1 text-sm pr-7"
        />
        <ComboboxButton className="absolute inset-y-0 right-0 px-2 text-slate-400 hover:text-slate-700">
          ▾
        </ComboboxButton>
        <ComboboxOptions className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded border border-slate-200 bg-white py-1 text-sm shadow-lg">
          {value !== null ? (
            <ComboboxOption
              value={null}
              className="px-2 py-1 cursor-pointer text-slate-500 italic hover:bg-slate-100"
            >
              Clear
            </ComboboxOption>
          ) : null}
          {(options.data ?? []).map((opt) => (
            <ComboboxOption
              key={opt.id}
              value={opt}
              className="px-2 py-1 cursor-pointer hover:bg-slate-100 data-[focus]:bg-slate-100"
            >
              <span className="font-mono text-xs text-slate-400 mr-2">#{opt.id}</span>
              {opt.display ?? <span className="italic text-slate-400">(no label)</span>}
            </ComboboxOption>
          ))}
          {options.isLoading ? (
            <div className="px-2 py-1 text-slate-400 italic">Loading…</div>
          ) : (options.data ?? []).length === 0 ? (
            <div className="px-2 py-1 text-slate-400 italic">No matches</div>
          ) : null}
        </ComboboxOptions>
      </div>
    </Combobox>
  );
}
