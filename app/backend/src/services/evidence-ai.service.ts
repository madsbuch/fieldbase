/**
 * AI-assisted evidence helpers: propose a title from the first chunks, propose
 * concrete change requests grounded in the codebook + evidence text. Both
 * use the structured-output OpenAI models configured in `config.models`.
 *
 * Output is intentionally conservative: the LLM must say "I don't know" by
 * returning an empty changes array rather than hallucinating IDs.
 */
import { z } from "zod";
import { config } from "../config.ts";
import { openai } from "../llm.ts";
import { getFullCodebook } from "./codebook.service.ts";

export interface ChunkInput {
  readonly content: string;
  readonly chunkIndex: number;
  readonly tokenCount: number;
}

export async function proposeTitle(chunks: ReadonlyArray<ChunkInput>): Promise<string> {
  const sample = chunks
    .slice(0, 5)
    .map((c) => c.content)
    .join("\n\n---\n\n");

  const response = await openai().chat.completions.create({
    model: config.models.cheapExtraction,
    temperature: 0,
    messages: [
      {
        role: "system",
        content:
          "You are a research assistant. Given excerpts from a document, propose a concise, descriptive title (max 120 characters). Reply with ONLY the title, no quotes or extra text.",
      },
      {
        role: "user",
        content: `Here are excerpts from a PDF document:\n\n${sample}`,
      },
    ],
  });

  return response.choices[0]?.message.content?.trim() ?? "Untitled Document";
}

const ProposedChangeSchema = z.object({
  action: z.union([z.literal("CREATE"), z.literal("UPDATE")]),
  table: z.string(),
  comment: z.string(),
  fields: z
    .object({
      fieldName: z.string(),
      value: z.union([z.string(), z.number()]),
    })
    .array(),
  rowId: z.number().int().positive().optional(),
});

export type ProposedChange = z.infer<typeof ProposedChangeSchema>;

const ProposedChangesEnvelope = z.object({ changes: ProposedChangeSchema.array() });

export async function proposeChanges(
  chunks: ReadonlyArray<ChunkInput>,
  evidenceTitle: string
): Promise<ProposedChange[]> {
  const codebook = await getFullCodebook();

  const codebookText = codebook.tables
    .map((t) => {
      const cols = t.columns
        .map(
          (c) =>
            `  - ${c.name} (${c.type})${c.comment !== null ? `: ${c.comment}` : ""}`
        )
        .join("\n");
      return `Table: ${t.table}${t.tableComment !== null ? ` — ${t.tableComment}` : ""}\n${cols}`;
    })
    .join("\n\n");

  const sample = chunks
    .slice(0, 8)
    .map((c) => c.content)
    .join("\n\n---\n\n");

  const response = await openai().chat.completions.create({
    model: config.models.extraction,
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: `You are a research data analyst. Given a codebook describing a database schema and text extracted from an evidence document, propose change requests (CRs) that would update or create records in the database based on the information in the document.

Rules:
- Only propose changes that are clearly supported by the evidence text.
- Each CR should be either a CREATE (new record) or UPDATE (modify existing record).
- For UPDATE, you must specify the row ID. If you cannot determine the row ID, propose a CREATE instead.
- Include a brief comment explaining why each change is warranted.
- Be conservative — only propose changes you are confident about.
- If no changes are warranted, return an empty array.

Reply with a JSON object: { "changes": [...] } where each change has:
{
  "action": "CREATE" or "UPDATE",
  "table": "TableName",
  "comment": "Why this change is warranted",
  "fields": [{ "fieldName": "column_name", "value": "the value" }],
  "rowId": 123  // only for UPDATE
}`,
      },
      {
        role: "user",
        content: `## Codebook\n\n${codebookText}\n\n## Evidence Document: "${evidenceTitle}"\n\n${sample}`,
      },
    ],
  });

  const text = response.choices[0]?.message.content ?? "{}";
  try {
    const json: unknown = JSON.parse(text);
    const parsed = ProposedChangesEnvelope.safeParse(json);
    if (!parsed.success) {
      console.error("[evidence-ai] LLM response failed schema validation:", parsed.error.message);
      return [];
    }
    return parsed.data.changes;
  } catch {
    console.error("[evidence-ai] Failed to parse LLM response as JSON:", text);
    return [];
  }
}
