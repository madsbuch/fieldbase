/**
 * Migration page. Shown when the backend reports `needsMigrations === true`,
 * or accessible any time from Settings → Migrations. Migrations never run
 * implicitly — the user explicitly clicks "Run pending migrations".
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";

export function MigrationsPage({ onDone }: { onDone?: () => void } = {}) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["migration-status"],
    queryFn: api.migrations.status,
  });
  const run = useMutation({
    mutationFn: api.migrations.run,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["migration-status"] });
      void qc.invalidateQueries({ queryKey: ["setup-status"] });
      onDone?.();
    },
  });

  if (isLoading) return <div className="p-6 text-sm text-slate-500">Loading…</div>;
  if (error !== null && error !== undefined)
    return <div className="p-6 text-sm text-rose-700">Error: {(error as Error).message}</div>;
  if (data === undefined) return null;
  if ("error" in data) {
    return <div className="p-6 text-sm text-rose-700">{data.error}</div>;
  }

  const pending = data.pendingFiles.length;
  const applied = data.appliedCount;

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-4">
      <header>
        <h1 className="text-xl font-semibold">Database migrations</h1>
        <p className="text-sm text-slate-600">
          Dialect: <span className="font-mono">{data.dialect}</span>. Migrations live in{" "}
          <span className="font-mono">{data.migrationsDir}</span>.
        </p>
      </header>

      {!data.dirExists ? (
        <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Migration directory does not exist on the server. Run{" "}
          <span className="font-mono">
            bun run db:generate:{data.dialect === "postgres" ? "pg" : "sqlite"}
          </span>{" "}
          to create initial migrations from the schema.
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Stat label="Applied" value={applied} />
        <Stat label="Pending" value={pending} tone={pending > 0 ? "warn" : "ok"} />
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">Applied</h2>
        <ul className="rounded border border-slate-200 bg-white text-sm divide-y divide-slate-100">
          {data.appliedFiles.length === 0 ? (
            <li className="px-3 py-2 text-slate-500">None yet.</li>
          ) : (
            data.appliedFiles.map((f) => (
              <li key={f} className="px-3 py-2 font-mono text-xs">{f}</li>
            ))
          )}
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">Pending</h2>
        <ul className="rounded border border-slate-200 bg-white text-sm divide-y divide-slate-100">
          {data.pendingFiles.length === 0 ? (
            <li className="px-3 py-2 text-slate-500">Up to date.</li>
          ) : (
            data.pendingFiles.map((f) => (
              <li key={f} className="px-3 py-2 font-mono text-xs">{f}</li>
            ))
          )}
        </ul>
      </section>

      <div className="flex items-center justify-end gap-2">
        {run.isError ? (
          <span className="text-xs text-rose-700">{(run.error as Error).message}</span>
        ) : null}
        {run.isSuccess ? (
          <span className="text-xs text-emerald-700">
            Applied {run.data.appliedNow.length} migration(s). DB now has{" "}
            {run.data.schemaTables.length} table(s),{" "}
            {run.data.drizzleMigrationsHashes.length} drizzle hash(es).
          </span>
        ) : null}
        <button
          onClick={() => run.mutate()}
          disabled={run.isPending || data.pendingFiles.length === 0}
          className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {run.isPending ? "Running…" : "Run pending migrations"}
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" | "warn" }) {
  return (
    <div className="rounded border border-slate-200 bg-white p-3">
      <div className="text-xs uppercase tracking-wide text-slate-500">{label}</div>
      <div
        className={`text-2xl font-semibold ${
          tone === "warn" ? "text-amber-600" : tone === "ok" ? "text-emerald-700" : ""
        }`}
      >
        {value}
      </div>
    </div>
  );
}
