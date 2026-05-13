/**
 * Schema introspection wrapped in a service shape used by routes/MCP tools.
 * Thin facade over db/introspect — the difference is that this returns
 * "schema info" objects shaped like the originals (column_name, data_type, ...)
 * to keep the wire format stable across the port.
 */
import { getTableColumns, getTableForeignKeys, listWorkspaceTables } from "../db/introspect.ts";

export interface SchemaColumn {
  column_name: string;
  data_type: string;
  is_nullable: boolean;
  default_value: string | null;
  is_primary_key: boolean;
}

export async function getTableSchema(table: string): Promise<SchemaColumn[]> {
  const cols = await getTableColumns(table);
  return cols.map((c) => ({
    column_name: c.name,
    data_type: c.dataType,
    is_nullable: c.isNullable,
    default_value: c.defaultValue,
    is_primary_key: c.isPrimaryKey,
  }));
}

export async function getFullSchema(): Promise<Record<string, SchemaColumn[]>> {
  const tables = await listWorkspaceTables();
  const out: Record<string, SchemaColumn[]> = {};
  await Promise.all(
    tables.map(async (t) => {
      out[t] = await getTableSchema(t);
    })
  );
  return out;
}

export async function getRelations(table: string) {
  return getTableForeignKeys(table);
}

export async function getAllRelations(): Promise<
  Record<string, Array<{ column_name: string; foreign_table_name: string; foreign_column_name: string }>>
> {
  const tables = await listWorkspaceTables();
  const out: Record<string, Array<{ column_name: string; foreign_table_name: string; foreign_column_name: string }>> = {};
  await Promise.all(
    tables.map(async (t) => {
      const fks = await getTableForeignKeys(t);
      out[t] = fks.map((fk) => ({
        column_name: fk.column,
        foreign_table_name: fk.foreignTable,
        foreign_column_name: fk.foreignColumn,
      }));
    })
  );
  return out;
}
