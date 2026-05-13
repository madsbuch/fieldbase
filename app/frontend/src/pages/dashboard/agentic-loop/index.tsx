/**
 * Agentic loops index — list of saved playbooks with their current status.
 * Polls every 3s to surface in-progress runs from other tabs.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, type AgenticLoopListItem } from "../../../api";

export function AgenticLoopListPage() {
  const { data: loops, isLoading } = useQuery<AgenticLoopListItem[]>({
    queryKey: ["agentic-loops"],
    queryFn: api.agenticLoops.list,
    refetchInterval: 3000,
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Agentic Loops</h1>
          <p className="text-sm text-slate-500 mt-1">
            Saved agent playbooks. Each one is a system+user prompt template plus an
            allowlist of tools, scoped to a token provider.
          </p>
        </div>
        <Link
          to="/dashboard/agentic-loop/new"
          className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800"
        >
          + New loop
        </Link>
      </div>

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : loops === undefined || loops.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm text-slate-500">No agentic loops yet.</p>
          <Link
            to="/dashboard/agentic-loop/new"
            className="mt-4 inline-block rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800"
          >
            Create your first loop
          </Link>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr className="text-left">
                <th className="px-4 py-2.5 font-semibold">Name</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="px-4 py-2.5 font-semibold">Model</th>
                <th className="px-4 py-2.5 font-semibold">Tools</th>
                <th className="px-4 py-2.5 font-semibold">Max iters</th>
                <th className="px-4 py-2.5 font-semibold">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loops.map((loop) => (
                <tr key={loop.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <Link
                      to={`/dashboard/agentic-loop/${loop.id}`}
                      className="font-medium text-slate-900 hover:underline"
                    >
                      {loop.name}
                    </Link>
                    {loop.description !== null ? (
                      <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                        {loop.description}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">
                    {loop.continuousActive ? (
                      <span
                        className="inline-flex items-center gap-1.5 rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-700"
                        title="Ralph loop — auto-repeats after each run finishes"
                      >
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-purple-500" />
                        ⟳ Ralph
                      </span>
                    ) : loop.activeRuns > 0 ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
                        Running ({loop.activeRuns})
                      </span>
                    ) : (
                      <span className="text-xs text-slate-400">Idle</span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{loop.model}</td>
                  <td className="px-4 py-3 text-slate-600">{loop.allowedTools.length}</td>
                  <td className="px-4 py-3 text-slate-600">{loop.maxIterations}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {new Date(loop.createdAt).toLocaleDateString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
