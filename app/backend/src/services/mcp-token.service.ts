/**
 * Long-lived MCP tokens — opaque secrets remote agents present to authenticate.
 * Stored hashed; the plaintext is shown to the user once at creation.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { mcpTokens } from "../db/schema.ts";

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createToken(userId: string, name: string) {
  const db = getDb();
  const plaintext = `fb_${randomBytes(24).toString("hex")}`;
  const rows = await db
    .insert(mcpTokens)
    .values({ userId, name, tokenHash: hash(plaintext) })
    .returning();
  return { token: plaintext, record: rows[0] };
}

export async function listTokens(userId: string) {
  const db = getDb();
  return db
    .select({
      id: mcpTokens.id,
      name: mcpTokens.name,
      createdAt: mcpTokens.createdAt,
      lastUsedAt: mcpTokens.lastUsedAt,
      revoked: mcpTokens.revoked,
    })
    .from(mcpTokens)
    .where(eq(mcpTokens.userId, userId))
    .orderBy(desc(mcpTokens.createdAt));
}

export async function revokeToken(userId: string, id: number) {
  const db = getDb();
  await db
    .update(mcpTokens)
    .set({ revoked: true })
    .where(and(eq(mcpTokens.id, id), eq(mcpTokens.userId, userId)));
  return { success: true };
}

export async function validateMcpToken(plaintext: string): Promise<string | null> {
  const db = getDb();
  const rows = await db
    .select({ userId: mcpTokens.userId, revoked: mcpTokens.revoked })
    .from(mcpTokens)
    .where(eq(mcpTokens.tokenHash, hash(plaintext)))
    .limit(1);
  const row = rows[0];
  if (row === undefined || row.revoked) return null;
  await db
    .update(mcpTokens)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(mcpTokens.tokenHash, hash(plaintext)));
  return row.userId;
}
