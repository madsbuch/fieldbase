/**
 * Thin LLM client factory. Most call sites talk to one of two providers:
 * OpenAI for embeddings + structured-output and Anthropic for agentic loops.
 * Both are lazily constructed so missing keys only fail when used.
 */
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.ts";

let _openai: OpenAI | null = null;
let _anthropic: Anthropic | null = null;

export function openai(): OpenAI {
  if (_openai !== null) return _openai;
  const key = process.env.OPENAI_API_KEY;
  if (key === undefined || key === "") throw new Error("OPENAI_API_KEY is not set");
  _openai = new OpenAI({ apiKey: key });
  return _openai;
}

export function anthropic(): Anthropic {
  if (_anthropic !== null) return _anthropic;
  const key = process.env.ANTHROPIC_API_KEY;
  if (key === undefined || key === "") throw new Error("ANTHROPIC_API_KEY is not set");
  _anthropic = new Anthropic({ apiKey: key });
  return _anthropic;
}

export async function embed(input: string): Promise<number[]> {
  const res = await openai().embeddings.create({
    model: config.models.embedding,
    input,
    dimensions: config.models.embeddingDimensions,
  });
  const data = res.data[0];
  if (data === undefined) throw new Error("No embedding returned");
  return data.embedding;
}
