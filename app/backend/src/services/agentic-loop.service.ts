/**
 * Agentic loops — saved LLM "playbooks" that the user can launch on demand.
 * Each loop is a system+user prompt template plus an allowlist of tools the
 * agent may call, scoped to a configured token provider.
 *
 * The runner (`executeRun`) drives a constrained tool-calling loop: it calls
 * the provider's chat API, dispatches each tool, appends the result, and
 * repeats until the agent calls `stop_loop`, the iteration cap is hit, or
 * the user cancels. Tool dispatch is intentionally narrow for now —
 * `get_schema_info` and `list_tables` are the two read-only tools we ship;
 * everything else is additive in follow-up patches.
 *
 * Ralph-loop semantics: when `autoContinue=true`, finishing a run with the
 * `stop_loop` tool kicks off a fresh run with the same config. Cancelling
 * a Ralph run breaks the chain.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { agenticLoops, agenticLoopRuns, agenticLoopMessages } from "../db/schema.ts";
import { resolveClientById, resolveDefaultClient } from "../providers/index.ts";
import type {
  ChatMessage,
  ChatResponse,
  ChatTool,
  LlmClient,
} from "../providers/index.ts";
import { listWorkspaceTables, getTableColumns, getTableForeignKeys } from "../db/introspect.ts";

// ── Available tools the runner can dispatch ────────────────────────────────

interface AgenticTool {
  readonly name: string;
  readonly description: string;
  readonly mutation: boolean;
  readonly parameters: Record<string, unknown>;
  readonly handler: (args: Record<string, unknown>) => Promise<string>;
}

const STOP_LOOP_TOOL: ChatTool = {
  name: "stop_loop",
  description: "Terminate the agentic loop. Pass a short reason summarizing what was accomplished or why you're stopping.",
  parameters: {
    type: "object",
    properties: {
      reason: { type: "string", description: "Why the loop is stopping." },
    },
    required: ["reason"],
  },
};

const TOOLS: AgenticTool[] = [
  {
    name: "get_schema_info",
    description: "Compact map of workspace tables with column counts and FK edges. Call before describe_table to discover what exists.",
    mutation: false,
    parameters: { type: "object", properties: {}, required: [] },
    handler: async () => {
      const tables = await listWorkspaceTables();
      const out: Array<{ name: string; columns: number; foreignKeys: number }> = [];
      for (const t of tables) {
        const cols = await getTableColumns(t);
        const fks = await getTableForeignKeys(t);
        out.push({ name: t, columns: cols.length, foreignKeys: fks.length });
      }
      return JSON.stringify(out);
    },
  },
  {
    name: "describe_table",
    description: "Column-level detail for one workspace table: column names, types, defaults, and FK targets.",
    mutation: false,
    parameters: {
      type: "object",
      properties: { table: { type: "string", description: "Workspace table name (case-sensitive)." } },
      required: ["table"],
    },
    handler: async (args) => {
      const table = typeof args["table"] === "string" ? args["table"] : "";
      if (table === "") throw new Error("table is required");
      const [cols, fks] = await Promise.all([getTableColumns(table), getTableForeignKeys(table)]);
      return JSON.stringify({ table, columns: cols, foreignKeys: fks });
    },
  },
];

export function listAvailableTools(): Array<{ name: string; description: string; mutation: boolean }> {
  return TOOLS.map((t) => ({ name: t.name, description: t.description, mutation: t.mutation }));
}

function validToolNames(): Set<string> {
  return new Set(TOOLS.map((t) => t.name));
}

// ── CRUD ────────────────────────────────────────────────────────────────────

export async function listLoops() {
  const db = getDb();
  return db.select().from(agenticLoops).orderBy(desc(agenticLoops.createdAt));
}

export async function getLoop(id: number) {
  const db = getDb();
  const rows = await db.select().from(agenticLoops).where(eq(agenticLoops.id, id)).limit(1);
  return rows[0] ?? null;
}

export interface CreateLoopInput {
  name: string;
  description?: string | null;
  systemMessage: string;
  userMessage: string;
  model: string;
  tokenProviderId?: number | null;
  allowedTools: string[];
  maxIterations?: number;
}

export async function createLoop(input: CreateLoopInput) {
  const valid = validToolNames();
  const allowed = input.allowedTools.filter((n) => valid.has(n));
  const db = getDb();
  const rows = await db
    .insert(agenticLoops)
    .values({
      name: input.name,
      description: input.description ?? null,
      systemMessage: input.systemMessage,
      userMessage: input.userMessage,
      model: input.model,
      tokenProviderId: input.tokenProviderId ?? null,
      allowedTools: allowed as never,
      maxIterations: input.maxIterations ?? 100,
    })
    .returning();
  return rows[0];
}

export async function updateLoop(id: number, patch: Partial<CreateLoopInput>) {
  const db = getDb();
  const rows = await db
    .update(agenticLoops)
    .set({
      ...patch,
      ...(patch.allowedTools !== undefined ? { allowedTools: patch.allowedTools as never } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(agenticLoops.id, id))
    .returning();
  return rows[0];
}

export async function deleteLoop(id: number) {
  const db = getDb();
  await db.delete(agenticLoops).where(eq(agenticLoops.id, id));
  return { success: true };
}

// ── Runs ────────────────────────────────────────────────────────────────────

export async function getRun(id: number) {
  const db = getDb();
  const rows = await db.select().from(agenticLoopRuns).where(eq(agenticLoopRuns.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function listRuns(loopId?: number) {
  const db = getDb();
  if (loopId !== undefined) {
    return db
      .select()
      .from(agenticLoopRuns)
      .where(eq(agenticLoopRuns.agenticLoopId, loopId))
      .orderBy(desc(agenticLoopRuns.startedAt));
  }
  return db.select().from(agenticLoopRuns).orderBy(desc(agenticLoopRuns.startedAt));
}

export async function getRunMessages(runId: number) {
  const db = getDb();
  return db
    .select()
    .from(agenticLoopMessages)
    .where(eq(agenticLoopMessages.agenticLoopRunId, runId))
    .orderBy(agenticLoopMessages.createdAt);
}

export async function cancelRun(id: number) {
  const db = getDb();
  await db
    .update(agenticLoopRuns)
    .set({ cancelRequested: true })
    .where(eq(agenticLoopRuns.id, id));
  return { success: true };
}

export interface StartRunInput {
  loopId: number;
  userId: string;
  email?: string;
  continuous?: boolean;
}

export async function startRun(input: StartRunInput) {
  const db = getDb();
  const rows = await db
    .insert(agenticLoopRuns)
    .values({
      agenticLoopId: input.loopId,
      initiatedByUserId: input.userId,
      initiatedByEmail: input.email ?? null,
      status: "running",
      autoContinue: input.continuous === true,
    })
    .returning();
  const run = rows[0];
  if (run === undefined) throw new Error("Failed to start run");
  // Fire-and-forget the runner. The DB row is what the UI polls; errors
  // surface as `status='error' + error=msg` so we never need to track this
  // promise across requests.
  void executeRun(run.id).catch(async (e) => {
    await failRun(run.id, e instanceof Error ? e.message : String(e));
  });
  return run;
}

async function failRun(runId: number, error: string): Promise<void> {
  const db = getDb();
  await db
    .update(agenticLoopRuns)
    .set({ status: "error", error, finishedAt: new Date().toISOString() })
    .where(eq(agenticLoopRuns.id, runId));
}

async function appendMessage(
  runId: number,
  msg: { role: ChatMessage["role"]; content: string | null; toolCalls?: unknown; toolCallId?: string; name?: string },
): Promise<void> {
  const db = getDb();
  await db.insert(agenticLoopMessages).values({
    agenticLoopRunId: runId,
    role: msg.role,
    content: msg.content,
    toolCalls: msg.toolCalls === undefined ? null : (msg.toolCalls as never),
    toolCallId: msg.toolCallId ?? null,
    name: msg.name ?? null,
  });
}

async function resolveClient(loop: typeof agenticLoops.$inferSelect): Promise<LlmClient> {
  if (loop.tokenProviderId !== null) {
    return resolveClientById(loop.tokenProviderId);
  }
  return resolveDefaultClient();
}

export async function executeRun(runId: number): Promise<void> {
  const db = getDb();
  const run = await getRun(runId);
  if (run === null) throw new Error("Run not found");
  const loop = await getLoop(run.agenticLoopId);
  if (loop === null) throw new Error("Loop not found");

  const client = await resolveClient(loop);

  await appendMessage(runId, { role: "system", content: loop.systemMessage });
  await appendMessage(runId, { role: "user", content: loop.userMessage });

  const allowed = new Set(loop.allowedTools as string[]);
  const tools: ChatTool[] = [
    STOP_LOOP_TOOL,
    ...TOOLS.filter((t) => allowed.has(t.name)).map<ChatTool>((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    })),
  ];

  const messages: ChatMessage[] = [
    { role: "system", content: loop.systemMessage },
    { role: "user", content: loop.userMessage },
  ];

  const start = Date.now();
  let iterations = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let stopReason: string | null = null;
  let status: "completed" | "stopped" | "error" = "completed";

  while (iterations < loop.maxIterations) {
    const current = await getRun(runId);
    if (current?.cancelRequested === true) {
      status = "stopped";
      stopReason = "Cancelled by user";
      break;
    }
    iterations += 1;

    let response: ChatResponse;
    try {
      response = await client.chat({ model: loop.model, messages, tools });
    } catch (e) {
      throw new Error(`LLM call failed: ${(e as Error).message}`);
    }

    promptTokens += response.usage.promptTokens;
    completionTokens += response.usage.completionTokens;
    totalTokens += response.usage.totalTokens;

    await appendMessage(runId, {
      role: "assistant",
      content: response.message.content,
      toolCalls: response.message.toolCalls,
    });

    if (response.message.toolCalls === undefined || response.message.toolCalls.length === 0) {
      // Plain text reply with no tool call — treat as natural stop.
      stopReason = response.message.content ?? "Agent replied without calling stop_loop";
      break;
    }

    messages.push(response.message);

    let shouldBreak = false;
    for (const call of response.message.toolCalls) {
      const name = call.function.name;
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(call.function.arguments) as Record<string, unknown>; } catch { args = {}; }

      if (name === "stop_loop") {
        stopReason = typeof args["reason"] === "string" ? (args["reason"] as string) : "Agent called stop_loop";
        shouldBreak = true;
        await appendMessage(runId, {
          role: "tool",
          content: "Loop terminated.",
          toolCallId: call.id,
          name,
        });
        break;
      }

      const tool = TOOLS.find((t) => t.name === name);
      let result: string;
      if (tool === undefined) {
        result = JSON.stringify({ error: `Unknown tool: ${name}` });
      } else if (!allowed.has(name)) {
        result = JSON.stringify({ error: `Tool ${name} is not in the allowed list for this loop.` });
      } else {
        try {
          result = await tool.handler(args);
        } catch (e) {
          result = JSON.stringify({ error: (e as Error).message });
        }
      }
      messages.push({ role: "tool", content: result, toolCallId: call.id, name });
      await appendMessage(runId, { role: "tool", content: result, toolCallId: call.id, name });
    }
    if (shouldBreak) break;
  }

  if (iterations >= loop.maxIterations && stopReason === null) {
    status = "stopped";
    stopReason = `Max iterations (${loop.maxIterations}) reached`;
  }

  await db
    .update(agenticLoopRuns)
    .set({
      status,
      stopReason,
      iterations,
      promptTokens,
      completionTokens,
      totalTokens,
      durationMs: Date.now() - start,
      finishedAt: new Date().toISOString(),
    })
    .where(eq(agenticLoopRuns.id, runId));

  // Ralph-loop chain: kick off another run unless cancelled.
  if (status === "completed" && run.autoContinue === true) {
    const fresh = await getRun(runId);
    if (fresh?.cancelRequested !== true) {
      await startRun({
        loopId: loop.id,
        userId: run.initiatedByUserId ?? "system",
        email: run.initiatedByEmail ?? undefined,
        continuous: true,
      });
    }
  }
}

/**
 * Mark long-stuck "running" runs as errored on backend startup — they died
 * with the previous server process.
 */
export async function cleanupZombieRuns(): Promise<void> {
  const db = getDb();
  await db
    .update(agenticLoopRuns)
    .set({ status: "error", error: "Server restart — run did not survive process exit", finishedAt: new Date().toISOString() })
    .where(and(eq(agenticLoopRuns.status, "running"), isNull(agenticLoopRuns.finishedAt)));
}
