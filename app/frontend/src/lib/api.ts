/**
 * apiFetch helper that mirrors the data-platform call signature so ported
 * components don't need to be rewritten. Routes through the same base URL
 * resolution as the typed `api` client.
 */

const TAURI_SIDECAR_PORT = 33125;

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
  }
}

function resolveBase(): string {
  const override = (import.meta as { env?: Record<string, string | undefined> }).env?.[
    "VITE_API_URL"
  ];
  if (typeof override === "string" && override !== "") return override;
  if (typeof window !== "undefined") {
    const isTauri = "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
    if (isTauri) return `http://localhost:${TAURI_SIDECAR_PORT}`;
  }
  return "";
}

const base = resolveBase();

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((options.headers as Record<string, string>) ?? {}),
  };
  const res = await fetch(base + path, { ...options, headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new ApiError(`${res.status} ${res.statusText}: ${body}`, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
