/**
 * Change-request detail page. Shows the payload as field-level deltas with
 * before/after values, the linked evidence list, the gate evaluation results,
 * and Approve/Reject actions. Status badges follow the same vocabulary the
 * inbox uses (pending / approved / rejected).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { api } from "../../api";

type CRPayload =
  | { action: "CREATE"; table: string; item: FieldDelta[] }
  | { action: "UPDATE"; table?: string; id: number; updates: FieldDelta[] }
  | {
      action: "MERGE";
      table: string;
      sourceId: number;
      targetId: number;
      fieldResolutions: Array<{ fieldName: string; resolvedValue: string | number | null }>;
    };

interface FieldDelta {
  fieldName: string;
  old?: string | number;
  new: string | number | { deleteToken: "DELETE" };
}

function isDeleteToken(v: unknown): v is { deleteToken: "DELETE" } {
  return typeof v === "object" && v !== null && "deleteToken" in (v as Record<string, unknown>);
}

function renderValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (isDeleteToken(v)) return "(delete)";
  return String(v);
}

export function ChangeRequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const crId = Number(id);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const { data: cr, isLoading } = useQuery({
    queryKey: ["cr", crId],
    queryFn: () => api.changeRequests.get(crId),
    enabled: Number.isFinite(crId),
  });
  const { data: gateResults } = useQuery({
    queryKey: ["cr-gate-results", crId],
    queryFn: () => api.gates.resultsForCR(crId),
    enabled: Number.isFinite(crId),
  });

  const approve = useMutation({
    mutationFn: () => api.changeRequests.approve(crId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cr", crId] });
      void qc.invalidateQueries({ queryKey: ["change-requests"] });
      navigate("/dashboard");
    },
  });
  const reject = useMutation({
    mutationFn: (reason?: string) => api.changeRequests.reject(crId, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cr", crId] });
      void qc.invalidateQueries({ queryKey: ["change-requests"] });
      navigate("/dashboard");
    },
  });

  if (isLoading) return <div className="text-sm text-slate-500">Loading…</div>;
  if (cr === undefined) return <div className="text-sm text-rose-700">Change request not found.</div>;

  const payload = cr["payload"] as CRPayload | undefined;
  const status = String(cr["status"] ?? "");

  return (
    <div className="max-w-3xl space-y-5">
      <header className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold">Change request #{String(cr["id"])}</h1>
        <span
          className={`text-xs uppercase tracking-wide px-2 py-0.5 rounded ${
            status === "approved"
              ? "bg-emerald-50 text-emerald-700"
              : status === "rejected"
                ? "bg-rose-50 text-rose-700"
                : "bg-amber-50 text-amber-700"
          }`}
        >
          {status}
        </span>
      </header>

      {payload !== undefined ? <PayloadView payload={payload} /> : null}

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">Gate evaluation</h2>
        <ul className="rounded border border-slate-200 bg-white divide-y divide-slate-100">
          {gateResults === undefined || gateResults.length === 0 ? (
            <li className="px-3 py-2 text-sm text-slate-500">
              No gate results yet. Gates evaluate in the background after a CR is created.
            </li>
          ) : (
            gateResults.map((g, i) => (
              <li key={i} className="px-3 py-2 text-sm">
                <span
                  className={
                    g["status"] === "passed"
                      ? "text-emerald-700"
                      : g["status"] === "failed"
                        ? "text-rose-700"
                        : "text-slate-500"
                  }
                >
                  {String(g["status"])}
                </span>{" "}
                — {String(g["explanation"] ?? "")}
              </li>
            ))
          )}
        </ul>
      </section>

      {status === "pending" ? (
        <div className="flex gap-2">
          <button
            onClick={() => approve.mutate()}
            disabled={approve.isPending}
            className="rounded bg-emerald-700 text-white px-3 py-1.5 text-sm disabled:opacity-50"
          >
            Approve
          </button>
          <button
            onClick={() => reject.mutate(undefined)}
            disabled={reject.isPending}
            className="rounded bg-rose-700 text-white px-3 py-1.5 text-sm disabled:opacity-50"
          >
            Reject
          </button>
        </div>
      ) : null}
    </div>
  );
}

function PayloadView({ payload }: { payload: CRPayload }) {
  if (payload.action === "MERGE") {
    return (
      <section className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">
          MERGE {payload.table} #{payload.sourceId} → #{payload.targetId}
        </h2>
        <DeltaTable
          deltas={payload.fieldResolutions.map((r) => ({
            fieldName: r.fieldName,
            old: undefined,
            new: r.resolvedValue ?? "(null)",
          }))}
        />
      </section>
    );
  }
  const action = payload.action;
  const tableName = payload.table ?? "?";
  const deltas = action === "CREATE" ? payload.item : payload.updates;
  const rowDescriptor = action === "UPDATE" ? ` #${payload.id}` : "";
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium text-slate-700">
        {action} {tableName}
        {rowDescriptor}
      </h2>
      <DeltaTable deltas={deltas} />
    </section>
  );
}

function DeltaTable({ deltas }: { deltas: FieldDelta[] }) {
  return (
    <table className="w-full rounded border border-slate-200 bg-white text-sm">
      <thead className="bg-slate-50 text-xs uppercase text-slate-500">
        <tr>
          <th className="px-3 py-1.5 text-left">Field</th>
          <th className="px-3 py-1.5 text-left">Before</th>
          <th className="px-3 py-1.5 text-left">After</th>
        </tr>
      </thead>
      <tbody>
        {deltas.map((d, i) => (
          <tr key={i} className="border-t border-slate-100">
            <td className="px-3 py-1.5 font-mono">{d.fieldName}</td>
            <td className="px-3 py-1.5 text-slate-500">{renderValue(d.old)}</td>
            <td className="px-3 py-1.5">{renderValue(d.new)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
