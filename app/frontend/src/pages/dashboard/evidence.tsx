import { useQuery, useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../../api";

export function EvidencePage() {
  const { data } = useQuery({ queryKey: ["evidence"], queryFn: () => api.evidence.list() });
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Array<Record<string, unknown>> | null>(null);
  const search = useMutation({
    mutationFn: () => api.evidence.search(q),
    onSuccess: (r) => setResults(r),
  });

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Evidence</h1>
        <Link
          to="/dashboard/evidence/add"
          className="rounded-xl bg-slate-900 text-white px-3 py-1.5 text-sm font-medium hover:bg-slate-800"
        >
          + Add Evidence
        </Link>
      </header>
      <form
        onSubmit={(e) => { e.preventDefault(); search.mutate(); }}
        className="flex gap-2"
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Semantic search…"
          className="flex-1 border border-slate-200 rounded px-2 py-1 text-sm"
        />
        <button className="rounded bg-slate-900 text-white px-3 py-1 text-sm">Search</button>
      </form>
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {((results ?? data ?? []) as Array<Record<string, unknown>>).map((e, i) => {
          const id = e["id"];
          const title = String(e["title"] ?? e["content"] ?? "(no title)");
          if (typeof id === "number") {
            return (
              <li key={id} className="hover:bg-slate-50">
                <Link
                  to={`/dashboard/evidence/${id}`}
                  className="block p-3 text-sm text-blue-600 hover:text-blue-700"
                >
                  {title}
                </Link>
              </li>
            );
          }
          return (
            <li key={i} className="p-3 text-sm">
              {title}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
