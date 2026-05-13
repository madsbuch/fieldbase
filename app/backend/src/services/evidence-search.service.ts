/**
 * Semantic search over evidence chunks. Embeds the query text and asks the
 * dialect-specific vector store for the k nearest chunks; joins back to
 * EvidenceCatalog for display metadata.
 */
import { inArray } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { evidenceCatalog } from "../db/schema.ts";
import { embed } from "../llm.ts";
import { searchSimilarChunks, type SimilarChunk } from "../vector-store.ts";

export interface EvidenceSearchResult extends SimilarChunk {
  title: string;
  url: string | null;
  source: string;
}

export async function searchEvidenceSemantic(
  query: string,
  k = 10
): Promise<EvidenceSearchResult[]> {
  const embedding = await embed(query);
  const chunks = await searchSimilarChunks(embedding, k);
  if (chunks.length === 0) return [];

  const db = getDb();
  const evidenceIds = [...new Set(chunks.map((c) => c.evidenceId))];
  const evidence = await db
    .select({
      id: evidenceCatalog.id,
      title: evidenceCatalog.title,
      url: evidenceCatalog.url,
      source: evidenceCatalog.source,
    })
    .from(evidenceCatalog)
    .where(inArray(evidenceCatalog.id, evidenceIds));

  const evMap = new Map(evidence.map((e) => [e.id, e]));
  return chunks.map((c) => {
    const e = evMap.get(c.evidenceId);
    return {
      ...c,
      title: e?.title ?? "(unknown)",
      url: e?.url ?? null,
      source: e?.source ?? "unknown",
    };
  });
}
