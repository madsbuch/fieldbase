/**
 * Workbench chat — leftmost nav tab. A streaming, tool-calling agent the user
 * can drive against the workspace.
 *
 * UI shape:
 *   - left rail: list of persisted ChatSessions (newest first), "New chat" button
 *   - right pane: transcript of the active session + a composer at the bottom
 *
 * Streaming: each send POSTs to /api/chat/sessions/:id/messages and consumes the
 * NDJSON body event-by-event. Assistant text appears character-by-character via
 * `text_delta` events; tool calls + their results pop in as `assistant_message`
 * and `tool_message` rows. The persisted state is the source of truth — a hard
 * refresh mid-stream loads whatever's already been written.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  api,
  consumeChatStream,
  type ChatEvent,
  type ChatSession,
  type ChatStoredMessage,
  type ChatToolCall,
} from "../../api";

/** One pickable entry — one per configured provider. The provider row owns the
 *  model name (`defaultModel`); the chat just records `(providerId, model)`. */
interface ModelChoice {
  providerId: number;
  providerName: string;
  modelId: string;
}

export function ChatPage() {
  const qc = useQueryClient();
  const [activeId, setActiveId] = useState<number | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const { data: sessions = [] } = useQuery({
    queryKey: ["chat", "sessions"],
    queryFn: () => api.chat.listSessions(),
  });

  const { data: toolsData } = useQuery({
    queryKey: ["chat", "tools"],
    queryFn: () => api.chat.tools(),
  });

  // One pickable entry per enabled provider. The model lives on the provider
  // itself (`defaultModel`); if you want a different model, configure another
  // provider. Providers without a defaultModel set are skipped here — they
  // can't be used for chat until Settings → Token providers fills that in.
  const { data: providers = [] } = useQuery({
    queryKey: ["token-providers", "list"],
    queryFn: () => api.tokenProviders.list(),
  });
  const modelChoices = useMemo<ModelChoice[]>(
    () =>
      providers
        .filter((p) => p.enabled && p.defaultModel !== null && p.defaultModel !== "")
        .map((p) => ({
          providerId: p.id,
          providerName: p.name,
          modelId: p.defaultModel ?? "",
        })),
    [providers],
  );

  const { data: messages = [], refetch: refetchMessages } = useQuery({
    queryKey: ["chat", "messages", activeId],
    queryFn: () =>
      activeId === null
        ? Promise.resolve<ChatStoredMessage[]>([])
        : api.chat.listMessages(activeId),
    enabled: activeId !== null,
  });

  // Auto-select the most recent session, or create one if none exist.
  useEffect(() => {
    if (activeId !== null) return;
    if (sessions.length > 0) {
      const first = sessions[0];
      if (first !== undefined) setActiveId(first.id);
      return;
    }
  }, [sessions, activeId]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollerRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [messages, streamingText, busy]);

  const newSession = useCallback(async () => {
    const s = await api.chat.createSession({});
    setActiveId(s.id);
    setStreamingText("");
    setError(null);
    await qc.invalidateQueries({ queryKey: ["chat", "sessions"] });
  }, [qc]);

  const removeSession = useCallback(
    async (id: number) => {
      await api.chat.remove(id);
      if (activeId === id) setActiveId(null);
      await qc.invalidateQueries({ queryKey: ["chat", "sessions"] });
    },
    [qc, activeId],
  );

  const changeModel = useCallback(
    async (sessionId: number, choice: ModelChoice) => {
      // The model itself is owned by the provider — we only PATCH the provider
      // pin. The backend snapshots the provider's model onto the session row.
      // This call is also rejected by the backend if the session already has
      // any messages (research-integrity lock).
      await api.chat.update(sessionId, { tokenProviderId: choice.providerId });
      await qc.invalidateQueries({ queryKey: ["chat", "sessions"] });
    },
    [qc],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
  }, []);

  const send = useCallback(async () => {
    const text = input.trim();
    if (text === "" || busy) return;
    setError(null);
    setBusy(true);
    setStreamingText("");
    const controller = new AbortController();
    abortRef.current = controller;
    let inputCleared = false;
    try {
      let sessionId = activeId;
      if (sessionId === null) {
        const s = await api.chat.createSession({});
        sessionId = s.id;
        setActiveId(sessionId);
        await qc.invalidateQueries({ queryKey: ["chat", "sessions"] });
      }
      // Only clear once we've committed to sending; if createSession threw,
      // the user still has their draft.
      setInput("");
      inputCleared = true;
      const res = await api.chat.streamTurn(sessionId, { message: text }, controller.signal);
      let acc = "";
      for await (const evt of consumeChatStream(res)) {
        await handleEvent(evt);
        if (evt.type === "text_delta") {
          acc += evt.delta;
          setStreamingText(acc);
        }
        if (evt.type === "assistant_message") {
          acc = "";
          setStreamingText("");
        }
        if (evt.type === "done") {
          if (evt.finishReason === "error" && evt.error !== undefined) setError(evt.error);
          else if (evt.finishReason === "max_steps") setError("Stopped after hitting the tool-call step cap.");
        }
      }
    } catch (e) {
      const err = e as Error;
      if (err.name !== "AbortError") setError(err.message);
      // Restore the draft so the user can retry without re-typing.
      if (!inputCleared) setInput(text);
    } finally {
      setBusy(false);
      abortRef.current = null;
      void refetchMessages();
      void qc.invalidateQueries({ queryKey: ["chat", "sessions"] });
    }

    async function handleEvent(evt: ChatEvent): Promise<void> {
      if (
        evt.type === "user_message" ||
        evt.type === "assistant_message" ||
        evt.type === "tool_message"
      ) {
        await refetchMessages();
      }
    }
  }, [input, busy, activeId, qc, refetchMessages]);

  return (
    <div className="flex h-[calc(100vh-7rem)] -m-6">
      <Sidebar
        sessions={sessions}
        activeId={activeId}
        onSelect={(id) => {
          setActiveId(id);
          setStreamingText("");
          setError(null);
        }}
        onNew={() => void newSession()}
        onDelete={(id) => void removeSession(id)}
      />
      <div className="flex flex-1 flex-col">
        <Header
          session={sessions.find((s) => s.id === activeId) ?? null}
          tools={toolsData?.tools ?? []}
          modelChoices={modelChoices}
          onChangeModel={changeModel}
          // Lock only once a real assistant turn has landed. A user message
          // from a failed attempt doesn't lock — see the freeze rule in
          // skills/working-with-model-providers.md.
          locked={messages.some((m) => m.role === "assistant")}
        />

        <div ref={scrollerRef} className="flex-1 overflow-y-auto px-6 py-4 space-y-3 bg-slate-50">
          {activeId === null ? <EmptyState tools={toolsData?.tools ?? []} /> : null}
          {activeId !== null
            ? messages.map((m) => <MessageView key={m.id} message={m} />)
            : null}
          {streamingText !== "" ? (
            <div className="max-w-3xl rounded-lg bg-white border border-slate-200 px-3 py-2 text-sm">
              <Markdown text={streamingText} />
              <span className="ml-1 inline-block h-3 w-1 animate-pulse bg-slate-400 align-middle" />
            </div>
          ) : null}
          {busy && streamingText === "" ? (
            <div className="text-xs text-slate-400 italic">Thinking…</div>
          ) : null}
          {error !== null ? (
            <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 whitespace-pre-wrap">
              {error}
            </div>
          ) : null}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="border-t border-slate-200 bg-white px-6 py-3 flex items-end gap-2"
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder="Ask about your data, query a table, create a view…"
            rows={2}
            className="flex-1 resize-none rounded border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-slate-400"
            disabled={busy}
          />
          {busy ? (
            <button
              type="button"
              onClick={stop}
              className="rounded bg-slate-200 px-4 py-2 text-sm text-slate-900"
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={input.trim() === ""}
              className="rounded bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
            >
              Send
            </button>
          )}
        </form>
      </div>
    </div>
  );
}

function Sidebar({
  sessions,
  activeId,
  onSelect,
  onNew,
  onDelete,
}: {
  sessions: ChatSession[];
  activeId: number | null;
  onSelect: (id: number) => void;
  onNew: () => void;
  onDelete: (id: number) => void;
}) {
  return (
    <aside className="w-64 border-r border-slate-200 bg-white flex flex-col">
      <button
        type="button"
        onClick={onNew}
        className="m-3 rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800"
      >
        + New chat
      </button>
      <div className="flex-1 overflow-y-auto">
        {sessions.length === 0 ? (
          <div className="px-3 py-2 text-xs text-slate-400">No chats yet.</div>
        ) : null}
        <ul className="space-y-0.5 px-2 pb-3">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onSelect(s.id)}
                className={
                  "flex-1 min-w-0 rounded px-2 py-1.5 text-left text-sm " +
                  (s.id === activeId
                    ? "bg-slate-100 text-slate-900"
                    : "text-slate-600 hover:bg-slate-50")
                }
                title={s.title}
              >
                <div className="truncate">{s.title}</div>
                <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                  <span className="truncate font-mono" title={s.model}>
                    {s.model === "" ? "(default)" : s.model}
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>{formatRelative(s.lastMessageAt)}</span>
                </div>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirm(`Delete chat "${s.title}"?`)) onDelete(s.id);
                }}
                className="shrink-0 px-2 py-1.5 text-[10px] text-slate-400 hover:text-red-600"
              >
                delete
              </button>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

function Header({
  session,
  tools,
  modelChoices,
  onChangeModel,
  locked,
}: {
  session: ChatSession | null;
  tools: Array<{ name: string; description: string }>;
  modelChoices: ModelChoice[];
  onChangeModel: (sessionId: number, choice: ModelChoice) => Promise<void>;
  locked: boolean;
}) {
  return (
    <div className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-2">
      <div className="text-sm font-medium text-slate-700">
        {session !== null ? session.title : "Workbench chat"}
      </div>
      <div className="flex items-center gap-3 text-xs text-slate-500">
        {session !== null ? (
          <ModelPicker
            session={session}
            choices={modelChoices}
            onChange={onChangeModel}
            locked={locked}
          />
        ) : null}
        <ToolsSummary tools={tools} />
      </div>
    </div>
  );
}

function ModelPicker({
  session,
  choices,
  onChange,
  locked,
}: {
  session: ChatSession;
  choices: ModelChoice[];
  onChange: (sessionId: number, choice: ModelChoice) => Promise<void>;
  locked: boolean;
}) {
  // Each enabled provider contributes exactly one entry (its `defaultModel`).
  // `locked` is true once the session has any persisted messages — the model
  // is frozen for the lifetime of the conversation to preserve research
  // integrity (see skills/working-with-model-providers.md).
  const selectedKey =
    session.tokenProviderId !== null ? String(session.tokenProviderId) : "";

  // Once locked, render the historical snapshot as a static badge — no select,
  // nothing to misclick.
  if (locked) {
    return (
      <span
        className="font-mono text-slate-700"
        title="Model is locked for the lifetime of this chat. Start a new chat to use a different model."
      >
        🔒 {session.model === "" ? "(default)" : session.model}
      </span>
    );
  }

  if (choices.length === 0) {
    return (
      <span className="font-mono text-slate-400" title="No enabled token providers with a default model">
        no providers
      </span>
    );
  }

  const hasMatch = choices.some((c) => c.providerId === session.tokenProviderId);

  return (
    <label className="flex items-center gap-1">
      <span className="sr-only">Provider</span>
      <select
        className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-mono text-slate-700 hover:border-slate-300 focus:outline-none focus:ring-1 focus:ring-slate-400"
        value={hasMatch ? selectedKey : "__placeholder__"}
        onChange={(e) => {
          const key = e.currentTarget.value;
          const next = choices.find((c) => String(c.providerId) === key);
          if (next !== undefined) void onChange(session.id, next);
        }}
      >
        {/* If the session points at a provider that no longer matches (deleted,
            disabled, or never picked), surface the stored value as a disabled
            placeholder so we don't silently snap to a different provider. */}
        {hasMatch ? null : (
          <option value="__placeholder__" disabled>
            {session.model === "" ? "(default)" : session.model}
          </option>
        )}
        {choices.map((c) => (
          <option key={c.providerId} value={String(c.providerId)}>
            {c.providerName} · {c.modelId}
          </option>
        ))}
      </select>
    </label>
  );
}


function MessageView({ message }: { message: ChatStoredMessage }) {
  if (message.role === "tool") return <ToolResultMessage message={message} />;
  if (message.role === "assistant") return <AssistantMessage message={message} />;
  if (message.role === "user") return <UserMessage message={message} />;
  return null;
}

function UserMessage({ message }: { message: ChatStoredMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-2xl rounded-lg bg-slate-900 px-3 py-2 text-sm text-white whitespace-pre-wrap">
        {message.content}
      </div>
    </div>
  );
}

function AssistantMessage({ message }: { message: ChatStoredMessage }) {
  const calls: ChatToolCall[] = message.toolCalls ?? [];
  return (
    <div className="space-y-2">
      {message.content !== null && message.content !== "" ? (
        <div className="max-w-3xl rounded-lg bg-white border border-slate-200 px-3 py-2 text-sm">
          <Markdown text={message.content} />
        </div>
      ) : null}
      {calls.map((c) => (
        <div
          key={c.id}
          className="max-w-3xl rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs"
        >
          <div className="text-slate-500">→ {c.function.name}</div>
          <pre className="mt-1 whitespace-pre-wrap break-all text-slate-700">
            {formatArgs(c.function.arguments)}
          </pre>
        </div>
      ))}
    </div>
  );
}

function ToolResultMessage({ message }: { message: ChatStoredMessage }) {
  return (
    <details className="max-w-3xl rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs">
      <summary className="cursor-pointer text-slate-500">
        ← {message.name ?? "tool"} result
      </summary>
      <pre className="mt-1 whitespace-pre-wrap break-all text-slate-700">
        {prettyJson(message.content)}
      </pre>
    </details>
  );
}

function EmptyState({ tools }: { tools: Array<{ name: string; description: string }> }) {
  return (
    <div className="max-w-2xl mx-auto mt-6 rounded-lg border border-slate-200 bg-white p-5 text-sm text-slate-600 space-y-3">
      <div className="font-medium text-slate-800">Workbench chat</div>
      <p>
        A read-mostly assistant for your workspace. It can list and inspect change requests,
        read the codebook and schema, run SELECT queries, and create saved views. It cannot
        modify data.
      </p>
      <div>
        <div className="font-medium text-slate-700 mb-1">Available tools</div>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          {tools.map((t) => (
            <li key={t.name}>
              <span className="font-mono text-slate-800">{t.name}</span>
              <span className="text-slate-500"> — {t.description}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-xs text-slate-400">Type a message below to start a new chat.</p>
    </div>
  );
}

function ToolsSummary({ tools }: { tools: Array<{ name: string; description: string }> }) {
  const summary = useMemo(() => `${tools.length} tools`, [tools.length]);
  return <span title={tools.map((t) => t.name).join(", ")}>{summary}</span>;
}

function formatArgs(raw: string): string {
  if (raw === "") return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function prettyJson(raw: string | null): string {
  if (raw === null) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/**
 * Render assistant text as GitHub-flavored markdown. The Tailwind v4 typography
 * plugin isn't enabled in this project, so we style elements via per-element
 * `components` overrides — kept light to match the rest of the chat panel.
 */
function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown-body text-sm leading-relaxed space-y-2 [&_*:first-child]:mt-0 [&_*:last-child]:mb-0">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: (p) => <h1 className="text-base font-semibold mt-3 mb-1" {...p} />,
          h2: (p) => <h2 className="text-sm font-semibold mt-3 mb-1" {...p} />,
          h3: (p) => <h3 className="text-sm font-semibold mt-2 mb-1" {...p} />,
          h4: (p) => <h4 className="text-sm font-semibold mt-2 mb-1" {...p} />,
          p: (p) => <p className="my-1.5" {...p} />,
          ul: (p) => <ul className="list-disc pl-5 my-1.5 space-y-0.5" {...p} />,
          ol: (p) => <ol className="list-decimal pl-5 my-1.5 space-y-0.5" {...p} />,
          li: (p) => <li className="leading-relaxed" {...p} />,
          a: ({ href, ...rest }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 underline hover:text-blue-800"
              {...rest}
            />
          ),
          strong: (p) => <strong className="font-semibold" {...p} />,
          em: (p) => <em className="italic" {...p} />,
          blockquote: (p) => (
            <blockquote
              className="border-l-2 border-slate-300 pl-3 my-2 text-slate-600 italic"
              {...p}
            />
          ),
          hr: () => <hr className="my-3 border-slate-200" />,
          table: (p) => (
            <div className="overflow-x-auto my-2">
              <table className="text-xs border-collapse border border-slate-200" {...p} />
            </div>
          ),
          thead: (p) => <thead className="bg-slate-50" {...p} />,
          th: (p) => (
            <th className="border border-slate-200 px-2 py-1 text-left font-semibold" {...p} />
          ),
          td: (p) => <td className="border border-slate-200 px-2 py-1 align-top" {...p} />,
          code: ({ className, children, ...rest }) => {
            const isBlock = (className ?? "").startsWith("language-");
            if (isBlock) {
              // Inside <pre> — let the pre handler style the wrapper.
              return (
                <code className={className} {...rest}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800"
                {...rest}
              >
                {children}
              </code>
            );
          },
          pre: (p) => (
            <pre
              className="my-2 overflow-x-auto rounded bg-slate-900 px-3 py-2 font-mono text-[12px] leading-relaxed text-slate-100"
              {...p}
            />
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function formatRelative(iso: string): string {
  const d = new Date(iso);
  const ms = Date.now() - d.getTime();
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.floor(h / 24);
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString();
}
