/**
 * Settings page. The sub-page is resolved from the URL pathname rather than
 * nested `<Routes>` — react-router v7's nested-Routes behavior didn't reliably
 * fall through to the index redirect when no sub-path is present, leaving the
 * right panel blank. Resolving inline against `useLocation()` is brute-force
 * but immune to that footgun.
 *
 * Each sub-page is a small leaf component that owns its own fetches; nothing
 * runs until the user actually navigates to that tab.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NavLink, useLocation } from "react-router";
import { useEffect, useState, type JSX } from "react";
import { api, type SetupState, type StorageSettingsPatch } from "../../api";
import { MigrationsPage } from "../migrations";
import { waitForRespawn } from "../setup";
import { isTauri, pickSqliteFile } from "../../tauri";
import {
  forgetRecentSqlite,
  loadRecentSqlite,
  rememberRecentSqlite,
} from "../../recent-databases";
import { TokenProvidersSettings } from "./settings-token-providers";

type TabKey =
  | "capabilities"
  | "database"
  | "storage"
  | "migrations"
  | "users"
  | "mcp"
  | "token-providers";

interface Tab {
  readonly key: TabKey;
  readonly to: string;
  readonly label: string;
  readonly render: () => JSX.Element;
}

const TABS: readonly Tab[] = [
  {
    key: "capabilities",
    to: "/dashboard/settings/capabilities",
    label: "Capabilities",
    render: () => <CapabilitiesSettings />,
  },
  {
    key: "database",
    to: "/dashboard/settings/database",
    label: "Database",
    render: () => <DatabaseSettings />,
  },
  {
    key: "storage",
    to: "/dashboard/settings/storage",
    label: "Storage",
    render: () => <StorageSettings />,
  },
  {
    key: "migrations",
    to: "/dashboard/settings/migrations",
    label: "Migrations",
    render: () => <MigrationsPage />,
  },
  {
    key: "users",
    to: "/dashboard/settings/users",
    label: "Users",
    render: () => <UsersSettings />,
  },
  {
    key: "mcp",
    to: "/dashboard/settings/mcp",
    label: "MCP integration",
    render: () => <McpSettings />,
  },
  {
    key: "token-providers",
    to: "/dashboard/settings/token-providers",
    label: "Token providers",
    render: () => <TokenProvidersSettings />,
  },
];

function activeTab(pathname: string): Tab {
  // Pathname is something like /dashboard/settings or /dashboard/settings/migrations.
  // Strip the prefix and match. Default to "capabilities" when there's no suffix.
  const stripped = pathname.replace(/^\/dashboard\/settings\/?/, "");
  const key = stripped === "" ? "capabilities" : stripped;
  return TABS.find((t) => t.key === key) ?? TABS[0]!;
}

export function SettingsPage() {
  const location = useLocation();
  const tab = activeTab(location.pathname);

  return (
    <div className="grid grid-cols-[200px_1fr] gap-6">
      <nav className="flex flex-col gap-1 text-sm">
        {TABS.map((t) => (
          <NavLink
            key={t.key}
            to={t.to}
            end={false}
            className={() =>
              `rounded px-2 py-1 ${tab.key === t.key ? "bg-slate-100 font-medium" : "hover:bg-slate-50"}`
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <div>{tab.render()}</div>
    </div>
  );
}

function CapabilitiesSettings(): JSX.Element {
  const { data } = useQuery({ queryKey: ["caps"], queryFn: api.capabilities });
  if (data === undefined) return <p className="text-sm text-slate-500">Loading…</p>;
  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">Deployment</h2>
      <p className="text-sm text-slate-600">
        Running in <strong>{data.mode.deployment}</strong> mode.
      </p>
      <h2 className="text-lg font-semibold pt-4">Capabilities</h2>
      <ul className="grid grid-cols-2 gap-2 text-sm">
        {Object.entries(data.capabilities).map(([k, v]) => (
          <li
            key={k}
            className="flex items-center justify-between rounded border border-slate-200 bg-white px-3 py-2"
          >
            <span>{k}</span>
            <span className={v ? "text-emerald-600" : "text-slate-400"}>{v ? "on" : "off"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DatabaseSettings(): JSX.Element {
  const qc = useQueryClient();
  const { data } = useQuery<SetupState>({
    queryKey: ["setup-status"],
    queryFn: api.setup.status,
  });
  const [recent, setRecent] = useState<string[]>(() => loadRecentSqlite());
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Seed the recents list with the active sqlite path so the user sees the
  // current project listed even on a fresh install.
  useEffect(() => {
    const url = data?.database?.url;
    if (data?.database?.dialect === "sqlite" && typeof url === "string" && url !== "") {
      if (!recent.includes(url)) {
        rememberRecentSqlite(url);
        setRecent(loadRecentSqlite());
      }
    }
  }, [data, recent]);

  if (data === undefined) return <p className="text-sm text-slate-500">Loading…</p>;
  if (data.database === undefined) {
    return <p className="text-sm text-slate-600">No database configured.</p>;
  }

  const envManaged = data.database.source === "env";
  const currentUrl = data.database.url;

  async function switchTo(path: string): Promise<void> {
    if (envManaged) return;
    setError(null);
    setSwitching(path);
    try {
      const r = await api.setup.configure(`sqlite:${path}`);
      rememberRecentSqlite(path);
      setRecent(loadRecentSqlite());
      if (r.restartRequired) await waitForRespawn();
      // The new database may have different schema state, different rows,
      // everything. Drop the cache and let App.tsx re-route based on fresh
      // setup-status (will land on MigrationsPage if migrations are pending).
      await qc.invalidateQueries();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSwitching(null);
    }
  }

  async function pickAndSwitch(mode: "open" | "save"): Promise<void> {
    const path = await pickSqliteFile(mode);
    if (path !== null) await switchTo(path);
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Current connection</h2>
        <dl className="grid grid-cols-[120px_1fr] gap-y-1 text-sm">
          <dt className="text-slate-500">Dialect</dt>
          <dd className="font-mono">{data.database.dialect}</dd>
          <dt className="text-slate-500">URL</dt>
          <dd className="font-mono text-xs break-all">{currentUrl}</dd>
          <dt className="text-slate-500">Source</dt>
          <dd>{envManaged ? "Environment variable" : "Config file"}</dd>
          <dt className="text-slate-500">Config path</dt>
          <dd className="font-mono text-xs">{data.configPath}</dd>
        </dl>
      </section>

      {envManaged ? (
        <p className="text-xs text-slate-500">
          Connection is set via env var and cannot be changed from the UI. Edit the
          environment to reconfigure.
        </p>
      ) : (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Switch SQLite database</h2>
          <p className="text-sm text-slate-600">
            Each SQLite file is a self-contained research project. Switching restarts
            the backend; unsaved work in other tabs may be lost.
          </p>
          {isTauri() ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void pickAndSwitch("open")}
                disabled={switching !== null}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50"
              >
                Open existing…
              </button>
              <button
                type="button"
                onClick={() => void pickAndSwitch("save")}
                disabled={switching !== null}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50"
              >
                Create new…
              </button>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              File pickers are only available in the desktop app. Edit{" "}
              <span className="font-mono">{data.configPath}</span> directly to change
              the path, then restart.
            </p>
          )}

          {error !== null ? (
            <p className="text-sm text-rose-700">Switch failed: {error}</p>
          ) : null}

          {recent.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-sm font-medium text-slate-700">Recent</h3>
              <ul className="rounded border border-slate-200 bg-white divide-y divide-slate-100">
                {recent.map((path) => {
                  const isCurrent = path === currentUrl;
                  const isSwitching = path === switching;
                  return (
                    <li
                      key={path}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                    >
                      <span className="font-mono text-xs break-all flex-1">{path}</span>
                      {isCurrent ? (
                        <span className="text-xs text-emerald-700 whitespace-nowrap">
                          active
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void switchTo(path)}
                          disabled={switching !== null}
                          className="text-xs text-slate-700 hover:underline disabled:opacity-50 whitespace-nowrap"
                        >
                          {isSwitching ? "Switching…" : "Switch"}
                        </button>
                      )}
                      {!isCurrent ? (
                        <button
                          type="button"
                          onClick={() => {
                            forgetRecentSqlite(path);
                            setRecent(loadRecentSqlite());
                          }}
                          disabled={switching !== null}
                          className="text-xs text-slate-400 hover:text-rose-700 disabled:opacity-50"
                          aria-label={`Forget ${path}`}
                          title="Remove from list"
                        >
                          ×
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}

function UsersSettings(): JSX.Element {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["users"],
    queryFn: api.users.list,
    retry: false,
  });
  const setRole = useMutation({
    mutationFn: (vars: { id: number; role: "admin" | "collaborator" }) =>
      api.users.setRole(vars.id, vars.role),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["users"] }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.users.remove(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["users"] }),
  });

  if (isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (error !== null && error !== undefined) {
    return (
      <p className="text-sm text-slate-500">
        User management is only available in multi-user (web) mode.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">Users</h2>
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {data?.map((u) => (
          <li
            key={String(u["id"])}
            className="flex items-center justify-between p-3 text-sm"
          >
            <div>
              <div className="font-medium">{String(u["name"] ?? "(unnamed)")}</div>
              <div className="text-xs text-slate-500 font-mono">
                {String(u["userId"] ?? "")}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={String(u["role"])}
                onChange={(e) =>
                  setRole.mutate({
                    id: Number(u["id"]),
                    role: e.target.value === "admin" ? "admin" : "collaborator",
                  })
                }
                className="rounded border border-slate-200 px-2 py-1 text-xs"
              >
                <option value="admin">admin</option>
                <option value="collaborator">collaborator</option>
              </select>
              <button
                onClick={() => {
                  if (confirm(`Remove user ${String(u["name"] ?? u["userId"])}?`)) {
                    remove.mutate(Number(u["id"]));
                  }
                }}
                className="text-xs text-rose-700 hover:underline"
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function McpSettings(): JSX.Element {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [newToken, setNewToken] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ["mcp-tokens"],
    queryFn: api.mcpTokens.list,
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => api.mcpTokens.create(name),
    onSuccess: (res) => {
      setNewToken(res.token);
      setName("");
      void qc.invalidateQueries({ queryKey: ["mcp-tokens"] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api.mcpTokens.revoke(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mcp-tokens"] }),
  });

  if (isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (error !== null && error !== undefined) {
    return (
      <p className="text-sm text-slate-500">
        Remote MCP is not available in this deployment. Use the local stdio
        bridge by setting <span className="font-mono">FIELDBASE_MCP_STDIO=1</span>{" "}
        and connecting via Claude Desktop's config.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">MCP integration</h2>
      <p className="text-sm text-slate-600">
        Create tokens for external MCP clients (Claude, ChatGPT plugins). Tokens
        are shown once at creation — copy them immediately.
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
        className="flex gap-2"
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Token name (e.g. 'Claude desktop')"
          className="flex-1 rounded border border-slate-200 px-2 py-1 text-sm"
        />
        <button
          type="submit"
          disabled={name.trim() === ""}
          className="rounded bg-slate-900 text-white px-3 py-1.5 text-sm disabled:opacity-50"
        >
          Create
        </button>
      </form>

      {newToken !== null ? (
        <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-medium mb-1">Copy this token — it won't be shown again:</p>
          <pre className="font-mono text-xs bg-white border border-amber-200 rounded p-2 break-all">
            {newToken}
          </pre>
          <button
            onClick={() => setNewToken(null)}
            className="mt-2 text-xs text-amber-900 hover:underline"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <ul className="rounded border border-slate-200 bg-white divide-y divide-slate-100">
        {data?.map((t) => (
          <li
            key={String(t["id"])}
            className="flex items-center justify-between p-3 text-sm"
          >
            <div>
              <div className="font-medium">{String(t["name"])}</div>
              <div className="text-xs text-slate-500">
                Created {String(t["createdAt"])} ·{" "}
                {t["lastUsedAt"] === null
                  ? "never used"
                  : `last used ${String(t["lastUsedAt"])}`}
                {t["revoked"] === true ? " · revoked" : ""}
              </div>
            </div>
            <button
              onClick={() => revoke.mutate(Number(t["id"]))}
              disabled={t["revoked"] === true}
              className="text-xs text-rose-700 hover:underline disabled:opacity-50"
            >
              Revoke
            </button>
          </li>
        ))}
        {data?.length === 0 ? (
          <li className="p-3 text-sm text-slate-500">No tokens yet.</li>
        ) : null}
      </ul>
    </div>
  );
}

function StorageSettings(): JSX.Element {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["storage-settings"],
    queryFn: api.storage.get,
  });

  // Form state mirrors the persisted config, with separate fields for the
  // never-returned credentials. Empty string for credentials means "leave
  // unchanged"; users opt in to overwriting by typing a new value.
  const [backend, setBackend] = useState<"local" | "s3">("local");
  const [localPath, setLocalPath] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("");
  const [accessKey, setAccessKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [testResult, setTestResult] = useState<
    { kind: "ok" } | { kind: "err"; msg: string } | null
  >(null);

  useEffect(() => {
    if (data === undefined) return;
    setBackend(data.config.backend);
    setLocalPath(data.config.localPath);
    setEndpoint(data.config.s3.endpoint ?? "");
    setBucket(data.config.s3.bucket);
    setRegion(data.config.s3.region);
    // Don't seed credentials — backend never returns them.
    setAccessKey("");
    setSecretKey("");
  }, [data]);

  const buildPatch = (): StorageSettingsPatch => {
    const patch: StorageSettingsPatch = { backend, localPath };
    const s3: NonNullable<StorageSettingsPatch["s3"]> = {
      endpoint: endpoint.trim() === "" ? null : endpoint.trim(),
      bucket,
      region,
    };
    // Only include credential fields when the user actually typed something —
    // empty input means "don't touch".
    if (accessKey !== "") s3.accessKey = accessKey;
    if (secretKey !== "") s3.secretKey = secretKey;
    patch.s3 = s3;
    return patch;
  };

  const save = useMutation({
    mutationFn: () => api.storage.update(buildPatch()),
    onSuccess: () => {
      setTestResult(null);
      void qc.invalidateQueries({ queryKey: ["storage-settings"] });
    },
  });

  const test = useMutation({
    mutationFn: () => api.storage.test(buildPatch()),
    onSuccess: (res) => {
      setTestResult(res.ok ? { kind: "ok" } : { kind: "err", msg: res.error });
    },
    onError: (err) => setTestResult({ kind: "err", msg: (err as Error).message }),
  });

  if (isLoading || data === undefined) {
    return <p className="text-sm text-slate-500">Loading…</p>;
  }

  const envManaged = data.envManaged;
  const sourceLabel =
    data.config.source === "env"
      ? "Environment variable"
      : data.config.source === "file"
        ? "Config file"
        : "Default";

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">File storage</h2>
        <p className="text-sm text-slate-600">
          Where uploaded evidence PDFs and other binary assets are stored. Use
          the local filesystem for desktop/single-node setups, or an
          S3-compatible service (AWS S3, MinIO, Garage, Cloudflare R2, etc.)
          for shared deployments.
        </p>
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 text-sm">
          <dt className="text-slate-500">Current backend</dt>
          <dd className="font-mono">{data.config.backend}</dd>
          <dt className="text-slate-500">Source</dt>
          <dd>{sourceLabel}</dd>
        </dl>
        {envManaged ? (
          <p className="text-xs text-slate-500">
            Storage is set via env vars (FIELDBASE_STORAGE / S3_*) and cannot be
            changed from the UI. Edit the environment to reconfigure.
          </p>
        ) : null}
      </section>

      <fieldset disabled={envManaged} className="space-y-4 disabled:opacity-60">
        <div className="flex gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="storage-backend"
              value="local"
              checked={backend === "local"}
              onChange={() => setBackend("local")}
            />
            Local filesystem
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="storage-backend"
              value="s3"
              checked={backend === "s3"}
              onChange={() => setBackend("s3")}
            />
            S3-compatible
          </label>
        </div>

        {backend === "local" ? (
          <div className="space-y-1">
            <label className="text-sm font-medium text-slate-700">Local path</label>
            <input
              type="text"
              value={localPath}
              onChange={(e) => setLocalPath(e.target.value)}
              placeholder="./storage"
              className="w-full rounded border border-slate-300 px-2 py-1 text-sm font-mono"
            />
            <p className="text-xs text-slate-500">
              Relative paths are resolved against the backend's working directory.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div className="col-span-2 space-y-1">
              <label className="font-medium text-slate-700">Endpoint</label>
              <input
                type="url"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder="https://s3.amazonaws.com  or  http://minio.local:9000"
                className="w-full rounded border border-slate-300 px-2 py-1 font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-slate-700">Bucket</label>
              <input
                type="text"
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                className="w-full rounded border border-slate-300 px-2 py-1 font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-slate-700">Region</label>
              <input
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className="w-full rounded border border-slate-300 px-2 py-1 font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-slate-700">Access key</label>
              <input
                type="text"
                value={accessKey}
                onChange={(e) => setAccessKey(e.target.value)}
                placeholder={
                  data.config.s3.hasCredentials ? "•••••• (leave blank to keep)" : ""
                }
                autoComplete="off"
                className="w-full rounded border border-slate-300 px-2 py-1 font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-slate-700">Secret key</label>
              <input
                type="password"
                value={secretKey}
                onChange={(e) => setSecretKey(e.target.value)}
                placeholder={
                  data.config.s3.hasCredentials ? "•••••• (leave blank to keep)" : ""
                }
                autoComplete="off"
                className="w-full rounded border border-slate-300 px-2 py-1 font-mono"
              />
            </div>
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => test.mutate()}
            disabled={test.isPending || save.isPending}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50"
          >
            {test.isPending ? "Testing…" : "Test connection"}
          </button>
          <button
            type="button"
            onClick={() => save.mutate()}
            disabled={save.isPending || test.isPending}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>

        {testResult?.kind === "ok" ? (
          <p className="text-sm text-emerald-700">
            Connection OK — wrote and removed a probe object.
          </p>
        ) : null}
        {testResult?.kind === "err" ? (
          <p className="text-sm text-rose-700">Test failed: {testResult.msg}</p>
        ) : null}
        {save.error !== null && save.error !== undefined ? (
          <p className="text-sm text-rose-700">
            Save failed: {(save.error as Error).message}
          </p>
        ) : null}
        {save.isSuccess ? (
          <p className="text-sm text-emerald-700">Saved.</p>
        ) : null}
      </fieldset>
    </div>
  );
}
