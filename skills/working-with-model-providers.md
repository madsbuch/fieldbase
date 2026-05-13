# Working with model providers

Architectural rules for anything that calls an LLM in Fieldbase. These are
**not** style preferences — they encode research-integrity guarantees. Anything
that contradicts them is a bug, even if it would make a UI nicer.

## Rule 1: One provider = one model

A token provider (`TokenProviders` table) speaks for **exactly one model**, named
in its `defaultModel` column. There is no "this provider's models" plural.

- If a user wants a second model, they configure a second provider.
- The kind-level static `models` list (in `ProviderKindMeta.models`) is for the
  provider-config UI only — to help the user pick a `defaultModel`. It is **not**
  a runtime menu.
- Code that enumerates `kind.models` to offer choices for an active chat is
  wrong. Use `provider.defaultModel` directly.

## Rule 2: Model is owned by the provider, not the caller

The model identifier passed to the LLM client comes from
`provider.defaultModel`. It is never:

- Set on the chat session by the user.
- Hardcoded as a fallback (`gpt-4.1-mini`, etc.) when a provider is missing.
- Picked from the kind's static model list at call time.

If the provider has no `defaultModel`, the call must fail with a clear error
telling the user to set one in Settings → Token providers. Silently picking
something is forbidden.

## Rule 3: Chats freeze their (provider, model) on first successful turn

The whole point of a chat is to reason about a coherent thread. Swapping models
mid-conversation contaminates the result. This is especially load-bearing in
Fieldbase, where chats inform research / evidence / change requests.

**Lock criterion: first assistant message.** A lone user message from a failed
attempt does NOT lock the chat — the user must be able to fix a misconfigured
provider (typo in `defaultModel`, etc.) and retry. The chat is research data
only once the model has actually replied.

Enforced by:

1. `ChatSessions.model` is a **snapshot**, written every turn until the first
   assistant reply lands, then frozen. `streamChatTurn` re-reads
   `provider.defaultModel` and overwrites `session.model` when
   `countAssistantMessages(sessionId) === 0`; after that, it sends the stored
   snapshot to the LLM and ignores any subsequent changes to the provider's
   `defaultModel`.
2. `updateChatSession` rejects a `tokenProviderId` change once
   `countAssistantMessages > 0`. Use a new chat for a new model.
3. The picker UI renders a static lock badge (`🔒 modelname`) instead of a
   `<select>` when `messages.some(m => m.role === "assistant")`.

If you find yourself thinking "let's allow the user to switch models mid-chat,
it's just one PATCH" — stop. That breaks the integrity of every analysis run on
top of the chat. Start a new chat instead.

## Rule 4: Streaming is provider-agnostic

`LlmClient.chatStream` is **optional**. The runner (`streamChatTurn` and any
future caller) must:

1. Use `chatStream` when it's defined (token-level streaming).
2. Fall back to `chat()` + a single synthetic `message_complete` event when
   it isn't.

This is what lets OpenAI-compatible providers (OpenAI, OpenRouter, Kimi,
Together, Groq, LM Studio, Ollama) all stream natively while Bedrock and any
future direct-Anthropic implementation work transparently without changes.

When adding a new provider:

- If it speaks the OpenAI Chat Completions wire format with a custom `baseUrl`,
  reuse `openaiChatStream` from `providers/openai.ts`. No new code needed.
- If it has a different wire format, implement `chat()` first and ship. Add
  `chatStream` later when there's demand — the fallback already works.

## Rule 5: Where the wiring lives

- Provider metadata + adapter: `backend/src/providers/`
- Token-provider row CRUD: `backend/src/services/token-provider.service.ts`
- Chat session lifecycle: `backend/src/services/chat.service.ts`
- Chat HTTP routes (incl. NDJSON streaming): `backend/src/routes/chat.ts`
- Workbench chat UI (picker, sidebar, transcript): `frontend/src/pages/dashboard/chat.tsx`

If you're adding a new agentic surface (not the workbench chat), reuse
`resolveClientById` / `resolveDefaultClient` and follow Rules 1–4. Don't
introduce a new model-fallback function.
