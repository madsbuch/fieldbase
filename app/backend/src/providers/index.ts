/**
 * Public entry point. Importing this module registers every built-in adapter
 * as a side effect; route handlers and services then call into the registry.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { tokenProviders } from "../db/schema.ts";
import { getProvider, listProviderKinds, tryGetProvider } from "./registry.ts";
import type {
  LlmClient,
  ProviderKindMeta,
  TokenProviderRow,
  ValidationResult,
} from "./types.ts";

// Side-effect imports — each module calls registerProvider().
import "./openai.ts";
import "./bedrock.ts";
import "./lmstudio.ts";

export { getProvider, listProviderKinds, tryGetProvider } from "./registry.ts";
export type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ChatStreamEvent,
  ChatTool,
  ChatToolCall,
  ChatUsage,
  LlmClient,
  ProviderKind,
  ProviderKindMeta,
  ProviderAdapter,
  TokenProviderRow,
} from "./types.ts";
export { redactConfig } from "./types.ts";

// ── DB-backed resolution ────────────────────────────────────────────────────

function rowToTokenProvider(row: typeof tokenProviders.$inferSelect): TokenProviderRow {
  const config = (row.config as Record<string, unknown> | null) ?? {};
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    config,
    enabled: row.enabled,
    isDefault: row.isDefault,
    defaultModel: row.defaultModel,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export async function loadProvider(id: number): Promise<TokenProviderRow | null> {
  const db = getDb();
  const rows = await db.select().from(tokenProviders).where(eq(tokenProviders.id, id)).limit(1);
  const row = rows[0];
  return row === undefined ? null : rowToTokenProvider(row);
}

export async function listProviders(): Promise<TokenProviderRow[]> {
  const db = getDb();
  const rows = await db.select().from(tokenProviders);
  return rows.map(rowToTokenProvider);
}

export async function loadDefaultProvider(): Promise<TokenProviderRow | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(tokenProviders)
    .where(and(eq(tokenProviders.enabled, true), eq(tokenProviders.isDefault, true)))
    .limit(1);
  const row = rows[0];
  return row === undefined ? null : rowToTokenProvider(row);
}

export async function resolveClientById(id: number): Promise<LlmClient> {
  const row = await loadProvider(id);
  if (row === null) throw new Error(`Token provider ${id} not found`);
  if (!row.enabled) throw new Error(`Token provider ${id} is disabled`);
  const adapter = getProvider(row.kind);
  return adapter.createClient(row.id, row.config);
}

export async function resolveDefaultClient(): Promise<LlmClient> {
  const row = await loadDefaultProvider();
  if (row === null) {
    throw new Error(
      "No default token provider configured. Add one in Settings → Token providers.",
    );
  }
  const adapter = getProvider(row.kind);
  return adapter.createClient(row.id, row.config);
}

export function validateConfigForKind(
  kind: string,
  config: Record<string, unknown>,
): ValidationResult {
  const adapter = tryGetProvider(kind);
  if (adapter === null) return { ok: false, error: `Unknown provider kind: ${kind}` };
  return adapter.validateConfig(config);
}

export function describeKinds(): ProviderKindMeta[] {
  return listProviderKinds();
}
