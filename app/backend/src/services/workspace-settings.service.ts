/**
 * Key/value workspace-wide configuration (e.g. auto-accept tables, default
 * model selection). Stored as JSON to avoid schema migrations for every knob.
 */
import { eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { workspaceSettings } from "../db/schema.ts";

export async function getSetting(key: string): Promise<unknown> {
  const db = getDb();
  const rows = await db
    .select()
    .from(workspaceSettings)
    .where(eq(workspaceSettings.key, key))
    .limit(1);
  return rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  const db = getDb();
  const existing = await getSetting(key);
  if (existing === null) {
    await db.insert(workspaceSettings).values({ key, value: value });
  } else {
    await db.update(workspaceSettings).set({ value: value }).where(eq(workspaceSettings.key, key));
  }
}
