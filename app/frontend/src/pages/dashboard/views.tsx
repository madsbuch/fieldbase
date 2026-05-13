import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api";

export function ViewsPage() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["views"], queryFn: api.views.list });
  const [name, setName] = useState("");
  const [sqlText, setSqlText] = useState("");

  const create = useMutation({
    mutationFn: () => api.views.create(name, sqlText),
    onSuccess: () => {
      setName(""); setSqlText("");
      void qc.invalidateQueries({ queryKey: ["views"] });
    },
  });
  const drop = useMutation({
    mutationFn: (n: string) => api.views.drop(n),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["views"] }),
  });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Views</h1>
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {data?.map((v) => (
          <li key={v.name} className="flex items-center justify-between p-3">
            <span className="font-mono text-sm">{v.name}</span>
            <button
              onClick={() => drop.mutate(v.name)}
              className="text-xs text-rose-600 hover:underline"
            >
              Drop
            </button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(e) => { e.preventDefault(); create.mutate(); }}
        className="space-y-2 rounded border border-slate-200 bg-white p-3"
      >
        <input
          placeholder="view name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full border border-slate-200 rounded px-2 py-1 text-sm"
        />
        <textarea
          placeholder="SELECT …"
          value={sqlText}
          onChange={(e) => setSqlText(e.target.value)}
          rows={6}
          className="w-full border border-slate-200 rounded px-2 py-1 font-mono text-sm"
        />
        <button className="rounded bg-slate-900 text-white px-3 py-1 text-sm" type="submit">
          Create
        </button>
      </form>
    </div>
  );
}
