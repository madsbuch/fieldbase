/**
 * Fieldbase runs in two deployment shapes (web | desktop) and against two
 * database dialects (postgres | sqlite). The two are independent: a desktop
 * user can point at remote Postgres, a web admin can run on SQLite, etc.
 *
 * Capabilities depend only on the deployment shape. Dialect-specific
 * limitations (e.g. pgvector vs sqlite-vec) are handled by the DB layer
 * directly rather than gated here, so the user always gets a vector search,
 * just with different backends.
 */

export type Deployment = "web" | "desktop";
export type Dialect = "postgres" | "sqlite";

export interface RuntimeMode {
  readonly deployment: Deployment;
}

export interface Capabilities {
  /** Multi-user auth via JWT/OAuth. False on desktop (single local user). */
  readonly multiUser: boolean;
  /** Server-side OAuth flow for external MCP clients. */
  readonly oauth: boolean;
  /** Expose MCP over HTTP (remote agents). False on desktop. */
  readonly remoteMcp: boolean;
  /** Expose MCP locally over stdio. True on desktop, false on web. */
  readonly localMcp: boolean;
  /** Native vector search (pgvector / sqlite-vec / JS fallback). Always on. */
  readonly vectorSearch: boolean;
  /** S3-compatible blob storage. Web only — desktop uses local FS. */
  readonly s3Storage: boolean;
  /** Render arbitrary URLs to PDF via headless Chromium. */
  readonly urlToPdf: boolean;
  /** Background workers for long-running jobs (PDF ingestion, embedding). */
  readonly backgroundJobs: boolean;
  /** Server-Sent Events / WebSockets for live agentic loops. */
  readonly liveAgentStream: boolean;
}

export function resolveCapabilities(mode: RuntimeMode): Capabilities {
  const isServer = mode.deployment === "web";
  return {
    multiUser: isServer,
    oauth: isServer,
    remoteMcp: isServer,
    localMcp: !isServer,
    vectorSearch: true,
    s3Storage: isServer,
    urlToPdf: isServer,
    backgroundJobs: true,
    liveAgentStream: true,
  };
}

/**
 * `Env` is a structural read-only env-vars bag rather than `NodeJS.ProcessEnv`
 * so this module stays usable in both Node-shaped (Bun) and browser contexts.
 * Callers in the browser pass an empty object; the backend passes `process.env`.
 */
export type Env = Readonly<Record<string, string | undefined>>;

export function modeFromEnv(env: Env): RuntimeMode {
  const deployment = env["FIELDBASE_DEPLOYMENT"] === "desktop" ? "desktop" : "web";
  return { deployment };
}

export class CapabilityDisabledError extends Error {
  readonly capability: keyof Capabilities;
  readonly mode: RuntimeMode;
  constructor(capability: keyof Capabilities, mode: RuntimeMode) {
    super(`Capability "${capability}" is not available in ${mode.deployment} mode`);
    this.name = "CapabilityDisabledError";
    this.capability = capability;
    this.mode = mode;
  }
}

export function requireCapability(
  caps: Capabilities,
  capability: keyof Capabilities,
  mode: RuntimeMode
): void {
  if (!caps[capability]) throw new CapabilityDisabledError(capability, mode);
}
