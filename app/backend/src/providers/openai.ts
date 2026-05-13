/**
 * OpenAI adapter — wraps the existing OpenAI SDK and normalizes its
 * chat-completion + embedding APIs to the LlmClient contract.
 *
 * Config: { apiKey, baseUrl? } — baseUrl lets the same adapter target
 * OpenAI-compatible servers (Ollama, vLLM, LiteLLM proxies).
 */
import OpenAI from "openai";
import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ChatStreamEvent,
  ChatToolCall,
  FinishReason,
  LlmClient,
  ProviderAdapter,
  ValidationResult,
} from "./types.ts";
import { registerProvider } from "./registry.ts";

interface OpenAIConfig {
  apiKey: string;
  baseUrl?: string;
}

function parseConfig(raw: Record<string, unknown>): OpenAIConfig | null {
  const apiKey = raw["apiKey"];
  if (typeof apiKey !== "string" || apiKey === "") return null;
  const baseUrl = typeof raw["baseUrl"] === "string" && raw["baseUrl"] !== ""
    ? (raw["baseUrl"] as string)
    : undefined;
  return { apiKey, baseUrl };
}

function toOpenAIMessage(m: ChatMessage): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  if (m.role === "tool") {
    return {
      role: "tool",
      tool_call_id: m.toolCallId ?? "",
      content: m.content ?? "",
    };
  }
  if (m.role === "assistant") {
    const out: OpenAI.Chat.Completions.ChatCompletionAssistantMessageParam = {
      role: "assistant",
      content: m.content,
    };
    if (m.toolCalls && m.toolCalls.length > 0) {
      out.tool_calls = m.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.function.name, arguments: tc.function.arguments },
      }));
    }
    return out;
  }
  if (m.role === "system") return { role: "system", content: m.content ?? "" };
  return { role: "user", content: m.content ?? "" };
}

function fromOpenAIMessage(
  msg: OpenAI.Chat.Completions.ChatCompletionMessage,
): ChatMessage {
  const toolCalls: ChatToolCall[] = (msg.tool_calls ?? [])
    .filter((tc): tc is OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall =>
      tc.type === "function",
    )
    .map((tc) => ({
      id: tc.id,
      function: { name: tc.function.name, arguments: tc.function.arguments },
    }));
  return {
    role: "assistant",
    content: msg.content ?? null,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

/**
 * Provider-agnostic streaming over the OpenAI Chat Completions API. Any OpenAI-
 * compatible endpoint (OpenAI, OpenRouter, Kimi, Together, Groq, LM Studio,
 * Ollama, vLLM) can reuse this — just construct an `OpenAI` SDK instance with
 * the right baseURL.
 *
 * Emits text + tool-call deltas as the wire delivers them, then a single
 * `message_complete` carrying the fully reconstructed assistant message.
 */
export async function* openaiChatStream(
  client: OpenAI,
  req: ChatRequest,
): AsyncGenerator<ChatStreamEvent> {
  const params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
    model: req.model,
    messages: req.messages.map(toOpenAIMessage),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (req.tools && req.tools.length > 0) {
    params.tools = req.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
  if (req.temperature !== undefined) params.temperature = req.temperature;
  if (req.maxTokens !== undefined) params.max_completion_tokens = req.maxTokens;

  const stream = await client.chat.completions.create(params);

  let content = "";
  const calls = new Map<number, { id?: string; name?: string; args: string }>();
  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let finishReason: FinishReason = "stop";
  const finishMap: Record<string, FinishReason> = {
    stop: "stop",
    length: "length",
    tool_calls: "tool_calls",
    function_call: "tool_calls",
    content_filter: "error",
  };

  for await (const chunk of stream) {
    const choice = chunk.choices[0];
    const delta = choice?.delta;
    if (delta?.content !== undefined && delta.content !== null && delta.content !== "") {
      content += delta.content;
      yield { type: "text_delta", delta: delta.content };
    }
    if (delta?.tool_calls !== undefined) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index;
        const entry = calls.get(idx) ?? { args: "" };
        if (typeof tc.id === "string") entry.id = tc.id;
        const fn = tc.function;
        if (fn !== undefined) {
          if (typeof fn.name === "string") entry.name = fn.name;
          if (typeof fn.arguments === "string") entry.args += fn.arguments;
        }
        calls.set(idx, entry);
        const evt: ChatStreamEvent = {
          type: "tool_call_delta",
          index: idx,
          ...(typeof tc.id === "string" ? { id: tc.id } : {}),
          ...(fn?.name !== undefined ? { name: fn.name } : {}),
          ...(typeof fn?.arguments === "string" && fn.arguments !== ""
            ? { argumentsDelta: fn.arguments }
            : {}),
        };
        yield evt;
      }
    }
    if (choice?.finish_reason !== null && choice?.finish_reason !== undefined) {
      finishReason = finishMap[choice.finish_reason] ?? "stop";
    }
    if (chunk.usage !== null && chunk.usage !== undefined) {
      usage = {
        promptTokens: chunk.usage.prompt_tokens,
        completionTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
      };
    }
  }

  const toolCalls: ChatToolCall[] = Array.from(calls.entries())
    .sort(([a], [b]) => a - b)
    .map(([, v]) => ({
      id: v.id ?? "",
      function: { name: v.name ?? "", arguments: v.args },
    }));

  const message: ChatMessage = {
    role: "assistant",
    content: content === "" ? null : content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
  yield { type: "message_complete", message, usage, finishReason };
}

class OpenAIClient implements LlmClient {
  readonly providerKind = "openai";
  private readonly client: OpenAI;

  constructor(readonly providerId: number, cfg: OpenAIConfig) {
    this.client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl });
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const params: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: req.model,
      messages: req.messages.map(toOpenAIMessage),
    };
    if (req.tools && req.tools.length > 0) {
      params.tools = req.tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    if (req.temperature !== undefined) params.temperature = req.temperature;
    if (req.maxTokens !== undefined) params.max_completion_tokens = req.maxTokens;

    const res = await this.client.chat.completions.create(params);
    const choice = res.choices[0];
    if (choice === undefined) throw new Error("OpenAI returned no choices");
    const finishMap: Record<string, ChatResponse["finishReason"]> = {
      stop: "stop",
      length: "length",
      tool_calls: "tool_calls",
      function_call: "tool_calls",
      content_filter: "error",
    };
    return {
      message: fromOpenAIMessage(choice.message),
      usage: {
        promptTokens: res.usage?.prompt_tokens ?? 0,
        completionTokens: res.usage?.completion_tokens ?? 0,
        totalTokens: res.usage?.total_tokens ?? 0,
      },
      finishReason: finishMap[choice.finish_reason ?? "stop"] ?? "stop",
    };
  }

  chatStream(req: ChatRequest): AsyncIterable<ChatStreamEvent> {
    return openaiChatStream(this.client, req);
  }

  async embed(input: string, dimensions?: number): Promise<number[]> {
    const res = await this.client.embeddings.create({
      model: "text-embedding-3-large",
      input,
      ...(dimensions !== undefined ? { dimensions } : {}),
    });
    const d = res.data[0];
    if (d === undefined) throw new Error("OpenAI returned no embedding");
    return d.embedding;
  }
}

export const openaiAdapter: ProviderAdapter = {
  meta: {
    kind: "openai",
    label: "OpenAI",
    description: "Official OpenAI API. Also works against OpenAI-compatible proxies (Ollama, LiteLLM, vLLM) via Base URL.",
    fields: [
      {
        key: "apiKey",
        label: "API key",
        type: "password",
        required: true,
        placeholder: "sk-…",
      },
      {
        key: "baseUrl",
        label: "Base URL (optional)",
        type: "string",
        required: false,
        placeholder: "https://api.openai.com/v1",
        description: "Override for OpenAI-compatible proxies. Leave blank for the official API.",
      },
    ],
    models: [
      { id: "gpt-4.1", label: "gpt-4.1", kind: "chat" },
      { id: "gpt-4.1-mini", label: "gpt-4.1-mini", kind: "chat" },
      { id: "gpt-4o", label: "gpt-4o", kind: "chat" },
      { id: "gpt-4o-mini", label: "gpt-4o-mini", kind: "chat" },
      { id: "o4-mini", label: "o4-mini (reasoning)", kind: "chat" },
      { id: "o3", label: "o3 (reasoning)", kind: "chat" },
      { id: "text-embedding-3-large", label: "text-embedding-3-large", kind: "embedding" },
      { id: "text-embedding-3-small", label: "text-embedding-3-small", kind: "embedding" },
    ],
    supportsEmbeddings: true,
    supportsTools: true,
  },
  validateConfig(raw): ValidationResult {
    const cfg = parseConfig(raw);
    if (cfg === null) return { ok: false, error: "apiKey is required" };
    return { ok: true };
  },
  createClient(providerId, raw) {
    const cfg = parseConfig(raw);
    if (cfg === null) throw new Error("OpenAI provider misconfigured: apiKey required");
    return new OpenAIClient(providerId, cfg);
  },
  async testConnection(raw) {
    const cfg = parseConfig(raw);
    if (cfg === null) return { ok: false, error: "apiKey is required" };
    try {
      const client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl });
      // List models is the cheapest authenticated call.
      await client.models.list();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  async listModels(raw) {
    const cfg = parseConfig(raw);
    if (cfg === null) return [];
    const client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl });
    const res = await client.models.list();
    return res.data.map((m) => ({ id: m.id, label: m.id, kind: "chat" as const }));
  },
};

registerProvider(openaiAdapter);
