import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, Outlet } from "react-router";
import { api } from "../../api";

export function DashboardLayout() {
  const { data: caps } = useQuery({ queryKey: ["caps"], queryFn: api.capabilities });
  const { data: setup } = useQuery({ queryKey: ["setup-status"], queryFn: api.setup.status });
  const migrationsPending = setup?.needsMigrations === true;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-200 bg-white px-6 py-3 flex items-center gap-6">
        <span className="font-semibold tracking-tight">Fieldbase</span>
        <nav className="flex gap-4 text-sm">
          {tabs.map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.end}
              className={({ isActive }) =>
                isActive ? "font-medium text-slate-900" : "text-slate-500 hover:text-slate-900"
              }
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
        <span className="ml-auto text-xs text-slate-400">
          {caps?.mode.deployment}
          {setup?.database === undefined ? null : `+${setup.database.dialect}`}
        </span>
      </header>
      {migrationsPending ? (
        <div className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-sm text-amber-900 flex items-center gap-3">
          <span>This database has pending migrations — most pages won't work until they're applied.</span>
          <Link
            to="/dashboard/settings/migrations"
            className="ml-auto rounded bg-amber-900 px-2 py-1 text-xs text-white hover:bg-amber-800"
          >
            Open migrations
          </Link>
        </div>
      ) : null}
      <main className="flex-1 p-6">
        <Outlet />
      </main>
    </div>
  );
}

const tabs = [
  { to: "/dashboard/chat", label: "Chat", end: false },
  { to: "/dashboard", label: "Inbox", end: true },
  { to: "/dashboard/data", label: "Data", end: false },
  { to: "/dashboard/views", label: "Views", end: false },
  { to: "/dashboard/evidence", label: "Evidence", end: false },
  { to: "/dashboard/codebook", label: "Codebook", end: false },
  { to: "/dashboard/quality", label: "Quality", end: false },
  { to: "/dashboard/agentic-loop", label: "Agents", end: false },
  { to: "/dashboard/settings", label: "Settings", end: false },
];
