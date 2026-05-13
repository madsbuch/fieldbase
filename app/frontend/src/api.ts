/**
 * Typed-enough fetch wrapper. The full Eden Treaty client would import the
 * Elysia app type and give us inferred types; for now a thin fetcher keeps
 * the page port unblocked.
 *
 * Base-URL selection rules:
 *   - In the Tauri webview (we detect `window.__TAURI_INTERNALS__`), the SPA
 *     is loaded from Vite at :5173 but Vite's `/api` proxy can't see the
 *     sidecar (different port, restart-only env propagation). Talk to the
 *     sidecar directly at the well-known port set in src-tauri/src/lib.rs.
 *   - In every other context (web dev, web prod), use same-origin and let
 *     either Vite's proxy or the bundled SPA handler do the routing.
 *
 * `VITE_API_URL` overrides this for unusual setups (e.g. talking to a remote
 * dev backend from your laptop).
 */
import type { Capabilities, RuntimeMode } from "@fieldbase/shared/capabilities";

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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(base + path, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }
  return (await res.json()) as T;
}

export interface SetupState {
  kind: "unconfigured" | "configured-error" | "configured";
  configPath: string;
  activeDialect?: "postgres" | "sqlite";
  database?: { dialect: "postgres" | "sqlite"; url: string; source: "env" | "file" };
  error?: string;
  needsMigrations?: boolean | "unknown";
}

export interface SchemaColumn {
  column_name: string;
  data_type: string;
  is_nullable: boolean;
  default_value: string | null;
  is_primary_key: boolean;
}

export type SchemaByTable = Record<string, SchemaColumn[]>;

export interface CodebookColumn {
  name: string;
  type: string;
  comment: string | null;
}

export interface CodebookTable {
  table: string;
  tableComment: string | null;
  columns: CodebookColumn[];
}

export interface FullCodebook {
  schemaComment: string | null;
  tables: CodebookTable[];
}

export interface StorageSettingsState {
  config: {
    backend: "local" | "s3";
    localPath: string;
    s3: {
      endpoint: string | null;
      bucket: string;
      region: string;
      hasCredentials: boolean;
    };
    source: "env" | "file" | "default";
  };
  envManaged: boolean;
}

export interface StorageSettingsPatch {
  backend?: "local" | "s3";
  localPath?: string;
  s3?: {
    endpoint?: string | null;
    accessKey?: string | null;
    secretKey?: string | null;
    bucket?: string;
    region?: string;
  };
}

export interface MigrationStatus {
  dialect: "postgres" | "sqlite";
  migrationsDir: string;
  dirExists: boolean;
  appliedCount: number;
  pendingFiles: string[];
  appliedFiles: string[];
}

export interface ChangeRequestListItem {
  id: number;
  createdAt: string;
  payload: unknown;
  proposedByProfileId: number | null;
  acceptedByProfileId: number | null;
  comment: string | null;
  status: string;
  rowId: number | null;
  table: string | null;
  proposedByKind: "human" | "agent";
  proposedByName: string | null;
}

export interface ChangeRequestEvidenceLink {
  id: number;
  changeRequestId: number;
  evidenceId: number;
  comment: string | null;
  fieldJustifications: Record<string, string> | null;
  createdAt: string;
  title: string;
  url: string | null;
}

export interface EvidenceItem {
  id: number;
  title: string;
  url: string | null;
  createdAt: string;
  source: string;
  sourceMetadata: Record<string, unknown> | null;
  pdfStoragePath: string | null;
  pdfStatus: string;
  pdfError: string | null;
  contentHash: string | null;
  embeddingStatus: string;
}

export interface EntityMeta {
  tableName: string;
  schemaName: string;
  displayColumn: string;
}

export interface Gate {
  id: number;
  createdAt: string;
  description: string;
  tables: string[] | null;
}

export interface GateResult {
  id: number;
  changeRequestId: number;
  gateId: number;
  status: "passed" | "failed" | "not_applicable";
  explanation: string;
  createdAt: string;
  gateDescription?: string;
}

export interface EvidenceChunk {
  id: number;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  pageNumbers: number[] | null;
  createdAt: string;
}

export interface EvidenceChangeRequest {
  linkId: number;
  comment: string | null;
  linkedAt: string;
  id: number;
  status: string;
  createdAt: string;
  payload: unknown;
  table: string | null;
}

export interface ProposedChange {
  action: "CREATE" | "UPDATE";
  table: string;
  comment: string;
  fields: Array<{ fieldName: string; value: string | number }>;
  rowId?: number;
}

export interface ForeignKeyRow {
  column_name: string;
  foreign_table_name: string;
  foreign_column_name: string;
}

export type SchemaRelationsMap = Record<string, ForeignKeyRow[]>;

export const api = {
  capabilities: () => request<{ mode: RuntimeMode; capabilities: Capabilities }>("/api/capabilities"),
  setup: {
    status: () => request<SetupState>("/api/setup"),
    test: (connectionString: string) =>
      request<{ ok: boolean; dialect?: "postgres" | "sqlite"; error?: string }>(
        "/api/setup/test",
        { method: "POST", body: JSON.stringify({ connectionString }) }
      ),
    configure: (connectionString: string) =>
      request<{ ok: true; dialect: "postgres" | "sqlite"; configPath: string; restartRequired: boolean }>(
        "/api/setup/configure",
        { method: "POST", body: JSON.stringify({ connectionString }) }
      ),
  },
  migrations: {
    status: () =>
      request<MigrationStatus | { error: string; state: "not-ready" }>("/api/migrations/status"),
    run: () =>
      request<{
        appliedNow: string[];
        drizzleMigrationsHashes: string[];
        schemaTables: string[];
      }>("/api/migrations/run", { method: "POST" }),
  },
  data: {
    list: (table: string, params: Record<string, string> = {}) => {
      const q = new URLSearchParams(params);
      return request<{ data: Record<string, unknown>[]; totalCount: number }>(
        `/api/data/${encodeURIComponent(table)}?${q}`
      );
    },
    get: (table: string, id: number) =>
      request<Record<string, unknown>>(`/api/data/${encodeURIComponent(table)}/${id}`),
    delete: (table: string, id: number) =>
      request(`/api/data/${encodeURIComponent(table)}/${id}`, { method: "DELETE" }),
  },
  changeRequests: {
    list: (status?: string) =>
      request<ChangeRequestListItem[]>(
        `/api/change-requests${status === undefined ? "" : `?status=${status}`}`
      ),
    get: (id: number) => request<Record<string, unknown>>(`/api/change-requests/${id}`),
    create: (payload: unknown, comment?: string) =>
      request<{ id: number }>("/api/change-requests", {
        method: "POST",
        body: JSON.stringify({ payload, comment }),
      }),
    update: (id: number, payload: unknown) =>
      request(`/api/change-requests/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ payload }),
      }),
    approve: (id: number) =>
      request(`/api/change-requests/${id}/approve`, { method: "POST" }),
    reject: (id: number, reason?: string) =>
      request(`/api/change-requests/${id}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      }),
    evidence: (id: number) =>
      request<ChangeRequestEvidenceLink[]>(
        `/api/change-requests/${id}/evidence`
      ),
    linkEvidence: (id: number, evidenceId: number) =>
      request(`/api/change-requests/${id}/evidence`, {
        method: "POST",
        body: JSON.stringify({ evidence_id: evidenceId }),
      }),
    unlinkEvidence: (id: number, linkId: number) =>
      request(`/api/change-requests/${id}/evidence/${linkId}`, {
        method: "DELETE",
      }),
  },
  entityMeta: {
    list: () => request<EntityMeta[]>("/api/entity-meta"),
  },
  options: {
    list: (table: string, q: string = "", limit: number = 20) => {
      const params = new URLSearchParams();
      if (q !== "") params.set("q", q);
      params.set("limit", String(limit));
      return request<Array<{ id: number; display: string | null }>>(
        `/api/options/${encodeURIComponent(table)}?${params}`
      );
    },
  },
  codebook: {
    get: () => request<FullCodebook>("/api/codebook"),
    setSchemaComment: (comment: string | null) =>
      request("/api/codebook/schema", {
        method: "PUT",
        body: JSON.stringify({ comment }),
      }),
    setTableComment: (table: string, comment: string | null) =>
      request(`/api/codebook/table/${encodeURIComponent(table)}`, {
        method: "PUT",
        body: JSON.stringify({ comment }),
      }),
    setColumnComment: (table: string, column: string, comment: string | null) =>
      request(
        `/api/codebook/column/${encodeURIComponent(table)}/${encodeURIComponent(column)}`,
        { method: "PUT", body: JSON.stringify({ comment }) }
      ),
  },
  schema: {
    get: () => request<SchemaByTable>("/api/schema"),
    relations: () => request<SchemaRelationsMap>("/api/schema/relations"),
    createTable: (name: string) =>
      request("/api/schema", { method: "POST", body: JSON.stringify({ name }) }),
    dropTable: (table: string) =>
      request(`/api/schema/${encodeURIComponent(table)}`, { method: "DELETE" }),
    addColumn: (table: string, name: string, type: string) =>
      request(`/api/schema/${encodeURIComponent(table)}/columns`, {
        method: "POST",
        body: JSON.stringify({ name, type }),
      }),
    dropColumn: (table: string, column: string) =>
      request(
        `/api/schema/${encodeURIComponent(table)}/columns/${encodeURIComponent(column)}`,
        { method: "DELETE" }
      ),
  },
  evidence: {
    list: (search?: string) => {
      const qs = search === undefined || search === "" ? "" : `?search=${encodeURIComponent(search)}`;
      return request<EvidenceItem[]>(`/api/evidence${qs}`);
    },
    get: (id: number) => request<EvidenceItem>(`/api/evidence/${id}`),
    create: (input: { title: string; url?: string; source?: string }) =>
      request<EvidenceItem>("/api/evidence", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    update: (id: number, patch: { title?: string; url?: string | null }) =>
      request<EvidenceItem>(`/api/evidence/${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    remove: (id: number) =>
      request(`/api/evidence/${id}`, { method: "DELETE" }),
    chunks: (id: number) =>
      request<EvidenceChunk[]>(`/api/evidence/${id}/chunks`),
    changeRequests: (id: number) =>
      request<EvidenceChangeRequest[]>(`/api/evidence/${id}/change-requests`),
    pdfUrl: (id: number) => `${base}/api/evidence/${id}/pdf`,
    uploadPdf: async (id: number, file: File) => {
      const arrayBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i] as number);
      }
      const pdfBase64 = btoa(binary);
      return request<{ status: string; storagePath: string }>(
        `/api/evidence/${id}/upload-pdf`,
        { method: "POST", body: JSON.stringify({ pdfBase64 }) }
      );
    },
    renderPdf: (id: number) =>
      request<{ status: string }>(`/api/evidence/${id}/render-pdf`, {
        method: "POST",
      }),
    reindex: (id: number) =>
      request<{ status: string }>(`/api/evidence/${id}/reindex`, {
        method: "POST",
      }),
    proposeTitle: (id: number) =>
      request<{ title: string | null }>(`/api/evidence/${id}/propose-title`, {
        method: "POST",
      }),
    proposeChanges: (id: number) =>
      request<{ changes: ProposedChange[] }>(
        `/api/evidence/${id}/propose-changes`,
        { method: "POST" }
      ),
    search: (query: string, k?: number) =>
      request<Array<Record<string, unknown>>>(`/api/evidence/search`, {
        method: "POST",
        body: JSON.stringify({ query, k }),
      }),
  },
  views: {
    list: () => request<Array<{ name: string }>>("/api/views"),
    create: (name: string, sqlText: string) =>
      request("/api/views", { method: "POST", body: JSON.stringify({ name, sql: sqlText }) }),
    drop: (name: string) =>
      request(`/api/views/${encodeURIComponent(name)}`, { method: "DELETE" }),
  },
  quality: {
    stats: () =>
      request<{ total: number; passing: number; failing: number; unchecked: number }>(
        "/api/quality-assessments/stats"
      ),
    list: () => request<Array<Record<string, unknown>>>("/api/quality-assessments"),
    get: (id: number) =>
      request<Record<string, unknown>>(`/api/quality-assessments/${id}`),
    messages: (id: number) =>
      request<Array<Record<string, unknown>>>(`/api/quality-assessments/${id}/messages`),
  },
  gates: {
    list: () => request<Gate[]>("/api/gates"),
    create: (description: string, tables: string[] | null) =>
      request("/api/gates", { method: "POST", body: JSON.stringify({ description, tables }) }),
    update: (id: number, description: string, tables: string[] | null) =>
      request(`/api/gates/${id}`, { method: "PUT", body: JSON.stringify({ description, tables }) }),
    remove: (id: number) => request(`/api/gates/${id}`, { method: "DELETE" }),
    runs: (limit?: number) =>
      request<Array<Record<string, unknown>>>(
        `/api/gates/runs${limit === undefined ? "" : `?limit=${limit}`}`
      ),
    resultsForCR: (crId: number) =>
      request<GateResult[]>(`/api/gates/results/${crId}`),
  },
  codingRules: {
    list: () => request<Array<Record<string, unknown>>>("/api/coding-rules"),
    get: (id: number) =>
      request<Record<string, unknown>>(`/api/coding-rules/${id}`),
    create: (description: string) =>
      request("/api/coding-rules", { method: "POST", body: JSON.stringify({ description }) }),
    update: (id: number, description: string) =>
      request(`/api/coding-rules/${id}`, {
        method: "PUT",
        body: JSON.stringify({ description }),
      }),
    remove: (id: number) => request(`/api/coding-rules/${id}`, { method: "DELETE" }),
    violations: (id: number) =>
      request<Array<Record<string, unknown>>>(`/api/coding-rules/${id}/violations`),
  },
  entity: {
    changeRequests: (table: string, id: number) =>
      request<Array<Record<string, unknown>>>(
        `/api/data/${encodeURIComponent(table)}/${id}/change-requests`
      ),
    evidence: (table: string, id: number) =>
      request<Array<Record<string, unknown>>>(
        `/api/data/${encodeURIComponent(table)}/${id}/evidence`
      ),
  },
  users: {
    me: () => request<Record<string, unknown> | null>("/api/users/me"),
    list: () => request<Array<Record<string, unknown>>>("/api/users"),
    setRole: (id: number, role: "admin" | "collaborator") =>
      request(`/api/users/${id}/role`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      }),
    remove: (id: number) => request(`/api/users/${id}`, { method: "DELETE" }),
  },
  storage: {
    get: () => request<StorageSettingsState>("/api/storage"),
    update: (patch: StorageSettingsPatch) =>
      request<StorageSettingsState>("/api/storage", {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    test: (patch: StorageSettingsPatch) =>
      request<{ ok: true } | { ok: false; error: string }>("/api/storage/test", {
        method: "POST",
        body: JSON.stringify(patch),
      }),
  },
  mcpTokens: {
    list: () => request<Array<Record<string, unknown>>>("/api/mcp-tokens"),
    create: (name: string) =>
      request<{ token: string; record: Record<string, unknown> }>("/api/mcp-tokens", {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    revoke: (id: number) => request(`/api/mcp-tokens/${id}`, { method: "DELETE" }),
  },
  tokenProviders: {
    kinds: () => request<ProviderKindMeta[]>("/api/token-providers/kinds"),
    list: () => request<TokenProvider[]>("/api/token-providers"),
    get: (id: number) => request<TokenProvider>(`/api/token-providers/${id}`),
    create: (input: {
      name: string;
      kind: string;
      config: Record<string, unknown>;
      defaultModel?: string | null;
      enabled?: boolean;
      isDefault?: boolean;
    }) =>
      request<TokenProvider>("/api/token-providers", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    update: (
      id: number,
      patch: {
        name?: string;
        config?: Record<string, unknown>;
        defaultModel?: string | null;
        enabled?: boolean;
        isDefault?: boolean;
      },
    ) =>
      request<TokenProvider>(`/api/token-providers/${id}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    remove: (id: number) =>
      request<{ success: true }>(`/api/token-providers/${id}`, { method: "DELETE" }),
    test: (input: { kind: string; config: Record<string, unknown>; existingId?: number }) =>
      request<{ ok: boolean; error?: string }>("/api/token-providers/test", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    usage: (id: number) => request<{ loops: number }>(`/api/token-providers/${id}/usage`),
    models: (id: number) =>
      request<{ source: "live" | "static"; models: ProviderModel[]; error?: string }>(
        `/api/token-providers/${id}/models`,
      ),
    discoverModels: (input: {
      kind: string;
      config: Record<string, unknown>;
      existingId?: number;
    }) =>
      request<{ source: "live" | "static"; models: ProviderModel[]; error?: string }>(
        "/api/token-providers/discover-models",
        { method: "POST", body: JSON.stringify(input) },
      ),
  },
  chat: {
    tools: () =>
      request<{ tools: Array<{ name: string; description: string }> }>("/api/chat/tools"),
    listSessions: () => request<ChatSession[]>("/api/chat/sessions"),
    getSession: (id: number) => request<ChatSession>(`/api/chat/sessions/${id}`),
    createSession: (body: { model?: string | null; tokenProviderId?: number | null; title?: string | null } = {}) =>
      request<ChatSession>("/api/chat/sessions", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    listMessages: (id: number) =>
      request<ChatStoredMessage[]>(`/api/chat/sessions/${id}/messages`),
    /** Update session metadata. `model` is intentionally NOT patchable — it's
     *  owned by the token provider and frozen on first turn. The provider
     *  itself can only be swapped before any messages exist. */
    update: (
      id: number,
      patch: { title?: string; tokenProviderId?: number | null },
    ) =>
      request<{ ok: true }>(`/api/chat/sessions/${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    remove: (id: number) =>
      request<{ ok: true }>(`/api/chat/sessions/${id}`, { method: "DELETE" }),
    /**
     * Stream a new user turn into a session. Returns the raw `Response` —
     * pages call `consumeNdjson` to iterate the line-delimited ChatEvents.
     */
    streamTurn: (id: number, body: { message: string; maxSteps?: number }, signal?: AbortSignal) =>
      fetch(`${base}/api/chat/sessions/${id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      }),
  },
  agenticLoops: {
    list: () => request<AgenticLoopListItem[]>("/api/agentic-loops"),
    availableTools: () =>
      request<{ tools: Array<{ name: string; description: string; mutation: boolean }> }>(
        "/api/agentic-loops/available-tools",
      ),
    get: (id: number) => request<AgenticLoop>(`/api/agentic-loops/${id}`),
    create: (body: {
      name: string;
      description?: string | null;
      systemMessage: string;
      userMessage: string;
      model: string;
      tokenProviderId?: number | null;
      allowedTools: string[];
      maxIterations?: number;
    }) =>
      request<AgenticLoop>("/api/agentic-loops", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    update: (
      id: number,
      patch: Partial<{
        name: string;
        description: string | null;
        systemMessage: string;
        userMessage: string;
        model: string;
        tokenProviderId: number | null;
        allowedTools: string[];
        maxIterations: number;
      }>,
    ) =>
      request<AgenticLoop>(`/api/agentic-loops/${id}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      }),
    remove: (id: number) =>
      request<{ success: true }>(`/api/agentic-loops/${id}`, { method: "DELETE" }),
    runs: (loopId: number) => request<AgenticLoopRun[]>(`/api/agentic-loops/${loopId}/runs`),
    startRun: (loopId: number, continuous: boolean) =>
      request<AgenticLoopRun>(`/api/agentic-loops/${loopId}/runs`, {
        method: "POST",
        body: JSON.stringify({ continuous }),
      }),
    run: (runId: number) => request<AgenticLoopRun>(`/api/agentic-loop-runs/${runId}`),
    runMessages: (runId: number) =>
      request<AgenticLoopMessage[]>(`/api/agentic-loop-runs/${runId}/messages`),
    stopRun: (runId: number) =>
      request<{ success: true }>(`/api/agentic-loop-runs/${runId}/stop`, { method: "POST" }),
  },
};

// ── Chat ────────────────────────────────────────────────────────────────────

export interface ChatToolCall {
  id: string;
  function: { name: string; arguments: string };
}

export interface ChatSession {
  id: number;
  title: string;
  model: string;
  tokenProviderId: number | null;
  initiatedByUserId: string | null;
  initiatedByEmail: string | null;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string;
}

export interface ChatStoredMessage {
  id: number;
  chatSessionId: number;
  role: "user" | "assistant" | "tool" | "system";
  content: string | null;
  toolCalls: ChatToolCall[] | null;
  toolCallId: string | null;
  name: string | null;
  createdAt: string;
}

export type ChatEvent =
  | { type: "ready"; sessionId: number; model: string; provider: string }
  | { type: "user_message"; message: ChatStoredMessage }
  | { type: "step_start"; step: number }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call_delta"; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: "assistant_message"; message: ChatStoredMessage }
  | { type: "tool_message"; message: ChatStoredMessage }
  | {
      type: "done";
      finishReason: "stop" | "max_steps" | "error";
      error?: string;
      usage: { promptTokens: number; completionTokens: number; totalTokens: number };
    };

/** Iterate the NDJSON body of a streamed chat response as ChatEvents. */
export async function* consumeChatStream(response: Response): AsyncGenerator<ChatEvent> {
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`${response.status} ${response.statusText}: ${text}`);
  }
  const body = response.body;
  if (body === null) throw new Error("Response has no body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (line !== "") {
        try {
          yield JSON.parse(line) as ChatEvent;
        } catch {
          // Skip malformed line — provider may have written partial.
        }
      }
      idx = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer !== "") {
    try {
      yield JSON.parse(buffer) as ChatEvent;
    } catch {
      // ignore
    }
  }
}

// ── Provider + agentic-loop types ───────────────────────────────────────────

export interface ProviderConfigField {
  key: string;
  label: string;
  type: "string" | "password" | "select";
  required: boolean;
  placeholder?: string;
  description?: string;
  options?: string[];
}

export interface ProviderModel {
  id: string;
  label: string;
  kind: "chat" | "embedding";
  contextWindow?: number;
}

export interface ProviderKindMeta {
  kind: string;
  label: string;
  description: string;
  fields: ProviderConfigField[];
  models: ProviderModel[];
  supportsEmbeddings: boolean;
  supportsTools: boolean;
}

export interface TokenProvider {
  id: number;
  name: string;
  kind: string;
  kindLabel: string;
  enabled: boolean;
  isDefault: boolean;
  defaultModel: string | null;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AgenticLoop {
  id: number;
  name: string;
  description: string | null;
  systemMessage: string;
  userMessage: string;
  model: string;
  tokenProviderId: number | null;
  allowedTools: string[];
  maxIterations: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgenticLoopListItem extends AgenticLoop {
  activeRuns: number;
  continuousActive: boolean;
}

export interface AgenticLoopRun {
  id: number;
  agenticLoopId: number;
  initiatedByUserId: string | null;
  initiatedByEmail: string | null;
  status: "running" | "completed" | "stopped" | "error";
  stopReason: string | null;
  iterations: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  error: string | null;
  cancelRequested: boolean;
  autoContinue: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface AgenticLoopMessage {
  id: number;
  agenticLoopRunId: number;
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  toolCalls: unknown;
  toolCallId: string | null;
  name: string | null;
  createdAt: string;
}
