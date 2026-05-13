/**
 * Root component. Checks the backend's setup state on boot and routes the
 * user accordingly:
 *
 *   unconfigured / configured-error → SetupPage
 *   configured                      → main dashboard (with a non-blocking
 *                                     banner when migrations are pending)
 */
import { useQuery } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router";
import { api } from "./api";
import { SetupPage } from "./pages/setup";
import { MigrationsPage } from "./pages/migrations";
import { DashboardLayout } from "./pages/dashboard/_layout";
import { ChatPage } from "./pages/dashboard/chat";
import { InboxPage } from "./pages/dashboard/inbox";
import { DataPage } from "./pages/dashboard/data";
import { ViewsPage } from "./pages/dashboard/views";
import { EvidencePage } from "./pages/dashboard/evidence";
import { CodebookPage } from "./pages/dashboard/codebook";
import { QualityPage } from "./pages/dashboard/quality";
import { SettingsPage } from "./pages/dashboard/settings";
import { ChangeRequestDetailPage } from "./pages/dashboard/change-request-detail";
import { ChangeRequestNewPage } from "./pages/dashboard/change-request-new";
import { CodingRuleDetailPage } from "./pages/dashboard/coding-rule-detail";
import { EntityDetailPage } from "./pages/dashboard/entity-detail";
import { EvidenceAddPage } from "./pages/dashboard/evidence-add";
import { EvidenceDetailPage } from "./pages/dashboard/evidence-detail";
import { AgenticLoopListPage } from "./pages/dashboard/agentic-loop";
import { AgenticLoopNewPage } from "./pages/dashboard/agentic-loop/new";
import { AgenticLoopDetailPage } from "./pages/dashboard/agentic-loop/detail";
import { AgenticLoopRunDetailPage } from "./pages/dashboard/agentic-loop/run-detail";

export function App() {
  const { data: setup, isLoading, error, refetch } = useQuery({
    queryKey: ["setup-status"],
    queryFn: api.setup.status,
    refetchOnWindowFocus: true,
    // Retry while the sidecar boots — Tauri spawns it in parallel with the
    // webview so the first poll can race the bind() call. ~5s total.
    retry: 5,
    retryDelay: 800,
  });

  if (isLoading) return <FullScreen>Loading…</FullScreen>;
  if (setup === undefined) {
    return <BackendUnreachable error={error} onRetry={() => void refetch()} />;
  }

  if (setup.kind !== "configured") {
    return <SetupPage state={setup} onConfigured={() => void refetch()} />;
  }

  // Pending migrations used to force a full-screen redirect, which trapped the
  // user — they couldn't reach Settings → Database to switch projects when the
  // current DB was stale. Now the dashboard renders normally and a banner in
  // DashboardLayout surfaces the migration prompt non-blockingly.
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<DashboardLayout />}>
          <Route index element={<InboxPage />} />
          <Route path="chat" element={<ChatPage />} />
          <Route path="data" element={<DataPage />} />
          <Route path="views" element={<ViewsPage />} />
          <Route path="evidence" element={<EvidencePage />} />
          <Route path="evidence/add" element={<EvidenceAddPage />} />
          <Route path="evidence/:id" element={<EvidenceDetailPage />} />
          <Route path="codebook" element={<CodebookPage />} />
          <Route path="quality" element={<QualityPage />} />
          <Route path="migrations" element={<MigrationsPage />} />
          <Route path="change-request/new" element={<ChangeRequestNewPage />} />
          <Route path="change-request/:id" element={<ChangeRequestDetailPage />} />
          <Route path="coding-rule/:id" element={<CodingRuleDetailPage />} />
          <Route path="entity/:table/:id" element={<EntityDetailPage />} />
          <Route path="agentic-loop" element={<AgenticLoopListPage />} />
          <Route path="agentic-loop/new" element={<AgenticLoopNewPage />} />
          <Route path="agentic-loop/run/:runId" element={<AgenticLoopRunDetailPage />} />
          <Route path="agentic-loop/:id" element={<AgenticLoopDetailPage />} />
          <Route path="settings/*" element={<SettingsPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

function FullScreen({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
      {children}
    </div>
  );
}

/**
 * Shown when the setup-status fetch fails outright. Surfaces the actual error
 * (most commonly a port mismatch in Tauri dev or a stopped backend in web dev)
 * so the user doesn't have to crack open devtools to diagnose.
 */
function BackendUnreachable({
  error,
  onRetry,
}: {
  error: Error | null;
  onRetry: () => void;
}) {
  const message = error === null ? "Unknown error" : error.message;
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-xl rounded-lg border border-slate-200 bg-white p-6 shadow-sm space-y-4">
        <h1 className="text-xl font-semibold">Could not reach the backend</h1>
        <p className="text-sm text-slate-600">
          The frontend couldn't load <code className="font-mono text-xs">/api/setup</code>.
          Check that the Fieldbase backend is running and reachable.
        </p>
        <pre className="bg-slate-50 rounded border border-slate-200 p-3 font-mono text-xs whitespace-pre-wrap break-all">
          {message}
        </pre>
        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer">Common fixes</summary>
          <ul className="list-disc list-inside mt-2 space-y-1">
            <li>
              Tauri dev: the sidecar binds to <code className="font-mono">127.0.0.1:33125</code>{" "}
              and Vite proxies <code className="font-mono">/api</code> there via{" "}
              <code className="font-mono">VITE_API_URL</code>. Restart{" "}
              <code className="font-mono">bun run tauri:dev</code> so the env var is set.
            </li>
            <li>
              Web dev: start the backend with{" "}
              <code className="font-mono">cd backend && bun run dev</code> on port 3000.
            </li>
            <li>
              Production: ensure the backend container is up and the SPA is being
              served from the same origin.
            </li>
          </ul>
        </details>
        <button
          onClick={onRetry}
          className="rounded bg-slate-900 text-white px-3 py-1.5 text-sm"
        >
          Retry
        </button>
      </div>
    </div>
  );
}
