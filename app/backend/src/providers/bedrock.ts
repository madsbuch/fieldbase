/**
 * AWS Bedrock adapter via the Converse API. Bedrock unifies Claude, Llama,
 * Mistral, and others under a single shape — so we target Converse rather
 * than per-model invoke routes.
 *
 * Config:
 *   - region          (required, e.g. "us-east-1")
 *   - accessKeyId     (optional — falls back to the standard AWS chain)
 *   - secretAccessKey (optional — paired with accessKeyId)
 *   - sessionToken    (optional — STS / SSO)
 *
 * Leaving the static creds blank lets the SDK pick up IRSA, instance-profile,
 * SSO, or env-var credentials — the right behavior in cloud deployments.
 */
import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ChatToolCall,
  LlmClient,
  ProviderAdapter,
  ValidationResult,
} from "./types.ts";
import { registerProvider } from "./registry.ts";

// Lazy import: the AWS SDK is heavy. We only require it when a Bedrock
// provider is actually used.
type BedrockRuntimeClient = unknown;

interface BedrockConfig {
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
}

function parseConfig(raw: Record<string, unknown>): BedrockConfig | null {
  const region = raw["region"];
  if (typeof region !== "string" || region === "") return null;
  const accessKeyId = typeof raw["accessKeyId"] === "string" && raw["accessKeyId"] !== ""
    ? (raw["accessKeyId"] as string) : undefined;
  const secretAccessKey = typeof raw["secretAccessKey"] === "string" && raw["secretAccessKey"] !== ""
    ? (raw["secretAccessKey"] as string) : undefined;
  const sessionToken = typeof raw["sessionToken"] === "string" && raw["sessionToken"] !== ""
    ? (raw["sessionToken"] as string) : undefined;
  return { region, accessKeyId, secretAccessKey, sessionToken };
}

// Bedrock Converse message format. We keep these typed loosely because the
// SDK types live behind a dynamic import; the conversions below are
// schema-equivalent to the typed shapes.
interface BedrockToolUseBlock {
  toolUse: { toolUseId: string; name: string; input: unknown };
}
interface BedrockToolResultBlock {
  toolResult: { toolUseId: string; content: Array<{ text?: string; json?: unknown }> };
}
interface BedrockTextBlock { text: string }
type BedrockContentBlock = BedrockTextBlock | BedrockToolUseBlock | BedrockToolResultBlock;
interface BedrockMessage { role: "user" | "assistant"; content: BedrockContentBlock[] }

function isToolUse(b: BedrockContentBlock): b is BedrockToolUseBlock {
  return typeof (b as BedrockToolUseBlock).toolUse === "object";
}
function isText(b: BedrockContentBlock): b is BedrockTextBlock {
  return typeof (b as BedrockTextBlock).text === "string";
}

/**
 * Translate normalized ChatMessages → Bedrock Converse messages + system
 * blocks. Bedrock requires system prompts in a separate `system` array and
 * does not have a "tool" role — tool results ride on the next user message
 * as a `toolResult` content block.
 */
function toBedrockTurns(messages: readonly ChatMessage[]): {
  system: { text: string }[];
  turns: BedrockMessage[];
} {
  const system: { text: string }[] = [];
  const turns: BedrockMessage[] = [];

  for (const m of messages) {
    if (m.role === "system") {
      if (m.content !== null && m.content !== "") system.push({ text: m.content });
      continue;
    }
    if (m.role === "tool") {
      // Append a toolResult block to the most recent user message, or open
      // a new user turn if the last turn was assistant.
      const block: BedrockToolResultBlock = {
        toolResult: {
          toolUseId: m.toolCallId ?? "",
          content: [{ text: m.content ?? "" }],
        },
      };
      const last = turns[turns.length - 1];
      if (last !== undefined && last.role === "user") {
        last.content.push(block);
      } else {
        turns.push({ role: "user", content: [block] });
      }
      continue;
    }
    if (m.role === "assistant") {
      const content: BedrockContentBlock[] = [];
      if (m.content !== null && m.content !== "") content.push({ text: m.content });
      for (const tc of m.toolCalls ?? []) {
        let input: unknown = {};
        try { input = JSON.parse(tc.function.arguments); } catch { input = tc.function.arguments; }
        content.push({ toolUse: { toolUseId: tc.id, name: tc.function.name, input } });
      }
      turns.push({ role: "assistant", content });
      continue;
    }
    // user
    turns.push({ role: "user", content: [{ text: m.content ?? "" }] });
  }
  return { system, turns };
}

function fromBedrockResponse(output: {
  message?: BedrockMessage;
  stopReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
}): ChatResponse {
  const blocks = output.message?.content ?? [];
  const text = blocks.filter(isText).map((b) => b.text).join("");
  const toolCalls: ChatToolCall[] = blocks.filter(isToolUse).map((b) => ({
    id: b.toolUse.toolUseId,
    function: {
      name: b.toolUse.name,
      arguments: JSON.stringify(b.toolUse.input ?? {}),
    },
  }));
  const finishMap: Record<string, ChatResponse["finishReason"]> = {
    end_turn: "stop",
    tool_use: "tool_calls",
    max_tokens: "length",
    stop_sequence: "stop",
    content_filtered: "error",
    guardrail_intervened: "error",
  };
  const message: ChatMessage = {
    role: "assistant",
    content: text === "" ? null : text,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
  return {
    message,
    usage: {
      promptTokens: output.usage?.inputTokens ?? 0,
      completionTokens: output.usage?.outputTokens ?? 0,
      totalTokens: output.usage?.totalTokens ?? 0,
    },
    finishReason: finishMap[output.stopReason ?? "end_turn"] ?? "stop",
  };
}

class BedrockClient implements LlmClient {
  readonly providerKind = "bedrock";
  private readonly cfg: BedrockConfig;
  private clientPromise: Promise<BedrockRuntimeClient> | null = null;

  constructor(readonly providerId: number, cfg: BedrockConfig) {
    this.cfg = cfg;
  }

  /**
   * Lazily import the AWS SDK so `bun install` doesn't have to pull it
   * down on installs that never enable Bedrock.
   */
  private async getClient(): Promise<{
    client: BedrockRuntimeClient;
    ConverseCommand: new (input: unknown) => unknown;
  }> {
    if (this.clientPromise === null) {
      this.clientPromise = (async () => {
        const mod = await import("@aws-sdk/client-bedrock-runtime");
        const { BedrockRuntimeClient: Ctor } = mod as unknown as {
          BedrockRuntimeClient: new (cfg: Record<string, unknown>) => BedrockRuntimeClient;
        };
        const credentials = this.cfg.accessKeyId !== undefined && this.cfg.secretAccessKey !== undefined
          ? {
              accessKeyId: this.cfg.accessKeyId,
              secretAccessKey: this.cfg.secretAccessKey,
              ...(this.cfg.sessionToken !== undefined ? { sessionToken: this.cfg.sessionToken } : {}),
            }
          : undefined;
        return new Ctor({ region: this.cfg.region, credentials });
      })();
    }
    const client = await this.clientPromise;
    const mod = await import("@aws-sdk/client-bedrock-runtime");
    const { ConverseCommand } = mod as unknown as {
      ConverseCommand: new (input: unknown) => unknown;
    };
    return { client, ConverseCommand };
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const { client, ConverseCommand } = await this.getClient();
    const { system, turns } = toBedrockTurns(req.messages);
    const toolConfig = req.tools && req.tools.length > 0
      ? {
          tools: req.tools.map((t) => ({
            toolSpec: {
              name: t.name,
              description: t.description,
              inputSchema: { json: t.parameters },
            },
          })),
        }
      : undefined;
    const input: Record<string, unknown> = {
      modelId: req.model,
      messages: turns,
      ...(system.length > 0 ? { system } : {}),
      ...(toolConfig !== undefined ? { toolConfig } : {}),
      inferenceConfig: {
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.maxTokens !== undefined ? { maxTokens: req.maxTokens } : {}),
      },
    };
    const cmd = new ConverseCommand(input);
    const { send } = client as { send: (cmd: unknown) => Promise<unknown> };
    const res = (await send.call(client, cmd)) as {
      output?: { message?: BedrockMessage };
      stopReason?: string;
      usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
    };
    return fromBedrockResponse({
      message: res.output?.message,
      stopReason: res.stopReason,
      usage: res.usage,
    });
  }
}

export const bedrockAdapter: ProviderAdapter = {
  meta: {
    kind: "bedrock",
    label: "AWS Bedrock",
    description: "Anthropic Claude, Meta Llama, and other models hosted on AWS. Uses the Converse API.",
    fields: [
      { key: "region", label: "Region", type: "string", required: true, placeholder: "us-east-1" },
      { key: "accessKeyId", label: "Access key ID", type: "string", required: false, description: "Leave blank to use the default AWS credential chain (env, IAM role, SSO)." },
      { key: "secretAccessKey", label: "Secret access key", type: "password", required: false },
      { key: "sessionToken", label: "Session token", type: "password", required: false, description: "STS-issued sessions only." },
    ],
    models: [
      { id: "anthropic.claude-opus-4-20250514-v1:0", label: "Claude Opus 4", kind: "chat" },
      { id: "anthropic.claude-sonnet-4-20250514-v1:0", label: "Claude Sonnet 4", kind: "chat" },
      { id: "anthropic.claude-3-7-sonnet-20250219-v1:0", label: "Claude 3.7 Sonnet", kind: "chat" },
      { id: "anthropic.claude-3-5-sonnet-20241022-v2:0", label: "Claude 3.5 Sonnet v2", kind: "chat" },
      { id: "anthropic.claude-3-5-haiku-20241022-v1:0", label: "Claude 3.5 Haiku", kind: "chat" },
      { id: "meta.llama3-3-70b-instruct-v1:0", label: "Llama 3.3 70B Instruct", kind: "chat" },
      { id: "mistral.mistral-large-2407-v1:0", label: "Mistral Large", kind: "chat" },
    ],
    supportsEmbeddings: false,
    supportsTools: true,
  },
  validateConfig(raw): ValidationResult {
    const cfg = parseConfig(raw);
    if (cfg === null) return { ok: false, error: "region is required" };
    if (cfg.accessKeyId !== undefined && cfg.secretAccessKey === undefined) {
      return { ok: false, error: "secretAccessKey is required when accessKeyId is set" };
    }
    return { ok: true };
  },
  createClient(providerId, raw) {
    const cfg = parseConfig(raw);
    if (cfg === null) throw new Error("Bedrock provider misconfigured: region required");
    return new BedrockClient(providerId, cfg);
  },
  async testConnection(raw) {
    const cfg = parseConfig(raw);
    if (cfg === null) return { ok: false, error: "region is required" };
    try {
      // Issue a tiny Converse call with a single-token cap. If credentials
      // or region are wrong the SDK throws synchronously.
      const client = new BedrockClient(-1, cfg);
      await client.chat({
        model: "anthropic.claude-3-5-haiku-20241022-v1:0",
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 1,
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
};

registerProvider(bedrockAdapter);
