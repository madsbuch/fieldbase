/**
 * Coding rule detail — full text + every violation citing this rule.
 * Each violation links to the underlying entity row so reviewers can jump
 * straight to whatever needs fixing.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { api } from "../../api";

interface CodingRule {
  id: number;
  description: string;
  createdAt: string;
}

interface RuleViolation {
  id: number;
  qualityAssessmentId: number;
  tableName: string;
  rowId: number;
  field: string;
  severity: "error" | "warning" | "info" | string;
  message: string;
  createdAt: string;
}

export function CodingRuleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const ruleId = id === undefined ? NaN : Number(id);

  const rule = useQuery({
    queryKey: ["coding-rule", ruleId],
    queryFn: () => api.codingRules.get(ruleId),
    enabled: Number.isFinite(ruleId),
  });

  const violations = useQuery({
    queryKey: ["coding-rule-violations", ruleId],
    queryFn: () => api.codingRules.violations(ruleId),
    enabled: Number.isFinite(ruleId),
  });

  if (rule.isLoading) {
    return <p className="text-sm text-slate-500">Loading…</p>;
  }
  if (rule.error !== null && rule.error !== undefined) {
    return (
      <div className="space-y-2">
        <BackLink />
        <p className="text-sm text-rose-700">{(rule.error as Error).message}</p>
      </div>
    );
  }
  if (rule.data === undefined) return null;

  const r = rule.data as unknown as CodingRule;
  const vs = (violations.data ?? []) as unknown as RuleViolation[];

  return (
    <div className="space-y-4 max-w-3xl">
      <BackLink />

      <div>
        <h1 className="text-xl font-semibold">Coding rule #{r.id}</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Created {new Date(r.createdAt).toLocaleString()}
        </p>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-sm font-semibold mb-2">Description</h2>
        <p className="text-sm text-slate-700 whitespace-pre-wrap">{r.description}</p>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100">
          <h2 className="text-sm font-semibold">
            Violations ({vs.length})
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Entities whose quality assessment cites this rule.
          </p>
        </div>
        {vs.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">
            No violations — all assessed entities comply with this rule.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {vs.map((v) => (
              <li key={v.id} className="px-4 py-3">
                <div className="flex items-center justify-between mb-1">
                  <Link
                    to={`/dashboard/entity/${encodeURIComponent(v.tableName)}/${v.rowId}`}
                    className="text-sm font-medium text-slate-900 hover:underline"
                  >
                    {v.tableName} #{v.rowId}
                  </Link>
                  <span className="text-xs text-slate-400">
                    {new Date(v.createdAt).toLocaleString()}
                  </span>
                </div>
                <div className="text-xs flex items-start gap-2">
                  <SeverityDot severity={v.severity} />
                  <span className="text-slate-600">
                    <span className="font-medium text-slate-700">{v.field}</span>{" "}
                    <span className="uppercase text-slate-400">{v.severity}</span> — {v.message}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Link
      to="/dashboard/codebook"
      className="text-xs text-slate-500 hover:text-slate-900"
    >
      ← Back to codebook
    </Link>
  );
}

function SeverityDot({ severity }: { severity: string }) {
  const color =
    severity === "error"
      ? "bg-rose-500"
      : severity === "warning"
        ? "bg-amber-500"
        : "bg-slate-400";
  return <span className={`mt-1 shrink-0 w-1.5 h-1.5 rounded-full ${color}`} />;
}
