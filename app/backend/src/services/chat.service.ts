/**
 * Workbench chat — free-form, tool-calling agent driven from the leftmost nav.
 *
 * Persistence model: each chat is a `ChatSessions` row with one `ChatMessages`
 * row per turn (user, assistant, tool). Sending a message means:
 *   1. Insert the user message into `ChatMessages`.
 *   2. Load the full transcript from DB.
 *   3. Stream the assistant turn through the LlmClient (token deltas + tool
 *      calls) — when a tool call lands, dispatch it and insert its result as a
 *      `role=tool` message; loop until the model produces plain text.
 *   4. Insert each finalized assistant message + tool result as they happen
 *      so a refresh mid-stream loses no work.
 *
 * Streaming is provider-agnostic. Providers that implement `LlmClient.chatStream`
 * (OpenAI / OpenRouter / Kimi / Together / Groq / LM Studio — anything talking
 * the OpenAI Chat Completions wire) get true token streaming; everything else
 * (Bedrock today, future direct-Anthropic) silently falls back to `chat()` and
 * a single message_complete event.
 *
 * Toolset is read-mostly:
 *   - read DB (`execute_sql_query` is SELECT-gated), codebook, schema
 *   - read change-requests (`list_change_requests`, `get_change_request`)
 *   - manage saved views (`create_view`, `drop_view`, `list_views`)
 *   - read evidence
 * No data mutation, no CR proposals.
 */
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import {
  changeRequests,
  chatMessages,
  chatSessions,
  evidenceCatalog,
} from "../db/schema.ts";
import {
  loadDefaultProvider,
  loadProvider,
  resolveClientById,
} from "../providers/index.ts";
import type {
  ChatMessage,
  ChatResponse,
  ChatStreamEvent,
  ChatTool,
  ChatToolCall,
} from "../providers/index.ts";
import {
  getTableColumns,
  getTableForeignKeys,
  listWorkspaceTables,
} from "../db/introspect.ts";
import { execRaw } from "../db/raw.ts";
import { getFullCodebook } from "./codebook.service.ts";
import { getFullSchema } from "./schema.service.ts";
import { createView, dropView, listViews } from "./view.service.ts";

// ── Tools ───────────────────────────────────────────────────────────────────

interface ChatToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly handler: (args: Record<string, unknown>) => Promise<string>;
}

const TOOLS: ChatToolDef[] = [
  {
    name: "list_tables",
    description: "List all user-data tables in the workspace.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: async () => JSON.stringify(await listWorkspaceTables()),
  },
  {
    name: "describe_table",
    description: "Columns + foreign keys for one workspace table.",
    parameters: {
      type: "object",
      properties: { table: { type: "string", description: "Workspace table name (case-sensitive)." } },
      required: ["table"],
    },
    handler: async (args) => {
      const table = typeof args["table"] === "string" ? args["table"] : "";
      if (table === "") throw new Error("table is required");
      const [cols, fks] = await Promise.all([
        getTableColumns(table),
        getTableForeignKeys(table),
      ]);
      return JSON.stringify({ table, columns: cols, foreignKeys: fks });
    },
  },
  {
    name: "get_schema_info",
    description: "Full schema info for every workspace table.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: async () => JSON.stringify(await getFullSchema()),
  },
  {
    name: "get_codebook",
    description: "Human-readable comments for every table and column.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: async () => JSON.stringify(await getFullCodebook()),
  },
  {
    name: "execute_sql_query",
    description:
      "Run a read-only SELECT against the workspace data. SELECT / WITH … SELECT only; returns up to 200 rows.",
    parameters: {
      type: "object",
      properties: { sql: { type: "string", description: "A single SELECT or WITH … SELECT statement." } },
      required: ["sql"],
    },
    handler: async (args) => {
      const raw = typeof args["sql"] === "string" ? args["sql"] : "";
      const sqlText = raw.trim();
      const upper = sqlText.toUpperCase();
      if (!upper.startsWith("SELECT") && !upper.startsWith("WITH")) {
        throw new Error("Only SELECT / WITH … SELECT statements are allowed.");
      }
      if (sqlText.includes(";")) {
        throw new Error("Multiple statements are not allowed (no semicolons).");
      }
      const rows = await execRaw<Record<string, unknown>>(sqlText, []);
      return JSON.stringify(rows.slice(0, 200));
    },
  },
  {
    name: "list_views",
    description: "List saved SQL views.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: async () => JSON.stringify(await listViews()),
  },
  {
    name: "create_view",
    description:
      "Save a SELECT (or WITH … SELECT) as a reusable view. Use snake_case names; no semicolons.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "View name (snake_case, unique)." },
        sql: { type: "string", description: "SELECT or WITH … SELECT body." },
      },
      required: ["name", "sql"],
    },
    handler: async (args) => {
      const name = typeof args["name"] === "string" ? args["name"] : "";
      const sqlText = typeof args["sql"] === "string" ? args["sql"] : "";
      if (name === "" || sqlText === "") throw new Error("name and sql are required");
      await createView(name, sqlText);
      return JSON.stringify({ ok: true, name });
    },
  },
  {
    name: "drop_view",
    description: "Drop a saved view by name.",
    parameters: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
    handler: async (args) => {
      const name = typeof args["name"] === "string" ? args["name"] : "";
      if (name === "") throw new Error("name is required");
      await dropView(name);
      return JSON.stringify({ ok: true });
    },
  },
  {
    name: "list_change_requests",
    description:
      "List change requests, newest first. Optionally filter by status (pending | approved | rejected).",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: "Optional status filter. Omit to list all.",
          enum: ["pending", "approved", "rejected"],
        },
        limit: { type: "number", description: "Max rows to return (default 50, max 200)." },
      },
      required: [],
    },
    handler: async (args) => {
      const db = getDb();
      const status = typeof args["status"] === "string" ? args["status"] : "";
      const limitRaw = typeof args["limit"] === "number" ? args["limit"] : 50;
      const limit = Math.max(1, Math.min(200, Math.floor(limitRaw)));
      const base = db.select().from(changeRequests).orderBy(desc(changeRequests.createdAt));
      const rows =
        status === ""
          ? await base.limit(limit)
          : await base.where(eq(changeRequests.status, status)).limit(limit);
      return JSON.stringify(rows);
    },
  },
  {
    name: "get_change_request",
    description: "Fetch a single change request by id with its full payload.",
    parameters: {
      type: "object",
      properties: { id: { type: "number" } },
      required: ["id"],
    },
    handler: async (args) => {
      const id = typeof args["id"] === "number" ? args["id"] : Number(args["id"]);
      if (!Number.isFinite(id)) throw new Error("id must be a number");
      const db = getDb();
      const rows = await db
        .select()
        .from(changeRequests)
        .where(eq(changeRequests.id, id))
        .limit(1);
      return JSON.stringify(rows[0] ?? null);
    },
  },
  {
    name: "list_evidence",
    description: "List all catalogued evidence items.",
    parameters: { type: "object", properties: {}, required: [] },
    handler: async () => {
      const db = getDb();
      const rows = await db
        .select()
        .from(evidenceCatalog)
        .orderBy(desc(evidenceCatalog.createdAt))
        .limit(200);
      return JSON.stringify(rows);
    },
  },
];

const CHAT_TOOLS: ChatTool[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  parameters: t.parameters,
}));

export function listChatTools(): Array<{ name: string; description: string }> {
  return TOOLS.map((t) => ({ name: t.name, description: t.description }));
}

const SYSTEM_MESSAGE = `You are the Fieldbase workbench chat — an assistant embedded in the user's data workbench.

You have read access to the dataset and a few safe write tools:
  - Read change requests, the codebook, the schema, and run SELECT queries.
  - Create or drop saved views (reusable SELECT queries). You CANNOT modify data, propose change requests, or run anything other than SELECT / WITH … SELECT.

Workflow tips:
  - Use get_codebook + list_tables/describe_table to learn the data before writing SQL.
  - Cite the tables/columns/IDs you used so the user can verify.
  - When the user asks for a "view", call create_view (don't just paste SQL).
  - Keep replies tight. Show SQL inside fenced code blocks.`;

// ── Session CRUD ────────────────────────────────────────────────────────────

export interface ChatSessionRow {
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

export interface ChatMessageRow {
  id: number;
  chatSessionId: number;
  role: string;
  content: string | null;
  toolCalls: unknown;
  toolCallId: string | null;
  name: string | null;
  createdAt: string;
}

export interface CreateSessionInput {
  /** Optional token provider pin. If null, each turn resolves the default
   *  provider at send time. */
  tokenProviderId?: number | null;
  initiatedByUserId?: string | null;
  initiatedByEmail?: string | null;
  /** Optional seed title; if absent we use a placeholder until the first user message lands. */
  title?: string | null;
}

export async function createChatSession(input: CreateSessionInput): Promise<ChatSessionRow> {
  const db = getDb();
  // The model is OWNED by the token provider — it's `provider.defaultModel`.
  // We snapshot it onto the session row so the sidebar can show "what model
  // was this chat using" without re-resolving, but it is NEVER user-set. If
  // the provider isn't pinned at create time, leave it blank — the first turn
  // resolves the default provider and snapshots its model.
  const providerId = input.tokenProviderId ?? null;
  const model = providerId !== null ? await readProviderModel(providerId) : "";
  const rows = await db
    .insert(chatSessions)
    .values({
      title: input.title ?? "New chat",
      model,
      tokenProviderId: providerId,
      initiatedByUserId: input.initiatedByUserId ?? null,
      initiatedByEmail: input.initiatedByEmail ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("Failed to create chat session");
  return rowToSession(row);
}

async function readProviderModel(providerId: number): Promise<string> {
  const provider = await loadProvider(providerId);
  if (provider === null) return "";
  return provider.defaultModel ?? "";
}

export async function listChatSessions(): Promise<ChatSessionRow[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(chatSessions)
    .orderBy(desc(chatSessions.lastMessageAt));
  return rows.map(rowToSession);
}

export async function getChatSession(id: number): Promise<ChatSessionRow | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(chatSessions)
    .where(eq(chatSessions.id, id))
    .limit(1);
  const row = rows[0];
  return row === undefined ? null : rowToSession(row);
}

export async function getChatMessages(sessionId: number): Promise<ChatMessageRow[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.chatSessionId, sessionId))
    .orderBy(chatMessages.createdAt, chatMessages.id);
  return rows.map(rowToMessage);
}

export async function deleteChatSession(id: number): Promise<void> {
  const db = getDb();
  await db.delete(chatSessions).where(eq(chatSessions.id, id));
}

export async function updateChatSession(
  id: number,
  patch: { title?: string; tokenProviderId?: number | null },
): Promise<void> {
  const db = getDb();
  const set: Record<string, unknown> = { updatedAt: nowIso() };
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.tokenProviderId !== undefined) {
    // Research integrity: a provider (and therefore the model) can only be
    // changed BEFORE the chat has had a successful assistant turn. After
    // that, the conversation is frozen — switching mid-thread would invalidate
    // any analysis of what model produced what output. A lone user message
    // from a failed send doesn't lock the chat — the user can retry / re-pick
    // until the assistant actually responds.
    const existingAssistant = await countAssistantMessages(id);
    if (existingAssistant > 0) {
      throw new Error(
        "Cannot change the provider on a chat that has already received a response. Start a new chat instead.",
      );
    }
    set.tokenProviderId = patch.tokenProviderId;
    set.model =
      patch.tokenProviderId === null ? "" : await readProviderModel(patch.tokenProviderId);
  }
  await db.update(chatSessions).set(set).where(eq(chatSessions.id, id));
}

async function countAssistantMessages(sessionId: number): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.chatSessionId, sessionId),
        eq(chatMessages.role, "assistant"),
      ),
    );
  return rows.length;
}

function rowToSession(row: typeof chatSessions.$inferSelect): ChatSessionRow {
  return {
    id: row.id,
    title: row.title,
    model: row.model,
    tokenProviderId: row.tokenProviderId,
    initiatedByUserId: row.initiatedByUserId,
    initiatedByEmail: row.initiatedByEmail,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
    lastMessageAt: String(row.lastMessageAt),
  };
}

function rowToMessage(row: typeof chatMessages.$inferSelect): ChatMessageRow {
  return {
    id: row.id,
    chatSessionId: row.chatSessionId,
    role: row.role,
    content: row.content,
    toolCalls: row.toolCalls,
    toolCallId: row.toolCallId,
    name: row.name,
    createdAt: String(row.createdAt),
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

// ── Persistence helpers ─────────────────────────────────────────────────────

async function insertMessage(
  sessionId: number,
  msg: ChatMessage,
): Promise<ChatMessageRow> {
  const db = getDb();
  const rows = await db
    .insert(chatMessages)
    .values({
      chatSessionId: sessionId,
      role: msg.role,
      content: msg.content,
      toolCalls: msg.toolCalls === undefined ? null : (msg.toolCalls as never),
      toolCallId: msg.toolCallId ?? null,
      name: msg.name ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("Failed to insert chat message");
  await db
    .update(chatSessions)
    .set({ lastMessageAt: nowIso(), updatedAt: nowIso() })
    .where(eq(chatSessions.id, sessionId));
  return rowToMessage(row);
}

function dbRowsToChatMessages(rows: ChatMessageRow[]): ChatMessage[] {
  return rows
    .filter((r) => r.role === "user" || r.role === "assistant" || r.role === "tool")
    .map((r) => {
      const tcRaw = r.toolCalls;
      const toolCalls = Array.isArray(tcRaw) ? (tcRaw as ChatToolCall[]) : undefined;
      const msg: ChatMessage = {
        role: r.role as "user" | "assistant" | "tool",
        content: r.content,
        ...(r.toolCallId !== null ? { toolCallId: r.toolCallId } : {}),
        ...(r.name !== null ? { name: r.name } : {}),
        ...(toolCalls !== undefined && toolCalls.length > 0 ? { toolCalls } : {}),
      };
      return msg;
    });
}

// ── Streaming event types ──────────────────────────────────────────────────

/** Wire events sent to the client over NDJSON. */
export type ChatEvent =
  | { type: "ready"; sessionId: number; model: string; provider: string }
  | { type: "user_message"; message: ChatMessageRow }
  | { type: "step_start"; step: number }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call_delta"; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: "assistant_message"; message: ChatMessageRow }
  | { type: "tool_message"; message: ChatMessageRow }
  | {
      type: "done";
      finishReason: "stop" | "max_steps" | "error";
      error?: string;
      usage: { promptTokens: number; completionTokens: number; totalTokens: number };
    };

// ── Send + stream a turn ────────────────────────────────────────────────────

export interface SendChatInput {
  sessionId: number;
  userMessage: string;
  maxSteps?: number;
}

/**
 * Run one assistant turn against a session. Streams events as they happen and
 * persists each finalized message immediately so a refresh mid-stream loses no
 * work.
 *
 * **Model resolution is owned by the token provider.** Each turn re-reads the
 * pinned provider's `defaultModel` and snapshots it onto the session row. The
 * `model` column on ChatSessions is a historical breadcrumb ("what did this
 * chat use last?"), not a knob — there is no way to set a model independently
 * of the provider.
 */
export async function* streamChatTurn(input: SendChatInput): AsyncGenerator<ChatEvent> {
  const session = await getChatSession(input.sessionId);
  if (session === null) throw new Error("Chat session not found");

  // Research integrity: the (provider, model) pair is FROZEN once the chat
  // has received an assistant response. Before that — including immediately
  // after a failed first attempt — we re-read the pinned provider's
  // defaultModel and snapshot it, so the user can fix a misconfigured
  // provider and retry without being trapped by a stale snapshot.
  //
  // The reason for keying off "any assistant message" rather than "any
  // message at all" is that a user message inserted by a failed attempt
  // shouldn't lock the chat: nothing depends on the failed attempt yet, so
  // letting them re-pick / re-resolve preserves the integrity guarantee
  // while not punishing typos in Settings.
  const assistantCount = await countAssistantMessages(input.sessionId);
  let model: string;
  let providerIdForClient: number;
  if (assistantCount === 0) {
    const providerRow =
      session.tokenProviderId !== null
        ? await loadProvider(session.tokenProviderId)
        : await loadDefaultProvider();
    if (providerRow === null) {
      throw new Error(
        "No token provider configured for this chat. Open Settings → Token providers to add one.",
      );
    }
    if (providerRow.defaultModel === null || providerRow.defaultModel === "") {
      throw new Error(
        `Token provider "${providerRow.name}" has no model configured. Set its default model in Settings → Token providers.`,
      );
    }
    model = providerRow.defaultModel;
    providerIdForClient = providerRow.id;
    if (session.model !== model || session.tokenProviderId !== providerRow.id) {
      const db = getDb();
      await db
        .update(chatSessions)
        .set({ model, tokenProviderId: providerRow.id, updatedAt: nowIso() })
        .where(eq(chatSessions.id, session.id));
    }
  } else {
    if (session.tokenProviderId === null) {
      throw new Error("Chat is locked to a model but no provider is pinned — corrupted session row.");
    }
    model = session.model;
    providerIdForClient = session.tokenProviderId;
  }

  const client = await resolveClientById(providerIdForClient);

  // 1. Persist user message + bump session timestamps.
  const userRow = await insertMessage(input.sessionId, {
    role: "user",
    content: input.userMessage,
  });
  yield { type: "user_message", message: userRow };

  // 1a. Best-effort: auto-title from the first user message.
  await maybeAutoTitle(input.sessionId, input.userMessage);

  // 2. Load full transcript from DB and prefix with system prompt.
  const history = await getChatMessages(input.sessionId);
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_MESSAGE },
    ...dbRowsToChatMessages(history),
  ];

  yield {
    type: "ready",
    sessionId: input.sessionId,
    model,
    provider: client.providerKind,
  };

  const maxSteps = Math.max(1, Math.min(20, input.maxSteps ?? 10));
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;

  for (let step = 0; step < maxSteps; step++) {
    yield { type: "step_start", step };

    let finalized: { message: ChatMessage; finishReason: string } | null = null;
    try {
      if (client.chatStream !== undefined) {
        for await (const evt of client.chatStream({
          model,
          messages,
          tools: CHAT_TOOLS,
        })) {
          const surfaced = surfaceEvent(evt);
          if (surfaced !== null) yield surfaced;
          if (evt.type === "message_complete") {
            promptTokens += evt.usage.promptTokens;
            completionTokens += evt.usage.completionTokens;
            totalTokens += evt.usage.totalTokens;
            finalized = { message: evt.message, finishReason: evt.finishReason };
          }
        }
      } else {
        // Fallback: providers without chatStream get a single batched call.
        const res: ChatResponse = await client.chat({
          model,
          messages,
          tools: CHAT_TOOLS,
        });
        promptTokens += res.usage.promptTokens;
        completionTokens += res.usage.completionTokens;
        totalTokens += res.usage.totalTokens;
        if (res.message.content !== null && res.message.content !== "") {
          yield { type: "text_delta", delta: res.message.content };
        }
        finalized = { message: res.message, finishReason: res.finishReason };
      }
    } catch (e) {
      yield {
        type: "done",
        finishReason: "error",
        error: (e as Error).message,
        usage: { promptTokens, completionTokens, totalTokens },
      };
      return;
    }

    if (finalized === null) {
      yield {
        type: "done",
        finishReason: "error",
        error: "Provider returned no message",
        usage: { promptTokens, completionTokens, totalTokens },
      };
      return;
    }

    const assistantRow = await insertMessage(input.sessionId, finalized.message);
    yield { type: "assistant_message", message: assistantRow };
    messages.push(finalized.message);

    const toolCalls = finalized.message.toolCalls ?? [];
    if (toolCalls.length === 0) {
      yield {
        type: "done",
        finishReason: "stop",
        usage: { promptTokens, completionTokens, totalTokens },
      };
      return;
    }

    for (const call of toolCalls) {
      const tool = TOOLS.find((t) => t.name === call.function.name);
      let result: string;
      if (tool === undefined) {
        result = JSON.stringify({ error: `Unknown tool: ${call.function.name}` });
      } else {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments) as Record<string, unknown>;
        } catch {
          args = {};
        }
        try {
          result = await tool.handler(args);
        } catch (e) {
          result = JSON.stringify({ error: (e as Error).message });
        }
      }
      const toolMsg: ChatMessage = {
        role: "tool",
        content: result,
        toolCallId: call.id,
        name: call.function.name,
      };
      const toolRow = await insertMessage(input.sessionId, toolMsg);
      yield { type: "tool_message", message: toolRow };
      messages.push(toolMsg);
    }
  }

  yield {
    type: "done",
    finishReason: "max_steps",
    usage: { promptTokens, completionTokens, totalTokens },
  };
}

/** Translate provider-level stream events into client-facing ones. The
 *  `message_complete` event is absorbed by the caller (it persists + emits an
 *  `assistant_message` row instead). */
function surfaceEvent(evt: ChatStreamEvent): ChatEvent | null {
  if (evt.type === "text_delta") return { type: "text_delta", delta: evt.delta };
  if (evt.type === "tool_call_delta") {
    return {
      type: "tool_call_delta",
      index: evt.index,
      ...(evt.id !== undefined ? { id: evt.id } : {}),
      ...(evt.name !== undefined ? { name: evt.name } : {}),
      ...(evt.argumentsDelta !== undefined ? { argumentsDelta: evt.argumentsDelta } : {}),
    };
  }
  return null;
}

/** First user message? Use a trimmed version as the session title. Cheap and
 *  good enough — the user can rename via PATCH. */
async function maybeAutoTitle(sessionId: number, userMessage: string): Promise<void> {
  const db = getDb();
  const session = await getChatSession(sessionId);
  if (session === null || session.title !== "New chat") return;
  const text = userMessage.trim().replace(/\s+/g, " ");
  const title = text.length > 60 ? `${text.slice(0, 60)}…` : text;
  if (title === "") return;
  await db
    .update(chatSessions)
    .set({ title, updatedAt: nowIso() })
    .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.title, "New chat")));
}
