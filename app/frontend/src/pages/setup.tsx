/**
 * Setup wizard. Shown on first launch (and any time the backend reports
 * `kind: "unconfigured" | "configured-error"`). The user picks a dialect,
 * pastes a connection string, optionally tests it, then saves — the backend
 * persists the config and exits cleanly so the Tauri shell respawns it with
 * the new config picked up at boot.
 *
 * Web / Docker users typically set env vars instead of using this flow, but
 * it works there too as long as the working directory is writable.
 */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api, type SetupState } from "../api";
import { isTauri, pickSqliteFile } from "../tauri";
import { rememberRecentSqlite } from "../recent-databases";

type Dialect = "postgres" | "sqlite";

export function SetupPage({ state, onConfigured }: { state: SetupState; onConfigured: () => void }) {
  const [dialect, setDialect] = useState<Dialect>(state.activeDialect ?? "sqlite");
  const [pgUrl, setPgUrl] = useState("");
  const [sqlitePath, setSqlitePath] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

  const connectionString = dialect === "postgres" ? pgUrl : `sqlite:${sqlitePath}`;

  const test = useMutation({
    mutationFn: () => api.setup.test(connectionString),
    onSuccess: (r) =>
      setTestResult(r.ok ? `OK — ${r.dialect} reachable` : `Failed — ${r.error ?? "unknown"}`),
    onError: (e) => setTestResult(`Failed — ${(e as Error).message}`),
  });

  const configure = useMutation({
    mutationFn: () => api.setup.configure(connectionString),
    onSuccess: (r) => {
      if (dialect === "sqlite" && sqlitePath !== "") rememberRecentSqlite(sqlitePath);
      // The backend exits ~200ms after returning; the Tauri shell respawns and
      // the frontend will see "configured" on the next setup-status poll.
      if (r.restartRequired) waitForRespawn().then(onConfigured);
      else onConfigured();
    },
  });

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-xl rounded-lg border border-slate-200 bg-white p-6 shadow-sm space-y-5">
        <header>
          <h1 className="text-xl font-semibold">Welcome to Fieldbase</h1>
          <p className="text-sm text-slate-600 mt-1">
            Choose a database to use. You can use a local SQLite file (default for desktop)
            or point at a Postgres instance.
          </p>
        </header>

        {state.kind === "configured-error" ? (
          <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            Previous connection failed: <span className="font-mono">{state.error}</span>
          </div>
        ) : null}

        <div className="flex gap-2">
          <button
            onClick={() => setDialect("sqlite")}
            className={tabClass(dialect === "sqlite")}
          >
            SQLite (local file)
          </button>
          <button
            onClick={() => setDialect("postgres")}
            className={tabClass(dialect === "postgres")}
          >
            Postgres
          </button>
        </div>

        {dialect === "postgres" ? (
          <label className="block space-y-1">
            <span className="text-sm font-medium">Connection string</span>
            <input
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={pgUrl}
              onChange={(e) => setPgUrl(e.target.value)}
              placeholder="postgres://user:password@host:5432/database"
              className="w-full rounded border border-slate-200 px-2 py-1.5 font-mono text-xs"
            />
            <span className="text-xs text-slate-500">
              Requires the pgvector extension for semantic search.
            </span>
          </label>
        ) : (
          <label className="block space-y-1">
            <span className="text-sm font-medium">SQLite file path</span>
            <div className="flex gap-2">
              <input
                type="text"
                spellCheck={false}
                autoComplete="off"
                value={sqlitePath}
                onChange={(e) => setSqlitePath(e.target.value)}
                placeholder="./fieldbase.sqlite  (leave blank for default in app-data)"
                className="flex-1 rounded border border-slate-200 px-2 py-1.5 font-mono text-xs"
              />
              {isTauri() ? (
                <>
                  <button
                    type="button"
                    onClick={() => void pickSqliteFile("open").then((p) => p && setSqlitePath(p))}
                    className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs hover:bg-slate-50 whitespace-nowrap"
                    title="Open an existing SQLite file"
                  >
                    Browse…
                  </button>
                  <button
                    type="button"
                    onClick={() => void pickSqliteFile("save").then((p) => p && setSqlitePath(p))}
                    className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs hover:bg-slate-50 whitespace-nowrap"
                    title="Choose a location for a new SQLite file"
                  >
                    New…
                  </button>
                </>
              ) : null}
            </div>
            <span className="text-xs text-slate-500">
              File is created if it doesn't exist. sqlite-vec is loaded automatically when available.
            </span>
          </label>
        )}

        {testResult !== null ? (
          <p className="text-sm">
            <span
              className={
                testResult.startsWith("OK") ? "text-emerald-700" : "text-rose-700"
              }
            >
              {testResult}
            </span>
          </p>
        ) : null}

        <div className="flex gap-2 pt-2">
          <button
            onClick={() => test.mutate()}
            disabled={connectionString === "sqlite:" && dialect === "sqlite" ? false : connectionString === ""}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50"
          >
            {test.isPending ? "Testing…" : "Test connection"}
          </button>
          <button
            onClick={() => configure.mutate()}
            disabled={configure.isPending}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800 disabled:opacity-50 ml-auto"
          >
            {configure.isPending ? "Saving…" : "Save and continue"}
          </button>
        </div>

        <p className="text-xs text-slate-500">
          Config will be written to <span className="font-mono">{state.configPath}</span>.
          Migrations are not run automatically — you'll be prompted on the next screen.
        </p>
      </div>
    </div>
  );
}

function tabClass(active: boolean): string {
  return `rounded border px-3 py-1.5 text-sm ${
    active
      ? "border-slate-900 bg-slate-900 text-white"
      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
  }`;
}

/**
 * Poll /api/setup until it reports a fresh "configured" state. The Tauri
 * shell respawns the sidecar within a few hundred ms; we give it up to 10s.
 */
export async function waitForRespawn(): Promise<void> {
  const deadline = Date.now() + 10_000;
  let lastSeen: SetupState["kind"] = "configured";
  while (Date.now() < deadline) {
    await sleep(300);
    try {
      const s = await api.setup.status();
      if (s.kind === "configured" && lastSeen !== "configured") return;
      // First poll: the old process may still be alive. Wait for it to bounce.
      if (lastSeen === "configured") lastSeen = "unconfigured";
    } catch {
      // Backend not reachable — sidecar is mid-restart. Keep waiting.
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
