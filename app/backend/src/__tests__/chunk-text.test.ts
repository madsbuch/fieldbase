/**
 * Text-chunking tests. The chunker is the only PG/SQLite-independent part of
 * the evidence ingestion pipeline and worth covering directly — its bugs
 * silently produce bad embeddings.
 */
import { describe, expect, it } from "bun:test";
import { chunkText } from "../services/evidence-ingestion.service.ts";

describe("chunkText", () => {
  it("returns an empty array for empty input", () => {
    expect(chunkText("")).toEqual([]);
  });
  it("returns a single chunk for short text", () => {
    const chunks = chunkText("Hello world.\n\nThis is a brief paragraph.");
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.content.includes("Hello")).toBe(true);
  });
  it("splits long text into multiple chunks", () => {
    const paragraph = "Lorem ipsum dolor sit amet. ".repeat(200);
    const text = [paragraph, paragraph, paragraph].join("\n\n");
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      // Loose bound: chunks should be roughly within the target token budget.
      expect(c.tokenCount).toBeGreaterThan(0);
      expect(c.tokenCount).toBeLessThan(2_000);
    }
  });
});
