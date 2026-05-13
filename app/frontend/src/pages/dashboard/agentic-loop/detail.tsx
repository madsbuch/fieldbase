/**
 * Loop detail — header with run/stop buttons, configuration summary, and the
 * historical runs table. Polls active runs so the Ralph badge updates without
 * a page reload.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { api, type AgenticLoopRun } from "../../../api";

function statusBadge(status: AgenticLoopRun["status"]) {
  switch (status) {
    case "running":
      return "bg-blue-100 text-blue-700";
    case "completed":
      return "bg-emerald-100 text-emerald-700";
    case "stopped":
      return "bg-amber-100 text-amber-700";
    case "error":
      return "bg-rose-100 text-rose-700";
  }
}

export function AgenticLoopDetailPage() {
  const { id: idParam } = useParams<{ id: string }>();
  const id = Number(idParam);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const { data: loop } = useQuery({
    queryKey: ["agentic-loop", id],
    queryFn: () => api.agenticLoops.get(id),
    enabled: Number.isFinite(id),
  });
  const { data: runs } = useQuery({
    queryKey: ["agentic-loop-runs", id],
    queryFn: () => api.agenticLoops.runs(id),
    enabled: Number.isFinite(id),
    refetchInterval: (q) => {
      const list = q.state.data;
      if (list === undefined) return false;
      const stopping = list.some((r) => r.status === "running" && r.cancelRequested);
      if (stopping) return 1000;
      return list.some((r) => r.status === "running") ? 2000 : false;
    },
  });

  const continuousActive =
    runs?.some((r) => r.status === "running" && r.autoContinue) ?? false;
  const currentRunningRun = runs?.find((r) => r.status === "running");

  async function start(continuous: boolean) {
    setStarting(true);
    try {
      const run = await api.agenticLoops.startRun(id, continuous);
      await qc.invalidateQueries({ queryKey: ["agentic-loop-runs", id] });
      navigate(`/dashboard/agentic-loop/run/${run.id}`);
    } finally {
      setStarting(false);
    }
  }

  async function stopChain() {
    if (currentRunningRun === undefined) return;
    setStarting(true);
    try {
      await api.agenticLoops.stopRun(currentRunningRun.id);
      await qc.invalidateQueries({ queryKey: ["agentic-loop-runs", id] });
    } finally {
      setStarting(false);
    }
  }

  async function handleDelete() {
    if (!confirm("Delete this loop and all its runs?")) return;
    setDeleting(true);
    try {
      await api.agenticLoops.remove(id);
      navigate("/dashboard/agentic-loop");
    } finally {
      setDeleting(false);
    }
  }

  if (loop === undefined) return <p className="text-sm text-slate-500">Loading…</p>;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to="/dashboard/agentic-loop"
          className="text-sm text-slate-500 hover:text-slate-900"
        >
          ← Back to loops
        </Link>
        <div className="mt-2 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{loop.name}</h1>
            {loop.description !== null ? (
              <p className="mt-1 text-sm text-slate-500">{loop.description}</p>
            ) : null}
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleDelete}
              disabled={deleting}
              className="rounded px-3 py-1.5 text-sm text-rose-600 hover:bg-rose-50 disabled:opacity-50"
            >
              Delete
            </button>
            {continuousActive ? (
              <button
                onClick={stopChain}
                disabled={starting || currentRunningRun?.cancelRequested === true}
                className="rounded bg-rose-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {currentRunningRun?.cancelRequested === true
                  ? "Stopping…"
                  : starting
                    ? "Sending stop…"
                    : "Stop Ralph loop"}
              </button>
            ) : (
              <>
                <button
                  onClick={() => start(false)}
                  disabled={starting}
                  title="One-shot: stops when the agent calls stop_loop or hits max_iterations"
                  className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {starting ? "Starting…" : "Run once"}
                </button>
                <button
                  onClick={() => start(true)}
                  disabled={starting}
                  title="Ralph loop: auto-restart after each run finishes until Stop is pressed"
                  className="rounded bg-purple-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-purple-700 disabled:opacity-50"
                >
                  Start Ralph loop ⟳
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {continuousActive ? (
        <div className="flex items-center gap-3 rounded-lg border border-purple-200 bg-purple-50 p-4 text-sm">
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-purple-500" />
          <div className="flex-1">
            <p className="font-medium text-purple-900">Ralph loop active — auto-repeating</p>
            <p className="mt-0.5 text-xs text-purple-800">
              When the current run finishes by calling <code>stop_loop</code>, a fresh run
              starts automatically. Press <strong>Stop Ralph loop</strong> to break the chain.
            </p>
          </div>
        </div>
      ) : null}

      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <h3 className="text-sm font-semibold">Configuration</h3>
        <dl className="mt-3 grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Model</dt>
            <dd className="font-mono text-xs">{loop.model}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Max iterations</dt>
            <dd>{loop.maxIterations}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-xs uppercase tracking-wide text-slate-500">Allowed tools</dt>
            <dd className="mt-1 flex flex-wrap gap-1">
              {loop.allowedTools.length === 0 ? (
                <span className="text-xs italic text-slate-400">none (stop_loop only)</span>
              ) : (
                loop.allowedTools.map((t) => (
                  <code key={t} className="rounded bg-slate-100 px-2 py-0.5 text-xs">
                    {t}
                  </code>
                ))
              )}
              <code className="rounded bg-purple-50 px-2 py-0.5 text-xs text-purple-700">
                stop_loop
              </code>
            </dd>
          </div>
        </dl>
        <div className="mt-4">
          <dt className="text-xs uppercase tracking-wide text-slate-500">System message</dt>
          <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-mono text-xs">
            {loop.systemMessage}
          </pre>
        </div>
        <div className="mt-4">
          <dt className="text-xs uppercase tracking-wide text-slate-500">User message</dt>
          <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-mono text-xs">
            {loop.userMessage}
          </pre>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">Runs</div>
        {runs === undefined || runs.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-slate-500">No runs yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr className="text-left">
                <th className="px-4 py-2.5">Run</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Iterations</th>
                <th className="px-4 py-2.5">Tokens</th>
                <th className="px-4 py-2.5">Duration</th>
                <th className="px-4 py-2.5">Started</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {runs.map((run) => (
                <tr key={run.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <Link
                      to={`/dashboard/agentic-loop/run/${run.id}`}
                      className="font-medium text-slate-900 hover:underline"
                    >
                      #{run.id}
                    </Link>
                    {run.autoContinue ? (
                      <span className="ml-2 text-xs text-purple-600" title="Ralph chain">
                        ⟳
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadge(run.status)}`}
                    >
                      {run.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{run.iterations}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {run.totalTokens === null ? "—" : run.totalTokens.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {run.durationMs === null
                      ? "—"
                      : `${(run.durationMs / 1000).toFixed(1)}s`}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {new Date(run.startedAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
