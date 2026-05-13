/**
 * Entity detail page. Shows the row's current state, the change-request
 * history that touched it, and the evidence catalogue linked to those CRs.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { api } from "../../api";

export function EntityDetailPage() {
  const { table, id } = useParams<{ table: string; id: string }>();
  const rowId = Number(id);
  const safeTable = table ?? "";

  const { data: row, isLoading } = useQuery({
    queryKey: ["entity", safeTable, rowId],
    queryFn: () => api.data.get(safeTable, rowId),
    enabled: safeTable !== "" && Number.isFinite(rowId),
  });
  const { data: crs } = useQuery({
    queryKey: ["entity-crs", safeTable, rowId],
    queryFn: () => api.entity.changeRequests(safeTable, rowId),
    enabled: safeTable !== "" && Number.isFinite(rowId),
  });
  const { data: evidence } = useQuery({
    queryKey: ["entity-evidence", safeTable, rowId],
    queryFn: () => api.entity.evidence(safeTable, rowId),
    enabled: safeTable !== "" && Number.isFinite(rowId),
  });

  if (isLoading) return <div className="text-sm text-slate-500">Loading…</div>;
  if (row === undefined) return <div className="text-sm text-rose-700">Not found.</div>;

  return (
    <div className="space-y-6 max-w-3xl">
      <header>
        <h1 className="text-xl font-semibold">
          {safeTable} <span className="text-slate-400">#{rowId}</span>
        </h1>
      </header>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">Fields</h2>
        <table className="w-full rounded border border-slate-200 bg-white text-sm">
          <tbody>
            {Object.entries(row).map(([k, v]) => (
              <tr key={k} className="border-t border-slate-100">
                <td className="px-3 py-1.5 font-mono text-slate-500 w-1/3">{k}</td>
                <td className="px-3 py-1.5">{v === null ? "—" : String(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">Change request history</h2>
        <ul className="rounded border border-slate-200 bg-white divide-y divide-slate-100">
          {crs === undefined || crs.length === 0 ? (
            <li className="px-3 py-2 text-sm text-slate-500">No related change requests.</li>
          ) : (
            crs.map((cr) => (
              <li key={String(cr["id"])} className="px-3 py-2 text-sm">
                <Link to={`/dashboard/change-request/${String(cr["id"])}`} className="hover:underline">
                  CR #{String(cr["id"])}
                </Link>{" "}
                <span className="text-slate-500">— {String(cr["status"])}</span>
              </li>
            ))
          )}
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">Evidence</h2>
        <ul className="rounded border border-slate-200 bg-white divide-y divide-slate-100">
          {evidence === undefined || evidence.length === 0 ? (
            <li className="px-3 py-2 text-sm text-slate-500">No linked evidence.</li>
          ) : (
            evidence.map((e, i) => (
              <li key={i} className="px-3 py-2 text-sm">
                <span className="font-medium">{String(e["title"])}</span>{" "}
                {typeof e["url"] === "string" ? (
                  <a className="text-slate-500 hover:underline" href={e["url"]} target="_blank" rel="noreferrer">
                    ({e["url"]})
                  </a>
                ) : null}
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  );
}
