/**
 * Workbench chat HTTP surface.
 *
 *   GET    /api/chat/tools                       — tools the agent can call
 *   GET    /api/chat/sessions                    — list sessions (newest first)
 *   POST   /api/chat/sessions                    — create new session
 *   GET    /api/chat/sessions/:id                — session metadata
 *   GET    /api/chat/sessions/:id/messages       — full persisted transcript
 *   PATCH  /api/chat/sessions/:id                — rename
 *   DELETE /api/chat/sessions/:id                — delete (cascades messages)
 *   POST   /api/chat/sessions/:id/messages       — stream a new user turn
 *                                                  (NDJSON: one ChatEvent per line)
 */
import { Elysia, t } from "elysia";
import {
  createChatSession,
  deleteChatSession,
  getChatMessages,
  getChatSession,
  listChatSessions,
  listChatTools,
  streamChatTurn,
  updateChatSession,
} from "../services/chat.service.ts";
import type { AuthUser } from "../auth.ts";

function user(ctx: unknown): AuthUser {
  if (typeof ctx === "object" && ctx !== null && "user" in ctx) {
    return (ctx as { user: AuthUser }).user;
  }
  throw new Error("Unauthorized");
}

export const chatRoutes = new Elysia()
  .get("/api/chat/tools", () => ({ tools: listChatTools() }))
  .get("/api/chat/sessions", () => listChatSessions())
  .post(
    "/api/chat/sessions",
    (ctx) => {
      const u = user(ctx);
      const body = ctx.body ?? {};
      return createChatSession({
        tokenProviderId: body.tokenProviderId ?? null,
        title: body.title ?? null,
        initiatedByUserId: u.id,
        initiatedByEmail: u.email,
      });
    },
    {
      // NB: `model` is intentionally absent from the create body. The model is
      // owned by the token provider — see skills/working-with-model-providers.md.
      body: t.Optional(
        t.Object({
          tokenProviderId: t.Optional(t.Union([t.Number(), t.Null()])),
          title: t.Optional(t.Union([t.String(), t.Null()])),
        }),
      ),
    },
  )
  .get(
    "/api/chat/sessions/:id",
    async ({ params }) => {
      const session = await getChatSession(Number(params.id));
      if (session === null) throw new Error("Chat session not found");
      return session;
    },
    { params: t.Object({ id: t.String() }) },
  )
  .get(
    "/api/chat/sessions/:id/messages",
    ({ params }) => getChatMessages(Number(params.id)),
    { params: t.Object({ id: t.String() }) },
  )
  .patch(
    "/api/chat/sessions/:id",
    async ({ params, body }) => {
      await updateChatSession(Number(params.id), {
        title: body.title,
        tokenProviderId: body.tokenProviderId,
      });
      return { ok: true as const };
    },
    {
      params: t.Object({ id: t.String() }),
      // `model` is NOT patchable. It's derived from the provider at first turn
      // and frozen for the lifetime of the chat. The provider itself can only
      // be swapped before any messages exist (enforced in the service).
      body: t.Object({
        title: t.Optional(t.String({ minLength: 1 })),
        tokenProviderId: t.Optional(t.Union([t.Number(), t.Null()])),
      }),
    },
  )
  .delete(
    "/api/chat/sessions/:id",
    async ({ params }) => {
      await deleteChatSession(Number(params.id));
      return { ok: true as const };
    },
    { params: t.Object({ id: t.String() }) },
  )
  .post(
    "/api/chat/sessions/:id/messages",
    ({ params, body, request }) => {
      const sessionId = Number(params.id);
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const encoder = new TextEncoder();
          const send = (line: object): void => {
            controller.enqueue(encoder.encode(JSON.stringify(line) + "\n"));
          };
          // If the client disconnects, abort the loop. The provider stream
          // honors AbortSignal via the OpenAI SDK; the for-await unwinds.
          const aborted = { value: false };
          request.signal.addEventListener("abort", () => {
            aborted.value = true;
          });
          try {
            for await (const evt of streamChatTurn({
              sessionId,
              userMessage: body.message,
              maxSteps: body.maxSteps,
            })) {
              if (aborted.value) break;
              send(evt);
            }
          } catch (e) {
            send({
              type: "done",
              finishReason: "error",
              error: (e as Error).message,
              usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            });
          } finally {
            controller.close();
          }
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "application/x-ndjson",
          "Cache-Control": "no-cache",
          "X-Accel-Buffering": "no",
        },
      });
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        message: t.String({ minLength: 1 }),
        maxSteps: t.Optional(t.Number()),
      }),
    },
  );
