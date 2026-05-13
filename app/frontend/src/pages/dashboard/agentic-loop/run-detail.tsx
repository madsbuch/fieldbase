/**
 * Per-run detail with live-streaming conversation. While the run is in
 * progress we poll messages every 1.5s; once finished, polling stops.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { api, type AgenticLoopMessage, type AgenticLoopRun } from "../../../api";

function roleBadge(role: AgenticLoopMessage["role"]) {
  switch (role) {
    case "system":
      return "bg-purple-100 text-purple-700";
    case "user":
      return "bg-blue-100 text-blue-700";
    case "assistant":
      return "bg-emerald-100 text-emerald-700";
    case "tool":
      return "bg-orange-100 text-orange-700";
  }
}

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

interface ToolCallEntry {
  id?: string;
  function?: { name?: string; arguments?: string };
}

function formatToolCalls(toolCalls: unknown): React.ReactNode {
  if (!Array.isArray(toolCalls)) return JSON.stringify(toolCalls, null, 2);
  const entries = toolCalls as ToolCallEntry[];
  return entries.map((tc, i) => {
    const name = tc.function?.name ?? "unknown";
    let args = tc.function?.arguments ?? "";
    try {
      args = JSON.stringify(JSON.parse(args), null, 2);
    } catch {
      /* keep raw */
    }
    return (
      <div
        key={tc.id ?? i}
        className={i > 0 ? "mt-3 border-t border-slate-200 pt-3" : ""}
      >
        <span className="text-xs font-semibold text-orange-700">{name}</span>
        <pre className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-mono text-xs">
          {args}
        </pre>
      </div>
    );
  });
}

function MessageBubble({ msg }: { msg: AgenticLoopMessage }) {
  const label = msg.role === "tool" && msg.name !== null ? `tool: ${msg.name}` : msg.role;
  return (
    <div className="px-4 py-3">
      <div className="mb-2">
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${roleBadge(msg.role)}`}
        >
          {label}
        </span>
      </div>
      {msg.content !== null ? (
        <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-mono text-xs">
          {msg.content}
        </pre>
      ) : null}
      {msg.toolCalls !== null ? (
        <div className="rounded bg-slate-50 p-3">{formatToolCalls(msg.toolCalls)}</div>
      ) : null}
    </div>
  );
}

export function AgenticLoopRunDetailPage() {
  const { runId: runIdParam } = useParams<{ runId: string }>();
  const runId = Number(runIdParam);
  const qc = useQueryClient();
  const [stopping, setStopping] = useState(false);

  const { data: run } = useQuery({
    queryKey: ["agentic-loop-run", runId],
    queryFn: () => api.agenticLoops.run(runId),
    enabled: Number.isFinite(runId),
    refetchInterval: (q) => (q.state.data?.status === "running" ? 2000 : false),
  });

  const { data: messages } = useQuery({
    queryKey: ["agentic-loop-run-messages", runId],
    queryFn: () => api.agenticLoops.runMessages(runId),
    enabled: Number.isFinite(runId),
    refetchInterval: () => (run?.status === "running" ? 1500 : false),
  });

  async function handleStop() {
    setStopping(true);
    try {
      await api.agenticLoops.stopRun(runId);
      await qc.invalidateQueries({ queryKey: ["agentic-loop-run", runId] });
    } finally {
      setStopping(false);
    }
  }

  if (run === undefined) return <p className="text-sm text-slate-500">Loading…</p>;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/dashboard/agentic-loop/${run.agenticLoopId}`}
          className="text-sm text-slate-500 hover:text-slate-900"
        >
          ← Back to loop
        </Link>
        <div className="mt-2 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">Run #{run.id}</h1>
              {run.autoContinue ? (
                <span className="rounded-full bg-purple-100 px-2 py-0.5 text-xs font-medium text-purple-700">
                  ⟳ Ralph
                </span>
              ) : (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                  one-shot
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-slate-500">
              Started {new Date(run.startedAt).toLocaleString()}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`rounded-full px-2.5 py-1 text-xs font-medium ${statusBadge(run.status)}`}
            >
              {run.status}
              {run.cancelRequested && run.status === "running" ? " (stopping)" : ""}
            </span>
            {run.status === "running" ? (
              <button
                onClick={handleStop}
                disabled={stopping || run.cancelRequested}
                className="rounded bg-rose-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {run.cancelRequested ? "Stopping…" : "Stop"}
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
          <Stat label="Iterations" value={String(run.iterations)} />
          <Stat
            label="Duration"
            value={run.durationMs === null ? "—" : `${(run.durationMs / 1000).toFixed(1)}s`}
          />
          <Stat
            label="Prompt tokens"
            value={run.promptTokens === null ? "—" : run.promptTokens.toLocaleString()}
          />
          <Stat
            label="Completion tokens"
            value={run.completionTokens === null ? "—" : run.completionTokens.toLocaleString()}
          />
        </dl>
        {run.stopReason !== null ? (
          <div className="mt-4">
            <dt className="text-xs uppercase tracking-wide text-slate-500">Stop reason</dt>
            <p className="mt-1 text-sm">{run.stopReason}</p>
          </div>
        ) : null}
        {run.error !== null ? (
          <div className="mt-4 rounded bg-rose-50 p-3">
            <p className="text-sm font-medium text-rose-700">Error</p>
            <p className="mt-1 text-sm text-rose-600">{run.error}</p>
          </div>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-100 px-4 py-3 text-sm font-semibold">
          Conversation
          {run.status === "running" ? (
            <span className="ml-2 inline-block animate-spin text-blue-500">⟳</span>
          ) : null}
        </div>
        <div className="divide-y divide-slate-100">
          {messages !== undefined && messages.length > 0 ? (
            messages.map((m) => <MessageBubble key={m.id} msg={m} />)
          ) : run.status === "running" ? (
            <div className="px-4 py-6 text-center">
              <div className="inline-block h-6 w-6 animate-spin rounded-full border-b-2 border-blue-600" />
              <p className="mt-2 text-sm text-slate-500">Agent is starting…</p>
            </div>
          ) : (
            <p className="px-4 py-6 text-center text-sm text-slate-500">No messages.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
