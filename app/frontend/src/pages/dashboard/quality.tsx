import { useQuery } from "@tanstack/react-query";
import { api } from "../../api";

export function QualityPage() {
  const { data: stats } = useQuery({ queryKey: ["quality-stats"], queryFn: api.quality.stats });
  const { data: list } = useQuery({ queryKey: ["quality-list"], queryFn: api.quality.list });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Quality</h1>
      <div className="grid grid-cols-4 gap-3">
        {(["total", "passing", "failing", "unchecked"] as const).map((k) => (
          <div key={k} className="rounded border border-slate-200 bg-white p-3">
            <div className="text-xs uppercase tracking-wide text-slate-500">{k}</div>
            <div className="text-2xl font-semibold">{stats?.[k] ?? "—"}</div>
          </div>
        ))}
      </div>
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {list?.map((qa, i) => (
          <li key={i} className="p-3 text-sm">
            #{String(qa.id)} {String(qa.tableName)}:{String(qa.rowId)} — {String(qa.status)}
          </li>
        ))}
      </ul>
    </div>
  );
}
