/**
 * Evidence ingestion pipeline.
 *
 *   PDF stored in object storage
 *     → download
 *     → extract text (pdf-parse)
 *     → chunk on paragraph/sentence boundaries
 *     → embed with OpenAI text-embedding-3-large @ N dims
 *     → write to EvidenceChunks (via the vector-store abstraction)
 *
 * Runs as a fire-and-forget background task after PDF upload. Embedding status
 * progresses pending → ready/error so the UI can show progress.
 */
import { eq } from "drizzle-orm";
import { getDb } from "../db/index.ts";
import { evidenceCatalog, evidenceChunks } from "../db/schema.ts";
import { getStorage } from "../storage.ts";
import { openai } from "../llm.ts";
import { config } from "../config.ts";
import { embeddingToColumn } from "../vector-store.ts";

const CHUNK_TARGET_TOKENS = 800;
const CHUNK_OVERLAP_TOKENS = 100;
const EMBEDDING_BATCH_SIZE = 100;
const INSERT_BATCH = 50;

export interface TextChunk {
  readonly content: string;
  readonly tokenCount: number;
}

/** Rough token estimate: ~4 chars per token for English text. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Split text into chunks of ~CHUNK_TARGET_TOKENS with overlap.
 * Splits on paragraph boundaries first, then sentence boundaries.
 */
export function chunkText(text: string): TextChunk[] {
  const paragraphs = text.split(/\n\s*\n/);
  const chunks: TextChunk[] = [];

  let current: string[] = [];
  let currentTokens = 0;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (trimmed === "") continue;

    const paraTokens = estimateTokens(trimmed);

    if (paraTokens > CHUNK_TARGET_TOKENS && current.length === 0) {
      const sentences = trimmed.split(/(?<=[.!?])\s+/);
      for (const sentence of sentences) {
        const sentTokens = estimateTokens(sentence);
        if (currentTokens + sentTokens > CHUNK_TARGET_TOKENS && current.length > 0) {
          chunks.push({ content: current.join(" "), tokenCount: currentTokens });
          const overlapText = current[current.length - 1] ?? "";
          current = [overlapText, sentence];
          currentTokens = estimateTokens(overlapText) + sentTokens;
        } else {
          current.push(sentence);
          currentTokens += sentTokens;
        }
      }
      continue;
    }

    if (currentTokens + paraTokens > CHUNK_TARGET_TOKENS && current.length > 0) {
      chunks.push({ content: current.join("\n\n"), tokenCount: currentTokens });
      const lastPara = current[current.length - 1] ?? "";
      const overlapTokens = estimateTokens(lastPara);
      if (overlapTokens <= CHUNK_OVERLAP_TOKENS) {
        current = [lastPara, trimmed];
        currentTokens = overlapTokens + paraTokens;
      } else {
        current = [trimmed];
        currentTokens = paraTokens;
      }
    } else {
      current.push(trimmed);
      currentTokens += paraTokens;
    }
  }

  if (current.length > 0) {
    chunks.push({ content: current.join("\n\n"), tokenCount: currentTokens });
  }
  return chunks;
}

async function embedTexts(texts: string[]): Promise<number[][]> {
  const client = openai();
  const all: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBEDDING_BATCH_SIZE);
    const response = await client.embeddings.create({
      model: config.models.embedding,
      input: batch,
      dimensions: config.models.embeddingDimensions,
    });
    for (const item of response.data) {
      all.push(item.embedding);
    }
  }
  return all;
}

/**
 * pdf-parse pulls in DOM globals (`DOMMatrix` etc) from pdfjs-dist at
 * module-init time. Importing it eagerly crashes the compiled Bun sidecar
 * binary; the dynamic import here defers the load until ingestion actually
 * runs, by which point we know we're in a context that can support it.
 */
async function extractTextFromPdf(pdfBuffer: Uint8Array): Promise<string> {
  const mod = (await import("pdf-parse")) as unknown as {
    PDFParse: new (opts: { data: Buffer }) => {
      getText: () => Promise<{ text: string }>;
      destroy: () => Promise<void>;
    };
  };
  const parser = new mod.PDFParse({ data: Buffer.from(pdfBuffer) });
  try {
    const result = await parser.getText();
    return result.text;
  } finally {
    await parser.destroy();
  }
}

export async function ingestEvidence(evidenceId: number): Promise<void> {
  const db = getDb();
  try {
    await db
      .update(evidenceCatalog)
      .set({ embeddingStatus: "pending" })
      .where(eq(evidenceCatalog.id, evidenceId));

    const rows = await db
      .select()
      .from(evidenceCatalog)
      .where(eq(evidenceCatalog.id, evidenceId))
      .limit(1);
    const evidence = rows[0];
    if (evidence === undefined) throw new Error(`Evidence #${evidenceId} not found`);
    if (evidence.pdfStoragePath === null || evidence.pdfStoragePath === "") {
      throw new Error("No PDF storage path on evidence");
    }

    const pdfBytes = await getStorage().download(evidence.pdfStoragePath);
    const text = await extractTextFromPdf(pdfBytes);
    if (text.trim() === "") {
      throw new Error("No text extracted (image-only or scanned PDF)");
    }

    const chunks = chunkText(text);
    if (chunks.length === 0) throw new Error("No chunks produced");

    const embeddings = await embedTexts(chunks.map((c) => c.content));

    await db.delete(evidenceChunks).where(eq(evidenceChunks.evidenceId, evidenceId));

    const chunkRows = chunks.map((chunk, i) => ({
      evidenceId,
      chunkIndex: i,
      content: chunk.content,
      embedding: embeddingToColumn(embeddings[i] ?? []) as number[],
      tokenCount: chunk.tokenCount,
      pageNumbers: null,
    }));

    for (let i = 0; i < chunkRows.length; i += INSERT_BATCH) {
      await db.insert(evidenceChunks).values(chunkRows.slice(i, i + INSERT_BATCH));
    }

    await db
      .update(evidenceCatalog)
      .set({ embeddingStatus: "ready" })
      .where(eq(evidenceCatalog.id, evidenceId));

    console.log(`[evidence-ingestion] #${evidenceId}: ${chunks.length} chunks indexed`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[evidence-ingestion] #${evidenceId} failed:`, message);
    await db
      .update(evidenceCatalog)
      .set({ embeddingStatus: "error", pdfError: message.slice(0, 2000) })
      .where(eq(evidenceCatalog.id, evidenceId));
  }
}

/** Generate an embedding for a single query string. */
export async function embedQuery(query: string): Promise<number[]> {
  const [first] = await embedTexts([query]);
  return first ?? [];
}
