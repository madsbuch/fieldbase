/**
 * Smoke test for the SetupPage component: renders without crashing and shows
 * the dialect toggle. We don't drive the full configure flow here — the
 * sidecar smoke test covers the network surface end-to-end.
 */
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect } from "vitest";
import { SetupPage } from "../pages/setup";
import type { SetupState } from "../api";

const state: SetupState = {
  kind: "unconfigured",
  configPath: "/tmp/fb.json",
  activeDialect: "sqlite",
};

function wrap(ui: React.ReactNode): React.ReactElement {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

describe("SetupPage", () => {
  it("renders both dialect tabs", () => {
    render(wrap(<SetupPage state={state} onConfigured={() => undefined} />));
    // Use role-scoped queries so the helper-text mentions don't collide.
    expect(screen.getByRole("button", { name: /SQLite/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /Postgres/ })).toBeDefined();
  });

  it("shows the config path the backend reported", () => {
    render(wrap(<SetupPage state={state} onConfigured={() => undefined} />));
    expect(screen.getByText(/\/tmp\/fb\.json/)).toBeDefined();
  });
});
