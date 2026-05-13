/**
 * LM Studio adapter — talks to a locally-running LM Studio instance over its
 * OpenAI-compatible REST API. Mechanically identical to the OpenAI adapter
 * with a different default base URL, an optional/ignored API key, and
 * dynamic model discovery via /v1/models.
 *
 * The model list a user can pick from depends on what they have loaded in
 * LM Studio at the moment, so `meta.models` is intentionally empty — the
 * UI fetches the live list via `listModels`.
 */
import OpenAI from "openai";
import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ChatStreamEvent,
  ChatToolCall,
  LlmClient,
  ProviderAdapter,
  ProviderModel,
  ValidationResult,
} from "./types.ts";
import { registerProvider } from "./registry.ts";
import { openaiChatStream } from "./openai.ts";

interface LmStudioConfig {
  baseUrl: string;
  apiKey: string;
}

const DEFAULT_BASE_URL = "http://localhost:1234/v1";

function parseConfig(raw: Record<string, unknown>): LmStudioConfig {
  const baseUrl = typeof raw["baseUrl"] === "string" && raw["baseUrl"] !== ""
    ? (raw["baseUrl"] as string)
    : DEFAULT_BASE_URL;
  // LM Studio accepts any non-empty bearer string by default; use a sentinel
  // when the user hasn't set one so the SDK is happy.
  const apiKey = typeof raw["apiKey"] === "string" && raw["apiKey"] !== ""
    ? (raw["apiKey"] as string)
    : "lm-studio";
  return { baseUrl, apiKey };
}

function toOpenAIMessage(m: ChatMessage): OpenAI.Chat.Completions.ChatCompletionMessageParam {
  if (m.role === "tool") {
    return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content ?? "" };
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

class LmStudioClient implements LlmClient {
  readonly providerKind = "lmstudio";
  private readonly client: OpenAI;

  constructor(readonly providerId: number, cfg: LmStudioConfig) {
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
    if (choice === undefined) throw new Error("LM Studio returned no choices");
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
}

export const lmstudioAdapter: ProviderAdapter = {
  meta: {
    kind: "lmstudio",
    label: "LM Studio (local)",
    description:
      "Local LLM served by LM Studio's OpenAI-compatible API. Loaded models are discovered dynamically; whatever shows under 'Local Models' in LM Studio appears in the picker.",
    fields: [
      {
        key: "baseUrl",
        label: "Base URL",
        type: "string",
        required: false,
        placeholder: DEFAULT_BASE_URL,
        description: "Default points at the standard LM Studio port. Change if you've moved the server.",
      },
      {
        key: "apiKey",
        label: "API key (optional)",
        type: "password",
        required: false,
        description: "LM Studio doesn't authenticate by default. Set this only if you've fronted it with a proxy that does.",
      },
    ],
    models: [], // Discovered live via listModels.
    supportsEmbeddings: false,
    supportsTools: true,
  },
  validateConfig(): ValidationResult {
    // Both fields are optional; defaults make any config valid.
    return { ok: true };
  },
  createClient(providerId, raw) {
    return new LmStudioClient(providerId, parseConfig(raw));
  },
  async testConnection(raw) {
    const cfg = parseConfig(raw);
    try {
      const client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl });
      const res = await client.models.list();
      if (res.data.length === 0) {
        return {
          ok: false,
          error: "Reached LM Studio but no models are loaded. Load one in LM Studio first.",
        };
      }
      return { ok: true };
    } catch (e) {
      const msg = (e as Error).message;
      // Surface the actionable case: LM Studio not running.
      if (msg.includes("ECONNREFUSED") || msg.includes("fetch failed")) {
        return {
          ok: false,
          error: `Couldn't reach ${cfg.baseUrl}. Is LM Studio running with the server enabled?`,
        };
      }
      return { ok: false, error: msg };
    }
  },
  async listModels(raw): Promise<ProviderModel[]> {
    const cfg = parseConfig(raw);
    const client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl });
    const res = await client.models.list();
    return res.data.map((m) => ({ id: m.id, label: m.id, kind: "chat" as const }));
  },
};

registerProvider(lmstudioAdapter);
