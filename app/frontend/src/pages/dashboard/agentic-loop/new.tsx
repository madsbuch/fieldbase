/**
 * Create-loop form. Model list is driven by the chosen token provider so a
 * user can only pick a model the provider actually knows how to dispatch.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { api } from "../../../api";

const DEFAULT_SYSTEM =
  "You are an agent that runs in a loop. Use the available tools to investigate, act, or gather information. When your task is complete, call the stop_loop tool with a short reason. If you need more iterations, keep calling tools.";

export function AgenticLoopNewPage() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [systemMessage, setSystemMessage] = useState(DEFAULT_SYSTEM);
  const [userMessage, setUserMessage] = useState("");
  const [tokenProviderId, setTokenProviderId] = useState<number | "">("");
  const [model, setModel] = useState("");
  const [maxIterations, setMaxIterations] = useState(100);
  const [selectedTools, setSelectedTools] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: providers } = useQuery({
    queryKey: ["token-providers"],
    queryFn: api.tokenProviders.list,
  });
  const { data: toolsData } = useQuery({
    queryKey: ["agentic-loop-available-tools"],
    queryFn: api.agenticLoops.availableTools,
  });
  const availableTools = toolsData?.tools ?? [];

  const enabledProviders = useMemo(
    () => (providers ?? []).filter((p) => p.enabled),
    [providers],
  );

  // Models depend on the chosen provider — for LM Studio they're whatever's
  // currently loaded, so we fetch from the backend per-provider rather than
  // reading the static kind metadata.
  const { data: modelsResult } = useQuery({
    queryKey: ["token-provider-models", tokenProviderId],
    queryFn: () =>
      tokenProviderId === ""
        ? Promise.resolve({ source: "static" as const, models: [] })
        : api.tokenProviders.models(tokenProviderId),
    enabled: tokenProviderId !== "",
  });
  const chatModels = useMemo(
    () => (modelsResult?.models ?? []).filter((m) => m.kind === "chat"),
    [modelsResult],
  );

  function toggleTool(tool: string) {
    setSelectedTools((prev) => {
      const next = new Set(prev);
      if (next.has(tool)) next.delete(tool);
      else next.add(tool);
      return next;
    });
  }

  const allSelected =
    availableTools.length > 0 && selectedTools.size === availableTools.length;
  function toggleAllTools() {
    if (allSelected) setSelectedTools(new Set());
    else setSelectedTools(new Set(availableTools.map((t) => t.name)));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (tokenProviderId === "" || model === "") {
      setError("Pick a token provider and model.");
      return;
    }
    setSubmitting(true);
    try {
      const created = await api.agenticLoops.create({
        name,
        description: description === "" ? null : description,
        systemMessage,
        userMessage,
        model,
        tokenProviderId,
        allowedTools: Array.from(selectedTools),
        maxIterations,
      });
      navigate(`/dashboard/agentic-loop/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create loop");
      setSubmitting(false);
    }
  }

  const noProviders = enabledProviders.length === 0;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          to="/dashboard/agentic-loop"
          className="text-sm text-slate-500 hover:text-slate-900"
        >
          ← Back to loops
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">New agentic loop</h1>
      </div>

      {noProviders ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium">No token providers configured.</p>
          <p className="mt-1">
            Loops need a token provider to call an LLM. Add one at{" "}
            <Link
              to="/dashboard/settings/token-providers"
              className="underline font-medium"
            >
              Settings → Token providers
            </Link>{" "}
            before creating a loop.
          </p>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="space-y-5 rounded-lg border border-slate-200 bg-white p-6"
      >
        <Field label="Name">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm"
            placeholder="e.g. Evidence Enricher"
          />
        </Field>

        <Field label="Description (optional)">
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm"
          />
        </Field>

        <Field
          label="System message"
          hint="The stop_loop tool is always available — the agent calls it to terminate."
        >
          <textarea
            required
            rows={6}
            value={systemMessage}
            onChange={(e) => setSystemMessage(e.target.value)}
            className="w-full rounded border border-slate-200 px-2 py-1.5 font-mono text-sm"
          />
        </Field>

        <Field label="User message / task">
          <textarea
            required
            rows={4}
            value={userMessage}
            onChange={(e) => setUserMessage(e.target.value)}
            className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm"
            placeholder="Describe what the agent should do…"
          />
        </Field>

        <div className="grid grid-cols-2 gap-4">
          <Field label="Token provider">
            <select
              required
              value={tokenProviderId}
              onChange={(e) => {
                const nextId = e.target.value === "" ? "" : Number(e.target.value);
                setTokenProviderId(nextId);
                // Pre-fill the model field from the provider's default. The
                // user can still override before submitting.
                const provider = enabledProviders.find((p) => p.id === nextId);
                setModel(provider?.defaultModel ?? "");
              }}
              disabled={noProviders}
              className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm"
            >
              <option value="">Select…</option>
              {enabledProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.kindLabel})
                  {p.isDefault ? " · default" : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Model"
            hint={
              modelsResult?.error !== undefined
                ? `Couldn't list models live: ${modelsResult.error}`
                : modelsResult?.source === "live"
                  ? "Discovered live from the provider."
                  : tokenProviderId === ""
                    ? undefined
                    : "Pick from the list or type a model id."
            }
          >
            <input
              type="text"
              required
              list={`models-${tokenProviderId === "" ? "none" : tokenProviderId}`}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              disabled={tokenProviderId === ""}
              placeholder={chatModels[0]?.id ?? "model id"}
              className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-mono"
            />
            {tokenProviderId !== "" ? (
              <datalist id={`models-${tokenProviderId}`}>
                {chatModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </datalist>
            ) : null}
          </Field>
        </div>

        <Field
          label="Max iterations"
          hint="Safety ceiling. Loop may end earlier via stop_loop or manual cancel."
        >
          <input
            type="number"
            min={1}
            max={10000}
            value={maxIterations}
            onChange={(e) => setMaxIterations(Number(e.target.value))}
            className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm"
          />
        </Field>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <label className="text-sm font-medium">Allowed tools</label>
            {availableTools.length > 0 ? (
              <button
                type="button"
                onClick={toggleAllTools}
                className="text-xs font-medium text-slate-600 hover:underline"
              >
                {allSelected ? "Disable all" : "Enable all"}
              </button>
            ) : null}
          </div>
          <div className="space-y-2">
            {availableTools.map((tool) => (
              <label
                key={tool.name}
                className="flex cursor-pointer items-start gap-3 rounded border border-slate-200 px-3 py-2 hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={selectedTools.has(tool.name)}
                  onChange={() => toggleTool(tool.name)}
                  className="mt-1"
                />
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <code className="text-sm">{tool.name}</code>
                    {tool.mutation ? (
                      <span className="ml-auto rounded-full bg-rose-50 px-2 py-0.5 text-xs text-rose-700">
                        mutation
                      </span>
                    ) : null}
                  </div>
                  {tool.description !== "" ? (
                    <p className="mt-0.5 text-xs text-slate-500">{tool.description}</p>
                  ) : null}
                </div>
              </label>
            ))}
            {availableTools.length === 0 ? (
              <p className="text-sm text-slate-500">Loading tools…</p>
            ) : null}
          </div>
        </div>

        {error !== null ? (
          <div className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</div>
        ) : null}

        <div className="flex justify-end gap-2">
          <Link
            to="/dashboard/agentic-loop"
            className="px-3 py-1.5 text-sm text-slate-600 hover:text-slate-900"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting || noProviders}
            className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? "Creating…" : "Create loop"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="mb-1 block text-sm font-medium">{label}</label>
      {children}
      {hint !== undefined ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}
