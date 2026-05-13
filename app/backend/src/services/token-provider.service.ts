/**
 * CRUD + safety logic for the TokenProviders table. Routes are thin wrappers
 * over these functions.
 *
 * Default-flag invariant: at most one row has is_default = true. Setting a
 * new default unsets the previous one inside the same transaction-equivalent
 * call so the UI doesn't have to coordinate two writes.
 */
import { and, eq, ne } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { tokenProviders, agenticLoops } from "../db/schema.ts";
import {
  describeKinds,
  redactConfig,
  tryGetProvider,
  validateConfigForKind,
} from "../providers/index.ts";
import type { ProviderKindMeta } from "../providers/index.ts";
import type { ProviderModel } from "../providers/types.ts";

export interface PublicTokenProvider {
  id: number;
  name: string;
  kind: string;
  kindLabel: string;
  enabled: boolean;
  isDefault: boolean;
  defaultModel: string | null;
  /** Secrets redacted. */
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

function toPublic(row: typeof tokenProviders.$inferSelect): PublicTokenProvider {
  const adapter = tryGetProvider(row.kind);
  const cfg = (row.config as Record<string, unknown> | null) ?? {};
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    kindLabel: adapter?.meta.label ?? row.kind,
    enabled: row.enabled,
    isDefault: row.isDefault,
    defaultModel: row.defaultModel,
    config: adapter === null ? cfg : redactConfig(adapter.meta, cfg),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export function listKinds(): ProviderKindMeta[] {
  return describeKinds();
}

export async function listAll(): Promise<PublicTokenProvider[]> {
  const db = getDb();
  const rows = await db.select().from(tokenProviders);
  return rows.map(toPublic);
}

export async function getOne(id: number): Promise<PublicTokenProvider | null> {
  const db = getDb();
  const rows = await db.select().from(tokenProviders).where(eq(tokenProviders.id, id)).limit(1);
  const row = rows[0];
  return row === undefined ? null : toPublic(row);
}

export interface CreateInput {
  name: string;
  kind: string;
  config: Record<string, unknown>;
  defaultModel?: string | null;
  enabled?: boolean;
  isDefault?: boolean;
}

export async function create(input: CreateInput): Promise<PublicTokenProvider> {
  const validation = validateConfigForKind(input.kind, input.config);
  if (!validation.ok) throw new Error(validation.error);
  const db = getDb();
  if (input.isDefault === true) {
    await db.update(tokenProviders).set({ isDefault: false });
  }
  const rows = await db
    .insert(tokenProviders)
    .values({
      name: input.name,
      kind: input.kind,
      config: input.config,
      defaultModel: input.defaultModel ?? null,
      enabled: input.enabled ?? true,
      isDefault: input.isDefault ?? false,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("Failed to create token provider");
  return toPublic(row);
}

export interface UpdateInput {
  name?: string;
  config?: Record<string, unknown>;
  defaultModel?: string | null;
  enabled?: boolean;
  isDefault?: boolean;
}

export async function update(id: number, patch: UpdateInput): Promise<PublicTokenProvider> {
  const db = getDb();
  const existing = await db.select().from(tokenProviders).where(eq(tokenProviders.id, id)).limit(1);
  const row = existing[0];
  if (row === undefined) throw new Error("Token provider not found");

  if (patch.config !== undefined) {
    // Merge so the UI can submit only changed fields; password fields posted
    // as the literal "••••" placeholder are dropped (keep existing secret).
    const merged: Record<string, unknown> = { ...(row.config as Record<string, unknown>) };
    for (const [k, v] of Object.entries(patch.config)) {
      if (v === "••••") continue;
      merged[k] = v;
    }
    const validation = validateConfigForKind(row.kind, merged);
    if (!validation.ok) throw new Error(validation.error);
    patch = { ...patch, config: merged };
  }

  if (patch.isDefault === true) {
    await db
      .update(tokenProviders)
      .set({ isDefault: false })
      .where(and(ne(tokenProviders.id, id)));
  }

  const updated = await db
    .update(tokenProviders)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.config !== undefined ? { config: patch.config } : {}),
      ...(patch.defaultModel !== undefined ? { defaultModel: patch.defaultModel } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(tokenProviders.id, id))
    .returning();
  const updatedRow = updated[0];
  if (updatedRow === undefined) throw new Error("Failed to update token provider");
  return toPublic(updatedRow);
}

export async function remove(id: number): Promise<{ success: true }> {
  const db = getDb();
  // Loops referencing this provider have their FK set to NULL by the schema.
  // No explicit cleanup needed.
  await db.delete(tokenProviders).where(eq(tokenProviders.id, id));
  return { success: true };
}

export async function testConfig(
  kind: string,
  config: Record<string, unknown>,
  existingId?: number,
): Promise<{ ok: boolean; error?: string }> {
  // If we're testing an existing provider with redacted secrets, hydrate
  // those secrets from the DB before calling the adapter.
  let merged = config;
  if (existingId !== undefined) {
    const db = getDb();
    const rows = await db
      .select()
      .from(tokenProviders)
      .where(eq(tokenProviders.id, existingId))
      .limit(1);
    const row = rows[0];
    if (row !== undefined) {
      const stored = (row.config as Record<string, unknown>) ?? {};
      merged = { ...stored };
      for (const [k, v] of Object.entries(config)) {
        if (v === "••••") continue;
        merged[k] = v;
      }
    }
  }
  const adapter = tryGetProvider(kind);
  if (adapter === null) return { ok: false, error: `Unknown provider kind: ${kind}` };
  const validation = adapter.validateConfig(merged);
  if (!validation.ok) return { ok: false, error: validation.error };
  if (adapter.testConnection === undefined) return { ok: true };
  const res = await adapter.testConnection(merged);
  return res.ok ? { ok: true } : { ok: false, error: res.error };
}

/**
 * Discover models against a config that hasn't been saved yet (the "Add
 * provider" form before the Add button is pressed). Same hydration trick
 * as testConfig: if `existingId` is provided, redacted "••••" fields get
 * filled in from the stored row.
 */
export async function discoverModels(
  kind: string,
  config: Record<string, unknown>,
  existingId?: number,
): Promise<{ source: "live" | "static"; models: ProviderModel[]; error?: string }> {
  const adapter = tryGetProvider(kind);
  if (adapter === null) return { source: "static", models: [], error: `Unknown kind: ${kind}` };

  let merged = config;
  if (existingId !== undefined) {
    const db = getDb();
    const rows = await db
      .select()
      .from(tokenProviders)
      .where(eq(tokenProviders.id, existingId))
      .limit(1);
    const row = rows[0];
    if (row !== undefined) {
      const stored = (row.config as Record<string, unknown>) ?? {};
      merged = { ...stored };
      for (const [k, v] of Object.entries(config)) {
        if (v === "••••") continue;
        merged[k] = v;
      }
    }
  }

  if (adapter.listModels === undefined) {
    return { source: "static", models: [...adapter.meta.models] };
  }
  try {
    const models = await adapter.listModels(merged);
    return { source: "live", models };
  } catch (e) {
    return {
      source: "static",
      models: [...adapter.meta.models],
      error: (e as Error).message,
    };
  }
}

/**
 * Resolve the model list for a configured provider. Prefers the adapter's
 * live `listModels` (LM Studio, OpenAI) and falls back to its static
 * metadata (Bedrock, providers without dynamic discovery). When live
 * discovery fails (e.g. LM Studio isn't running), we report the error so
 * the UI can show it instead of silently falling back to an empty list.
 */
export async function modelsForProvider(
  id: number,
): Promise<{ source: "live" | "static"; models: ProviderModel[]; error?: string }> {
  const db = getDb();
  const rows = await db.select().from(tokenProviders).where(eq(tokenProviders.id, id)).limit(1);
  const row = rows[0];
  if (row === undefined) throw new Error("Token provider not found");
  const adapter = tryGetProvider(row.kind);
  if (adapter === null) return { source: "static", models: [] };
  const cfg = (row.config as Record<string, unknown>) ?? {};
  if (adapter.listModels !== undefined) {
    try {
      const models = await adapter.listModels(cfg);
      return { source: "live", models };
    } catch (e) {
      return {
        source: "static",
        models: [...adapter.meta.models],
        error: (e as Error).message,
      };
    }
  }
  return { source: "static", models: [...adapter.meta.models] };
}

/**
 * Used by the UI to warn the user when removing a provider that loops
 * currently depend on.
 */
export async function loopsUsingProvider(id: number): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ id: agenticLoops.id })
    .from(agenticLoops)
    .where(eq(agenticLoops.tokenProviderId, id));
  return rows.length;
}
