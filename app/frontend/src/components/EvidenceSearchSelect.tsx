import { useQuery } from "@tanstack/react-query";
import {
  Combobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from "@headlessui/react";
import { useState } from "react";
import { api, type EvidenceItem } from "../api";

interface EvidenceSearchSelectProps {
  value: number | null;
  onChange: (evidenceId: number | null) => void;
  placeholder?: string;
}

export function EvidenceSearchSelect({
  value,
  onChange,
  placeholder = "Search for evidence...",
}: EvidenceSearchSelectProps) {
  const [searchTerm, setSearchTerm] = useState("");

  const { data: results = [], isLoading } = useQuery<EvidenceItem[]>({
    queryKey: ["evidenceSearch", searchTerm],
    queryFn: () => api.evidence.list(searchTerm),
    enabled: searchTerm.length >= 2,
  });

  const { data: selected } = useQuery<EvidenceItem>({
    queryKey: ["evidence", value],
    queryFn: () => api.evidence.get(value as number),
    enabled: value !== null,
  });

  return (
    <Combobox<EvidenceItem | null>
      value={selected ?? null}
      onChange={(ev) => {
        onChange(ev ? ev.id : null);
        setSearchTerm("");
      }}
    >
      <div className="relative">
        <ComboboxInput
          displayValue={(ev: EvidenceItem | null) => ev?.title ?? ""}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder={placeholder}
          className="w-full px-4 py-2 bg-slate-50 border-0 rounded-xl text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:bg-white transition-all"
        />
        {value !== null && (
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setSearchTerm("");
            }}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 px-1"
          >
            ✕
          </button>
        )}
        <ComboboxOptions
          anchor="bottom start"
          className="z-50 max-h-60 w-[var(--input-width)] overflow-auto rounded-xl bg-white shadow-lg ring-1 ring-slate-200 focus:outline-none"
        >
          {searchTerm.length < 2 ? (
            <div className="px-4 py-3 text-sm text-slate-500">
              Type at least 2 characters to search...
            </div>
          ) : isLoading ? (
            <div className="px-4 py-3 text-sm text-slate-500">Searching...</div>
          ) : results.length === 0 ? (
            <div className="px-4 py-3 text-sm text-slate-500">
              No evidence found
            </div>
          ) : (
            results.map((ev) => (
              <ComboboxOption
                key={ev.id}
                value={ev}
                className={({ focus }) =>
                  `w-full text-left px-4 py-3 transition-colors border-b border-slate-100 last:border-b-0 ${
                    focus ? "bg-blue-50" : "bg-white"
                  }`
                }
              >
                <div className="font-medium text-sm text-slate-900">
                  {ev.title}
                </div>
                {ev.url !== null && (
                  <div className="text-xs text-slate-500 mt-0.5 truncate">
                    {ev.url}
                  </div>
                )}
              </ComboboxOption>
            ))
          )}
        </ComboboxOptions>
      </div>
    </Combobox>
  );
}
