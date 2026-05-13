/**
 * Pluggable LLM token-provider abstraction.
 *
 * A *kind* (e.g. "openai", "bedrock") is a static class of provider with a
 * fixed config shape and known model list. A *provider* is a user-configured
 * instance of a kind, persisted in the TokenProviders table.
 *
 * At runtime, we read a provider row, look up its adapter by kind, and ask
 * the adapter for an LlmClient. Everything below the adapter layer talks to
 * the same LlmClient interface — adding a new kind means writing one adapter
 * file and registering it.
 *
 * Secrets live in the `config` JSON column. They're stored at rest in plain
 * text (SQLite is local; pg in web mode is a known gap — wrap with a KMS or
 * sops-style envelope when promoting to multi-tenant).
 */
export type ProviderKind = string;

export type ConfigFieldType = "string" | "password" | "select";

export interface ProviderConfigField {
  /** JSON key in the persisted config object. */
  readonly key: string;
  readonly label: string;
  readonly type: ConfigFieldType;
  readonly required: boolean;
  readonly placeholder?: string;
  readonly description?: string;
  /** When type === "select". */
  readonly options?: readonly string[];
}

export interface ProviderModel {
  /** Canonical model id passed to the provider's API. */
  readonly id: string;
  readonly label: string;
  readonly kind: "chat" | "embedding";
  readonly contextWindow?: number;
}

export interface ProviderKindMeta {
  readonly kind: ProviderKind;
  readonly label: string;
  readonly description: string;
  readonly fields: readonly ProviderConfigField[];
  readonly models: readonly ProviderModel[];
  readonly supportsEmbeddings: boolean;
  readonly supportsTools: boolean;
}

// ── Normalized chat protocol ────────────────────────────────────────────────

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ChatToolCall {
  readonly id: string;
  readonly function: { readonly name: string; readonly arguments: string };
}

export interface ChatMessage {
  readonly role: ChatRole;
  readonly content: string | null;
  readonly toolCallId?: string;
  readonly name?: string;
  readonly toolCalls?: readonly ChatToolCall[];
}

export interface ChatTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface ChatRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ChatTool[];
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export interface ChatUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

export type FinishReason = "stop" | "length" | "tool_calls" | "error";

export interface ChatResponse {
  readonly message: ChatMessage;
  readonly usage: ChatUsage;
  readonly finishReason: FinishReason;
}

// ── Client + adapter contracts ──────────────────────────────────────────────

/** Incremental chat events. Providers that don't implement `chatStream` are
 *  driven through `chat()` and emit one synthetic `message_complete`.
 *
 *  - text_delta: a chunk of assistant text (concatenate to build the message)
 *  - tool_call_delta: partial tool-call info — id, name, and JSON arguments
 *    arrive in pieces; callers accumulate by `index` until message_complete.
 *  - message_complete: the assistant turn is finalized. `message.toolCalls`
 *    (if any) is the full set the runner must dispatch before the next call.
 */
export type ChatStreamEvent =
  | { readonly type: "text_delta"; readonly delta: string }
  | {
      readonly type: "tool_call_delta";
      readonly index: number;
      readonly id?: string;
      readonly name?: string;
      readonly argumentsDelta?: string;
    }
  | {
      readonly type: "message_complete";
      readonly message: ChatMessage;
      readonly usage: ChatUsage;
      readonly finishReason: FinishReason;
    };

export interface LlmClient {
  readonly providerId: number;
  readonly providerKind: ProviderKind;
  chat(req: ChatRequest): Promise<ChatResponse>;
  /** Optional: stream a single assistant turn. Implementations emit
   *  text_delta + tool_call_delta as the wire delivers them, ending with
   *  exactly one message_complete. */
  chatStream?(req: ChatRequest): AsyncIterable<ChatStreamEvent>;
  embed?(input: string, dimensions?: number): Promise<number[]>;
}

export type ValidationResult = { ok: true } | { ok: false; error: string };

export interface ProviderAdapter {
  readonly meta: ProviderKindMeta;
  validateConfig(config: Record<string, unknown>): ValidationResult;
  createClient(providerId: number, config: Record<string, unknown>): LlmClient;
  /** Cheap connectivity check used by the "test" button in the UI. */
  testConnection?(config: Record<string, unknown>): Promise<ValidationResult>;
  /**
   * Live model discovery for providers whose available models depend on
   * runtime state (LM Studio's loaded models, Ollama's pulled models, etc).
   * When absent, the UI falls back to `meta.models`.
   */
  listModels?(config: Record<string, unknown>): Promise<ProviderModel[]>;
}

// ── DB-row shape (kept in sync with schema.*.ts manually) ───────────────────

export interface TokenProviderRow {
  readonly id: number;
  readonly name: string;
  readonly kind: ProviderKind;
  readonly config: Record<string, unknown>;
  readonly enabled: boolean;
  readonly isDefault: boolean;
  /** The single model this provider speaks for. Configured once in Settings →
   *  Token providers. A provider is one model — to use a different model,
   *  configure another provider. */
  readonly defaultModel: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Strip secrets before returning to the UI. */
export function redactConfig(
  meta: ProviderKindMeta,
  config: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of meta.fields) {
    const v = config[field.key];
    if (field.type === "password" && typeof v === "string" && v !== "") {
      out[field.key] = "••••";
    } else if (v !== undefined) {
      out[field.key] = v;
    }
  }
  return out;
}
