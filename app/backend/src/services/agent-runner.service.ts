/**
 * Agent runner — drives a constrained tool-using LLM loop over the workbench's
 * structured data. Used by gate-evaluator and the quality-assessment service.
 *
 * This is the read-only subset of the runner. Mutation tools (create change
 * requests, link evidence, run enrichment) live in agentic-loop runner, ported
 * separately, so we can keep this file's responsibilities tight: feed an LLM a
 * question + ~6 read tools and an optional entity-row context, and capture its
 * final answer.
 *
 * Typing strategy: rather than dropping to OpenAI's generic ChatCompletionTool
 * unions everywhere, we narrow tool calls into a discriminated union of our
 * own shapes (`ToolCall`) and dispatch on `name`. Each tool's args are parsed
 * through a Zod schema so the runtime contract matches the static types.
 */
import { z } from "zod";
import type OpenAI from "openai";
import { eq } from "drizzle-orm";
import { openai } from "../llm.ts";
import { execRaw, qualifyTable } from "../db/raw.ts";
import {
  getDisplayColumn,
  getTableColumns,
  getTableForeignKeys,
  isWorkspaceTable,
  listWorkspaceTables,
} from "../db/introspect.ts";
import { searchEvidenceSemantic } from "./evidence-search.service.ts";
import { getDb } from "../db/index.ts";
import { evidenceCatalog } from "../db/schema.ts";
import { config } from "../config.ts";

// ── Tool schema definitions (OpenAI shape) ──────────────────────────────────

export const READ_ONLY_TOOLS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_schema_info",
      description:
        "Compact list of workspace tables with column counts and FK edges. Call before describe_table to discover what exists.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "describe_table",
      description: "Column-level detail for a single workspace table.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Workspace table name (case-sensitive)." },
        },
        required: ["table"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "execute_sql_query",
      description:
        "Run a read-only SELECT against workspace data. A LIMIT is applied if the query doesn't have one.",
      parameters: {
        type: "object",
        properties: {
          sql: { type: "string" },
          limit: { type: "number" },
        },
        required: ["sql"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_evidence",
      description: "Substring match on evidence title or URL.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_evidence_semantic",
      description: "Vector similarity search over evidence text chunks.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          k: { type: "number", description: "Result count (default 10)." },
        },
        required: ["query"],
      },
    },
  },
];

// ── Tool dispatcher — Zod-validated arg shapes per tool ─────────────────────

const SchemaInfoArgs = z.object({}).strict();
const DescribeTableArgs = z.object({ table: z.string() }).strict();
const ExecuteSqlArgs = z.object({ sql: z.string(), limit: z.number().optional() });
const SearchEvidenceArgs = z.object({ query: z.string() });
const SearchEvidenceSemanticArgs = z.object({ query: z.string(), k: z.number().optional() });

type ToolDispatch = (rawArgs: unknown) => Promise<string>;

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

const DISPATCH: Readonly<Record<string, ToolDispatch>> = {
  get_schema_info: async (raw) => {
    SchemaInfoArgs.parse(raw);
    const tables = await listWorkspaceTables();
    const summary = await Promise.all(
      tables.map(async (t) => {
        const cols = await getTableColumns(t);
        const fks = await getTableForeignKeys(t);
        return {
          table: t,
          columnCount: cols.length,
          foreignKeys: fks.map((fk) => `${fk.column} → ${fk.foreignTable}.${fk.foreignColumn}`),
        };
      })
    );
    return JSON.stringify(summary);
  },

  describe_table: async (raw) => {
    const { table } = DescribeTableArgs.parse(raw);
    if (!(await isWorkspaceTable(table))) {
      return JSON.stringify({ error: `Unknown table ${table}` });
    }
    const [cols, fks, display] = await Promise.all([
      getTableColumns(table),
      getTableForeignKeys(table),
      getDisplayColumn(table),
    ]);
    return JSON.stringify({ table, displayColumn: display, columns: cols, foreignKeys: fks });
  },

  execute_sql_query: async (raw) => {
    const { sql: query, limit } = ExecuteSqlArgs.parse(raw);
    if (!/^\s*select\b/i.test(query.trim())) {
      return JSON.stringify({ error: "Only SELECT statements are allowed" });
    }
    const cap = Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const hasLimit = /\blimit\s+\d+/i.test(query);
    const safeQuery = hasLimit ? query : `${query.trim().replace(/;\s*$/, "")} LIMIT ${cap}`;
    const rows = await execRaw(safeQuery, []);
    return JSON.stringify({
      rowCount: rows.length,
      columns: rows.length === 0 ? [] : Object.keys(rows[0] ?? {}),
      rows: rows.slice(0, cap),
      truncated: rows.length === cap && !hasLimit,
    });
  },

  search_evidence: async (raw) => {
    const { query } = SearchEvidenceArgs.parse(raw);
    const db = getDb();
    const all = await db.select().from(evidenceCatalog);
    const lower = query.toLowerCase();
    const matched = all.filter(
      (e) =>
        e.title.toLowerCase().includes(lower) ||
        (e.url !== null && e.url.toLowerCase().includes(lower))
    );
    return JSON.stringify(matched.slice(0, 20));
  },

  search_evidence_semantic: async (raw) => {
    const { query, k } = SearchEvidenceSemanticArgs.parse(raw);
    const results = await searchEvidenceSemantic(query, k ?? 10);
    return JSON.stringify(results);
  },
};

// ── Agent loop ──────────────────────────────────────────────────────────────

export interface AgentRunConfig {
  readonly model: string;
  readonly systemMessage: string;
  readonly userMessage: string;
  /** Optional context: append the current row's JSON to the user message. */
  readonly entityTableName?: string;
  readonly entityRowId?: number;
  /** How many tool-call rounds to allow before forcing a final answer. */
  readonly maxToolRounds?: number;
  /**
   * Prompt-cache key for OpenAI's cache_control hint. Identical strings across
   * runs share a cache entry, so reuse the same key per logical agent role.
   */
  readonly promptCacheKey?: string;
  /** Subset of {@link READ_ONLY_TOOLS}. Defaults to all of them. */
  readonly tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
}

export interface AgentRunResult {
  /** Final assistant message text, or null if the agent exhausted its rounds. */
  readonly content: string | null;
  readonly messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly durationMs: number;
}

export async function fetchEntityRow(
  table: string,
  rowId: number
): Promise<Record<string, unknown> | null> {
  if (!(await isWorkspaceTable(table))) return null;
  const rows = await execRaw<Record<string, unknown>>(
    `SELECT * FROM ${qualifyTable(table)} WHERE id = ${rowId} LIMIT 1`,
    []
  );
  return rows[0] ?? null;
  void eq;
}

export async function runAgentLoop(cfg: AgentRunConfig): Promise<AgentRunResult> {
  const start = Date.now();
  const tools = cfg.tools ?? READ_ONLY_TOOLS;
  const maxRounds = cfg.maxToolRounds ?? 5;

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: cfg.systemMessage },
  ];

  if (cfg.entityTableName !== undefined && cfg.entityRowId !== undefined) {
    const row = await fetchEntityRow(cfg.entityTableName, cfg.entityRowId);
    if (row !== null) {
      messages.push({
        role: "system",
        content: `Current entity state for ${cfg.entityTableName}#${cfg.entityRowId}:\n\`\`\`json\n${JSON.stringify(row, null, 2)}\n\`\`\``,
      });
    }
  }

  messages.push({ role: "user", content: cfg.userMessage });

  let totalPrompt = 0;
  let totalCompletion = 0;
  let totalTokens = 0;

  for (let round = 0; round <= maxRounds; round++) {
    const response = await openai().chat.completions.create({
      model: cfg.model,
      messages,
      tools: round < maxRounds ? tools : undefined,
      temperature: 0,
    });

    totalPrompt += response.usage?.prompt_tokens ?? 0;
    totalCompletion += response.usage?.completion_tokens ?? 0;
    totalTokens += response.usage?.total_tokens ?? 0;

    const choice = response.choices[0];
    if (choice === undefined) break;
    const assistant = choice.message;
    messages.push(assistant);

    const toolCalls = assistant.tool_calls ?? [];
    if (toolCalls.length === 0) {
      return {
        content: assistant.content ?? null,
        messages,
        promptTokens: totalPrompt,
        completionTokens: totalCompletion,
        totalTokens,
        durationMs: Date.now() - start,
      };
    }

    for (const call of toolCalls) {
      if (call.type !== "function") continue;
      const handler = DISPATCH[call.function.name];
      let result: string;
      if (handler === undefined) {
        result = JSON.stringify({ error: `Unknown tool: ${call.function.name}` });
      } else {
        try {
          const args: unknown = JSON.parse(call.function.arguments);
          result = await handler(args);
        } catch (err) {
          result = JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: result });
    }
  }

  return {
    content: null,
    messages,
    promptTokens: totalPrompt,
    completionTokens: totalCompletion,
    totalTokens,
    durationMs: Date.now() - start,
  };
}

// Re-export config for callers who want the default model.
export { config as agentConfig };
