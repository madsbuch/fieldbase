/**
 * Token providers settings tab. Lists configured providers, lets the user
 * add/edit/remove them, and surfaces a "Test connection" button before save
 * so misconfigured keys fail loudly rather than silently at the first run.
 *
 * The form fields are driven by the kind metadata — adding a new provider
 * adapter on the backend automatically yields a working form here.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent, type JSX } from "react";
import {
  api,
  type ProviderConfigField,
  type ProviderKindMeta,
  type ProviderModel,
  type TokenProvider,
} from "../../api";

type FormState = {
  id: number | null;
  name: string;
  kind: string;
  config: Record<string, unknown>;
  defaultModel: string;
  enabled: boolean;
  isDefault: boolean;
};

const emptyForm = (kind: string): FormState => ({
  id: null,
  name: "",
  kind,
  config: {},
  defaultModel: "",
  enabled: true,
  isDefault: false,
});

export function TokenProvidersSettings(): JSX.Element {
  const qc = useQueryClient();
  const { data: kinds, isLoading: kindsLoading } = useQuery({
    queryKey: ["token-provider-kinds"],
    queryFn: api.tokenProviders.kinds,
  });
  const { data: providers, isLoading } = useQuery({
    queryKey: ["token-providers"],
    queryFn: api.tokenProviders.list,
  });
  const [form, setForm] = useState<FormState | null>(null);
  const [testResult, setTestResult] = useState<
    { ok: true } | { ok: false; error: string } | null
  >(null);
  const [models, setModels] = useState<{
    list: ProviderModel[];
    source: "live" | "static";
    error?: string;
  } | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedKind = useMemo<ProviderKindMeta | null>(
    () => (form === null ? null : (kinds ?? []).find((k) => k.kind === form.kind) ?? null),
    [form, kinds],
  );

  const remove = useMutation({
    mutationFn: (id: number) => api.tokenProviders.remove(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["token-providers"] }),
  });

  function openNew() {
    if (kinds === undefined || kinds.length === 0) return;
    const first = kinds[0]!;
    setForm(emptyForm(first.kind));
    seedModelsFromMeta(first);
    setTestResult(null);
    setError(null);
  }

  function openEdit(p: TokenProvider) {
    setForm({
      id: p.id,
      name: p.name,
      kind: p.kind,
      config: { ...p.config },
      defaultModel: p.defaultModel ?? "",
      enabled: p.enabled,
      isDefault: p.isDefault,
    });
    const kind = (kinds ?? []).find((k) => k.kind === p.kind);
    if (kind !== undefined) seedModelsFromMeta(kind);
    setTestResult(null);
    setError(null);
  }

  /**
   * Seed the dropdown options from the kind's static metadata before the
   * user has had a chance to click Discover. For kinds with no static list
   * (LM Studio), the list starts empty and Discover must be clicked.
   */
  function seedModelsFromMeta(kind: ProviderKindMeta) {
    setModels({
      list: kind.models.filter((m) => m.kind === "chat"),
      source: "static",
    });
  }

  async function handleDiscover() {
    if (form === null) return;
    setDiscovering(true);
    setError(null);
    try {
      const res = await api.tokenProviders.discoverModels({
        kind: form.kind,
        config: form.config,
        existingId: form.id ?? undefined,
      });
      setModels({
        list: res.models.filter((m) => m.kind === "chat"),
        source: res.source,
        error: res.error,
      });
    } catch (e) {
      setModels({ list: [], source: "static", error: (e as Error).message });
    } finally {
      setDiscovering(false);
    }
  }

  async function handleTest() {
    if (form === null || selectedKind === null) return;
    setTestResult(null);
    setError(null);
    try {
      const res = await api.tokenProviders.test({
        kind: form.kind,
        config: form.config,
        existingId: form.id ?? undefined,
      });
      setTestResult(res.ok ? { ok: true } : { ok: false, error: res.error ?? "Failed" });
    } catch (e) {
      setTestResult({ ok: false, error: (e as Error).message });
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (form === null) return;
    setSaving(true);
    setError(null);
    const defaultModel = form.defaultModel === "" ? null : form.defaultModel;
    try {
      if (form.id === null) {
        await api.tokenProviders.create({
          name: form.name,
          kind: form.kind,
          config: form.config,
          defaultModel,
          enabled: form.enabled,
          isDefault: form.isDefault,
        });
      } else {
        await api.tokenProviders.update(form.id, {
          name: form.name,
          config: form.config,
          defaultModel,
          enabled: form.enabled,
          isDefault: form.isDefault,
        });
      }
      await qc.invalidateQueries({ queryKey: ["token-providers"] });
      setForm(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (kindsLoading || isLoading) {
    return <p className="text-sm text-slate-500">Loading…</p>;
  }
  if (kinds === undefined || kinds.length === 0) {
    return <p className="text-sm text-slate-500">No provider kinds available.</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-lg font-semibold">Token providers</h2>
          <p className="mt-1 text-sm text-slate-600">
            Configure LLM providers used by agentic loops and other AI features. Each
            provider is a configured instance of a kind (OpenAI, Bedrock, …). One can
            be marked default — services without an explicit provider use it.
          </p>
        </div>
        <button
          type="button"
          onClick={openNew}
          className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800"
        >
          + Add provider
        </button>
      </div>

      {providers === undefined || providers.length === 0 ? (
        <p className="rounded border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
          No providers configured yet.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded border border-slate-200 bg-white">
          {providers.map((p) => (
            <li key={p.id} className="flex items-center gap-3 p-3 text-sm">
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                    {p.kindLabel}
                  </span>
                  {p.isDefault ? (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-700">
                      default
                    </span>
                  ) : null}
                  {!p.enabled ? (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-700">
                      disabled
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {p.defaultModel !== null ? (
                    <>
                      Default model: <code className="text-slate-700">{p.defaultModel}</code> ·{" "}
                    </>
                  ) : null}
                  Created {new Date(p.createdAt).toLocaleDateString()}
                </p>
              </div>
              <button
                onClick={() => openEdit(p)}
                className="text-xs text-slate-700 hover:underline"
              >
                Edit
              </button>
              <button
                onClick={() => {
                  if (confirm(`Remove provider "${p.name}"?`)) remove.mutate(p.id);
                }}
                className="text-xs text-rose-700 hover:underline"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {form !== null && selectedKind !== null ? (
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-lg border border-slate-200 bg-white p-6"
        >
          <div className="flex items-start justify-between">
            <h3 className="text-base font-semibold">
              {form.id === null ? "Add token provider" : "Edit token provider"}
            </h3>
            <button
              type="button"
              onClick={() => setForm(null)}
              className="text-sm text-slate-500 hover:text-slate-900"
            >
              ✕
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1 block text-sm font-medium">Name</label>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Prod OpenAI"
                className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">Kind</label>
              <select
                value={form.kind}
                disabled={form.id !== null}
                onChange={(e) => {
                  const nextKind = e.target.value;
                  setForm({ ...form, kind: nextKind, config: {}, defaultModel: "" });
                  const k = kinds.find((kk) => kk.kind === nextKind);
                  if (k !== undefined) seedModelsFromMeta(k);
                }}
                className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm disabled:bg-slate-50"
              >
                {kinds.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </select>
              {form.id !== null ? (
                <p className="mt-1 text-xs text-slate-500">Kind is fixed after creation.</p>
              ) : null}
            </div>
          </div>

          <p className="text-xs text-slate-500">{selectedKind.description}</p>

          {selectedKind.fields.map((field) => (
            <ConfigField
              key={field.key}
              field={field}
              value={form.config[field.key]}
              onChange={(v) =>
                setForm({ ...form, config: { ...form.config, [field.key]: v } })
              }
            />
          ))}

          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <label className="block text-sm font-medium">Default model</label>
              <button
                type="button"
                onClick={() => void handleDiscover()}
                disabled={discovering}
                className="text-xs text-slate-600 hover:underline disabled:opacity-50"
              >
                {discovering ? "Discovering…" : "Discover models"}
              </button>
            </div>
            <input
              type="text"
              list={`models-${form.kind}`}
              value={form.defaultModel}
              onChange={(e) => setForm({ ...form, defaultModel: e.target.value })}
              placeholder={models?.list[0]?.id ?? "model id"}
              className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-mono"
            />
            <datalist id={`models-${form.kind}`}>
              {(models?.list ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </datalist>
            <p className="mt-1 text-xs text-slate-500">
              {models?.error !== undefined
                ? `Live discovery failed: ${models.error}`
                : models?.source === "live"
                  ? `Discovered live from the provider (${models.list.length} models). Pick one or type any model id.`
                  : "Click Discover to fetch the live model list, or type a model id directly."}
            </p>
          </div>

          <div className="flex items-center gap-6 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              />
              Enabled
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
              />
              Set as default
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTest}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50"
            >
              Test connection
            </button>
            {testResult !== null ? (
              testResult.ok ? (
                <span className="text-sm text-emerald-700">✓ Connected</span>
              ) : (
                <span className="text-sm text-rose-700">✕ {testResult.error}</span>
              )
            ) : null}
          </div>

          {error !== null ? (
            <p className="rounded bg-rose-50 p-2 text-sm text-rose-700">{error}</p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              className="px-3 py-1.5 text-sm text-slate-600 hover:text-slate-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {saving ? "Saving…" : form.id === null ? "Add" : "Save"}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function ConfigField({
  field,
  value,
  onChange,
}: {
  field: ProviderConfigField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const stringValue = typeof value === "string" ? value : "";
  return (
    <div>
      <label className="mb-1 block text-sm font-medium">
        {field.label}
        {field.required ? <span className="ml-1 text-rose-600">*</span> : null}
      </label>
      {field.type === "select" ? (
        <select
          value={stringValue}
          required={field.required}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm"
        >
          <option value="">Select…</option>
          {(field.options ?? []).map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={field.type === "password" ? "password" : "text"}
          required={field.required}
          value={stringValue}
          placeholder={field.placeholder}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-mono"
        />
      )}
      {field.description !== undefined ? (
        <p className="mt-1 text-xs text-slate-500">{field.description}</p>
      ) : null}
    </div>
  );
}
