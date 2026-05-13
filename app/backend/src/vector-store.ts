/**
 * Vector store abstraction. Services do `searchSimilarChunks(embedding, k)`
 * without caring whether the underlying engine is pgvector or sqlite-vec
 * (or a JS-cosine fallback when sqlite-vec isn't loaded).
 *
 * The actual evidenceChunks table holds the embedding column; this module
 * exposes the similarity-query shape and dialect-specific glue.
 */
import { sql } from "drizzle-orm";
import { config } from "./config.ts";
import { activeDialect } from "./db/schema.ts";
import { getPgDb, getSqliteDb } from "./db/index.ts";

export interface SimilarChunk {
  readonly chunkId: number;
  readonly evidenceId: number;
  readonly content: string;
  readonly distance: number;
}

interface PgSimilarRow {
  id: number;
  evidence_id: number;
  content: string;
  distance: number;
}

interface SqliteSimilarRow {
  id: number;
  evidence_id: number;
  content: string;
  distance: number;
}

interface SqliteEmbeddingRow {
  id: number;
  evidence_id: number;
  content: string;
  embedding: Uint8Array;
}

export async function searchSimilarChunks(
  embedding: number[],
  k: number
): Promise<SimilarChunk[]> {
  if (activeDialect === "postgres") return searchPg(embedding, k);
  return searchSqlite(embedding, k);
}

async function searchPg(embedding: number[], k: number): Promise<SimilarChunk[]> {
  const literal = `[${embedding.join(",")}]`;
  const result = await getPgDb().execute(sql`
    SELECT id, evidence_id, content, embedding <-> ${literal}::vector AS distance
    FROM "EvidenceChunks"
    ORDER BY embedding <-> ${literal}::vector
    LIMIT ${k}
  `);
  const rows = unwrapPgRows<PgSimilarRow>(result);
  return rows.map((r) => ({
    chunkId: r.id,
    evidenceId: r.evidence_id,
    content: r.content,
    distance: Number(r.distance),
  }));
}

async function searchSqlite(embedding: number[], k: number): Promise<SimilarChunk[]> {
  const expected = config.models.embeddingDimensions;
  if (embedding.length !== expected) {
    throw new Error(`Embedding length ${embedding.length} ≠ configured dim ${expected}`);
  }
  const blob = new Uint8Array(new Float32Array(embedding).buffer);
  const db = getSqliteDb();

  // Try sqlite-vec's distance function. If the extension isn't loaded the
  // function call throws — fall back to brute-force cosine in JS.
  try {
    const rows = db.all<SqliteSimilarRow>(sql`
      SELECT c.id, c.evidence_id, c.content,
             vec_distance_cosine(c.embedding, ${blob}) AS distance
      FROM "EvidenceChunks" c
      ORDER BY distance
      LIMIT ${k}
    `);
    return rows.map((r) => ({
      chunkId: r.id,
      evidenceId: r.evidence_id,
      content: r.content,
      distance: r.distance,
    }));
  } catch {
    return bruteForceCosine(embedding, k);
  }
}

/**
 * No await needed (bun:sqlite is sync), but the signature stays Promise-typed
 * so the caller in {@link searchSqlite} can keep its uniform `return ...` shape.
 */
function bruteForceCosine(query: number[], k: number): Promise<SimilarChunk[]> {
  const rows = getSqliteDb().all<SqliteEmbeddingRow>(
    sql`SELECT id, evidence_id, content, embedding FROM "EvidenceChunks"`
  );

  const qNorm = norm(query);
  const scored = rows.map((r) => {
    const f32 = new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4);
    const v = Array.from(f32);
    const distance = 1 - dot(query, v) / (qNorm * norm(v) + 1e-9);
    return { chunkId: r.id, evidenceId: r.evidence_id, content: r.content, distance };
  });
  scored.sort((a, b) => a.distance - b.distance);
  return Promise.resolve(scored.slice(0, k));
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
  return s;
}

function norm(a: number[]): number {
  let s = 0;
  for (const x of a) s += x * x;
  return Math.sqrt(s);
}

function unwrapPgRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const envelope = result as { rows?: unknown };
  if (Array.isArray(envelope.rows)) return envelope.rows as T[];
  return [];
}

export function embeddingToColumn(embedding: number[]): unknown {
  if (activeDialect === "postgres") return embedding;
  return new Uint8Array(new Float32Array(embedding).buffer);
}
