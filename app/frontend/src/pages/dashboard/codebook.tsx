/**
 * Codebook editor — the schema's living documentation. Each table and column
 * carries a human-readable description; "gates" describe verification criteria
 * agents evaluate per change request; "coding rules" are atomic conventions
 * the quality-assessment pipeline checks against.
 *
 * All four data sources are surfaced as inline-editable lists/cards. Schema
 * mutations (create/drop table, add/drop column) go through /api/schema and
 * invalidate both the codebook and schema caches.
 *
 * Ported from the older data-platform Code Book page; PDF export and the
 * enrichment-rules section from that version are intentionally left out for
 * now — separate features, separate sessions.
 */
import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "react-toastify";
import { api, type FullCodebook } from "../../api";

interface Gate {
  id: number;
  description: string;
  tables: string[] | null;
}

interface CodingRule {
  id: number;
  description: string;
}

export function CodebookPage() {
  const qc = useQueryClient();
  const codebook = useQuery({ queryKey: ["codebook"], queryFn: api.codebook.get });
  const gates = useQuery({ queryKey: ["gates"], queryFn: api.gates.list });
  const codingRules = useQuery({ queryKey: ["codingRules"], queryFn: api.codingRules.list });

  const tableNames = codebook.data?.tables.map((t) => t.table) ?? [];

  const invalidateCodebook = () => {
    void qc.invalidateQueries({ queryKey: ["codebook"] });
    void qc.invalidateQueries({ queryKey: ["schema"] });
  };

  if (codebook.isLoading) {
    return (
      <div className="space-y-4">
        <Header />
        <Card>
          <p className="text-sm text-slate-500">Loading codebook…</p>
        </Card>
      </div>
    );
  }
  if (codebook.data === undefined) {
    return (
      <div className="space-y-4">
        <Header />
        <Card>
          <p className="text-sm text-slate-600">Could not load codebook.</p>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Header />

      <Card>
        <SectionTitle>Database description</SectionTitle>
        <EditableComment
          value={codebook.data.schemaComment}
          placeholder="Click to add a description of how this database works…"
          onSave={async (v) => {
            await api.codebook.setSchemaComment(v);
            invalidateCodebook();
          }}
        />
      </Card>

      <GatesSection
        gates={(gates.data as Gate[] | undefined) ?? []}
        loading={gates.isLoading}
        tableNames={tableNames}
      />

      <CodingRulesSection
        rules={(codingRules.data as CodingRule[] | undefined) ?? []}
        loading={codingRules.isLoading}
      />

      <CreateTableCard onCreated={invalidateCodebook} />

      {codebook.data.tables.map((table) => (
        <TableCard
          key={table.table}
          table={table}
          onChanged={invalidateCodebook}
        />
      ))}
    </div>
  );
}

function Header() {
  return (
    <div>
      <h1 className="text-xl font-semibold">Codebook</h1>
      <p className="text-sm text-slate-600 mt-1">
        Database schema documentation, gates, and coding rules
      </p>
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3 shadow-sm">
      {children}
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="text-sm font-semibold text-slate-900">{children}</h2>;
}

/**
 * Inline editable text — renders the value (or placeholder) as a click target,
 * swaps to a textarea on focus, saves via the supplied async onSave. Used for
 * schema-, table-, and column-level comments.
 */
function EditableComment({
  value,
  placeholder,
  onSave,
}: {
  value: string | null;
  placeholder: string;
  onSave: (next: string | null) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const start = () => {
    setDraft(value ?? "");
    setEditing(true);
  };

  const submit = async () => {
    setSaving(true);
    try {
      const trimmed = draft.trim();
      await onSave(trimmed === "" ? null : trimmed);
      setEditing(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <div className="space-y-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={3}
          autoFocus
          className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm resize-y"
          placeholder={placeholder}
        />
        <div className="flex gap-2 justify-end">
          <button
            onClick={() => setEditing(false)}
            disabled={saving}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={() => void submit()}
            disabled={saving}
            className="rounded bg-slate-900 px-2.5 py-1 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <button onClick={start} className="text-left w-full">
      {value !== null && value !== "" ? (
        <span className="text-sm text-slate-700 hover:text-slate-900">{value}</span>
      ) : (
        <span className="text-sm text-slate-400 italic hover:text-slate-600">{placeholder}</span>
      )}
    </button>
  );
}

function GatesSection({
  gates,
  loading,
  tableNames,
}: {
  gates: Gate[];
  loading: boolean;
  tableNames: string[];
}) {
  const qc = useQueryClient();
  const [newDescription, setNewDescription] = useState("");
  const [newTables, setNewTables] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDescription, setEditDescription] = useState("");
  const [editTables, setEditTables] = useState<string[]>([]);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["gates"] });

  const create = useMutation({
    mutationFn: () =>
      api.gates.create(newDescription.trim(), newTables.length > 0 ? newTables : null),
    onSuccess: () => {
      setNewDescription("");
      setNewTables([]);
      void invalidate();
    },
    onError: (e) => toast.error(`Failed to create gate: ${(e as Error).message}`),
  });

  const update = useMutation({
    mutationFn: (g: Gate) =>
      api.gates.update(g.id, editDescription.trim(), editTables.length > 0 ? editTables : null),
    onSuccess: () => {
      setEditingId(null);
      void invalidate();
    },
    onError: (e) => toast.error(`Failed to update gate: ${(e as Error).message}`),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api.gates.remove(id),
    onSuccess: () => void invalidate(),
    onError: (e) => toast.error(`Failed to delete gate: ${(e as Error).message}`),
  });

  return (
    <Card>
      <div>
        <SectionTitle>Gates</SectionTitle>
        <p className="text-xs text-slate-500 mt-0.5">
          Verification criteria that agents evaluate for each change request.
        </p>
      </div>
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          {gates.length === 0 ? (
            <p className="text-sm text-slate-400 italic">No gates defined yet.</p>
          ) : (
            <ul className="space-y-2">
              {gates.map((gate) => (
                <li key={gate.id} className="group flex items-start gap-2">
                  {editingId === gate.id ? (
                    <div className="flex-1 space-y-2">
                      <textarea
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                        rows={2}
                        autoFocus
                        className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm resize-y"
                      />
                      <TableChipPicker
                        all={tableNames}
                        selected={editTables}
                        onChange={setEditTables}
                      />
                      <div className="flex gap-2 justify-end">
                        <button
                          onClick={() => setEditingId(null)}
                          disabled={update.isPending}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={() => update.mutate(gate)}
                          disabled={update.isPending || editDescription.trim() === ""}
                          className="rounded bg-slate-900 px-2.5 py-1 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {update.isPending ? "Saving…" : "Save"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={() => {
                          setEditingId(gate.id);
                          setEditDescription(gate.description);
                          setEditTables(gate.tables ?? []);
                        }}
                        className="flex-1 min-w-0 text-left"
                      >
                        <span className="text-sm text-slate-700 hover:text-slate-900">
                          {gate.description}
                        </span>
                        <span className="ml-2 inline-flex gap-1 align-middle">
                          {gate.tables && gate.tables.length > 0 ? (
                            gate.tables.map((t) => <Chip key={t}>{t}</Chip>)
                          ) : (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                              All tables
                            </span>
                          )}
                        </span>
                      </button>
                      <button
                        onClick={() => {
                          if (confirm(`Delete gate "${gate.description}"?`)) remove.mutate(gate.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 px-2 py-1 text-xs text-rose-600 hover:text-rose-800"
                      >
                        Delete
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="pt-2 border-t border-slate-100 space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newDescription.trim() !== "") create.mutate();
                }}
                placeholder="Add a new gate criterion…"
                className="flex-1 rounded border border-slate-200 px-2 py-1.5 text-sm"
              />
              <button
                onClick={() => create.mutate()}
                disabled={create.isPending || newDescription.trim() === ""}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Add
              </button>
            </div>
            {newDescription.trim() !== "" ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-slate-500">Applies to:</span>
                <TableChipPicker
                  all={tableNames}
                  selected={newTables}
                  onChange={setNewTables}
                />
              </div>
            ) : null}
          </div>
        </>
      )}
    </Card>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-700 rounded">
      {children}
    </span>
  );
}

function TableChipPicker({
  all,
  selected,
  onChange,
}: {
  all: string[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((t) => {
        const on = selected.includes(t);
        return (
          <button
            key={t}
            type="button"
            onClick={() => onChange(on ? selected.filter((x) => x !== t) : [...selected, t])}
            className={`px-2 py-0.5 text-xs rounded border ${
              on
                ? "bg-slate-900 border-slate-900 text-white"
                : "bg-white border-slate-200 text-slate-600 hover:border-slate-300"
            }`}
          >
            {t}
          </button>
        );
      })}
      {selected.length === 0 ? (
        <span className="text-xs text-slate-400 italic self-center">All tables</span>
      ) : null}
    </div>
  );
}

function CodingRulesSection({ rules, loading }: { rules: CodingRule[]; loading: boolean }) {
  const qc = useQueryClient();
  const [newDescription, setNewDescription] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDescription, setEditDescription] = useState("");

  const invalidate = () => qc.invalidateQueries({ queryKey: ["codingRules"] });

  const create = useMutation({
    mutationFn: () => api.codingRules.create(newDescription.trim()),
    onSuccess: () => {
      setNewDescription("");
      void invalidate();
    },
    onError: (e) => toast.error(`Failed to create rule: ${(e as Error).message}`),
  });

  const update = useMutation({
    mutationFn: (r: CodingRule) => api.codingRules.update(r.id, editDescription.trim()),
    onSuccess: () => {
      setEditingId(null);
      void invalidate();
    },
    onError: (e) => toast.error(`Failed to update rule: ${(e as Error).message}`),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api.codingRules.remove(id),
    onSuccess: () => void invalidate(),
    onError: (e) => toast.error(`Failed to delete rule: ${(e as Error).message}`),
  });

  return (
    <Card>
      <div>
        <SectionTitle>Coding rules</SectionTitle>
        <p className="text-xs text-slate-500 mt-0.5">
          Atomic, actionable conventions for how data should be coded.
        </p>
      </div>
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          {rules.length === 0 ? (
            <p className="text-sm text-slate-400 italic">No coding rules defined yet.</p>
          ) : (
            <ul className="space-y-2">
              {rules.map((rule) => (
                <li key={rule.id} className="group flex items-start gap-2">
                  {editingId === rule.id ? (
                    <div className="flex-1 space-y-2">
                      <textarea
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                        rows={2}
                        autoFocus
                        className="w-full rounded border border-slate-200 px-2 py-1.5 text-sm resize-y"
                      />
                      <div className="flex gap-2 justify-end">
                        <button
                          onClick={() => setEditingId(null)}
                          disabled={update.isPending}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={() => update.mutate(rule)}
                          disabled={update.isPending || editDescription.trim() === ""}
                          className="rounded bg-slate-900 px-2.5 py-1 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {update.isPending ? "Saving…" : "Save"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={() => {
                          setEditingId(rule.id);
                          setEditDescription(rule.description);
                        }}
                        className="flex-1 min-w-0 text-left"
                      >
                        <span className="text-sm text-slate-700 hover:text-slate-900">
                          {rule.description}
                        </span>
                      </button>
                      <Link
                        to={`/dashboard/coding-rule/${rule.id}`}
                        className="opacity-0 group-hover:opacity-100 px-2 py-1 text-xs text-slate-600 hover:text-slate-900 hover:underline"
                      >
                        View
                      </Link>
                      <button
                        onClick={() => {
                          if (confirm(`Delete rule "${rule.description}"?`)) remove.mutate(rule.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 px-2 py-1 text-xs text-rose-600 hover:text-rose-800"
                      >
                        Delete
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2 pt-2 border-t border-slate-100">
            <input
              type="text"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && newDescription.trim() !== "") create.mutate();
              }}
              placeholder="Add a new coding rule…"
              className="flex-1 rounded border border-slate-200 px-2 py-1.5 text-sm"
            />
            <button
              onClick={() => create.mutate()}
              disabled={create.isPending || newDescription.trim() === ""}
              className="rounded bg-slate-900 px-3 py-1.5 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Add
            </button>
          </div>
        </>
      )}
    </Card>
  );
}

function CreateTableCard({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.schema.createTable(name.trim()),
    onSuccess: () => {
      setName("");
      onCreated();
    },
    onError: (e) => toast.error(`Failed to create table: ${(e as Error).message}`),
  });

  return (
    <Card>
      <SectionTitle>Create new table</SectionTitle>
      <div className="flex gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim() !== "") create.mutate();
          }}
          placeholder="table_name"
          className="flex-1 rounded border border-slate-200 px-2 py-1.5 text-sm font-mono"
        />
        <button
          onClick={() => create.mutate()}
          disabled={create.isPending || name.trim() === ""}
          className="rounded bg-slate-900 px-3 py-1.5 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {create.isPending ? "Creating…" : "Create"}
        </button>
      </div>
    </Card>
  );
}

function TableCard({
  table,
  onChanged,
}: {
  table: FullCodebook["tables"][number];
  onChanged: () => void;
}) {
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [newColType, setNewColType] = useState("text");

  const addColumn = useMutation({
    mutationFn: () => api.schema.addColumn(table.table, newColName.trim(), newColType),
    onSuccess: () => {
      setNewColName("");
      setNewColType("text");
      setAddingColumn(false);
      onChanged();
    },
    onError: (e) => toast.error(`Failed to add column: ${(e as Error).message}`),
  });

  const dropColumn = useMutation({
    mutationFn: (col: string) => api.schema.dropColumn(table.table, col),
    onSuccess: onChanged,
    onError: (e) => toast.error(`Failed to drop column: ${(e as Error).message}`),
  });

  const dropTable = useMutation({
    mutationFn: () => api.schema.dropTable(table.table),
    onSuccess: onChanged,
    onError: (e) => toast.error(`Failed to drop table: ${(e as Error).message}`),
  });

  return (
    <div className="rounded-lg border border-slate-200 bg-white shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold font-mono">{table.table}</h2>
          <button
            onClick={() => {
              if (confirm(`Delete table "${table.table}"? This permanently removes all its data.`)) {
                dropTable.mutate();
              }
            }}
            className="px-2 py-1 text-xs text-rose-600 hover:text-rose-800"
          >
            Delete table
          </button>
        </div>
        <EditableComment
          value={table.tableComment}
          placeholder="Click to add a table description…"
          onSave={async (v) => {
            await api.codebook.setTableComment(table.table, v);
            onChanged();
          }}
        />
      </div>

      <div className="overflow-x-auto">
        <table className="min-w-full">
          <thead>
            <tr className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="px-4 py-2 w-48">Column</th>
              <th className="px-4 py-2 w-32">Type</th>
              <th className="px-4 py-2">Description</th>
              <th className="px-4 py-2 w-20" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {table.columns.map((col) => {
              const isProtected = col.name === "id" || col.name === "created_at";
              return (
                <tr key={col.name} className="hover:bg-slate-50 group">
                  <td className="px-4 py-2 text-sm font-mono">{col.name}</td>
                  <td className="px-4 py-2 text-sm font-mono text-slate-500">{col.type}</td>
                  <td className="px-4 py-2">
                    <EditableComment
                      value={col.comment}
                      placeholder="Click to add description…"
                      onSave={async (v) => {
                        await api.codebook.setColumnComment(table.table, col.name, v);
                        onChanged();
                      }}
                    />
                  </td>
                  <td className="px-4 py-2 text-right">
                    {isProtected ? null : (
                      <button
                        onClick={() => {
                          if (confirm(`Drop column "${col.name}" from "${table.table}"?`)) {
                            dropColumn.mutate(col.name);
                          }
                        }}
                        className="opacity-0 group-hover:opacity-100 px-2 py-1 text-xs text-rose-600 hover:text-rose-800"
                      >
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="px-4 py-2 border-t border-slate-100">
        {addingColumn ? (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col text-xs text-slate-500">
              Name
              <input
                type="text"
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="column_name"
                autoFocus
                className="rounded border border-slate-200 px-2 py-1 text-sm font-mono mt-0.5"
              />
            </label>
            <label className="flex flex-col text-xs text-slate-500">
              Type
              <select
                value={newColType}
                onChange={(e) => setNewColType(e.target.value)}
                className="rounded border border-slate-200 px-2 py-1 text-sm mt-0.5"
              >
                <option value="text">Text</option>
                <option value="integer">Integer</option>
                <option value="real">Real</option>
                <option value="numeric">Numeric</option>
                <option value="boolean">Boolean</option>
                <option value="timestamp">Timestamp</option>
                <option value="json">JSON</option>
              </select>
            </label>
            <div className="flex gap-2">
              <button
                onClick={() => {
                  setAddingColumn(false);
                  setNewColName("");
                  setNewColType("text");
                }}
                disabled={addColumn.isPending}
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => addColumn.mutate()}
                disabled={addColumn.isPending || newColName.trim() === ""}
                className="rounded bg-slate-900 px-2.5 py-1 text-xs text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {addColumn.isPending ? "Adding…" : "Add"}
              </button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setAddingColumn(true)}
            className="text-sm text-slate-500 hover:text-slate-900"
          >
            + Add column
          </button>
        )}
      </div>
    </div>
  );
}

