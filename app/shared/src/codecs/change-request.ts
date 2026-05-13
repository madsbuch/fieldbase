import { z } from "zod";

/**
 * Change request payload codec — shared between backend (validation),
 * MCP server (tool schema), and frontend (form/preview rendering).
 *
 * A CR is an atomic CREATE / UPDATE / MERGE on a single row, expressed
 * as a list of field-level deltas so the audit log preserves before/after.
 */

const DeleteToken = z.object({
  deleteToken: z.literal("DELETE"),
});

const StringFieldCreate = z.object({
  fieldName: z.string(),
  old: z.string().optional(),
  new: z.string(),
});

const IntFieldCreate = z.object({
  fieldName: z.string(),
  old: z.number().optional(),
  new: z.number(),
});

const CreateItem = z.object({
  action: z.literal("CREATE"),
  table: z.string(),
  item: z.union([StringFieldCreate, IntFieldCreate]).array(),
});

const StringFieldUpdate = z.object({
  fieldName: z.string(),
  old: z.string().optional(),
  new: z.string().or(DeleteToken),
});

const IntFieldUpdate = z.object({
  fieldName: z.string(),
  old: z.number().optional(),
  new: z.number().or(DeleteToken),
});

export const McpFieldUpdate = z.union([
  z.object({
    fieldName: z.string(),
    old: z.string().optional(),
    new: z.string(),
  }),
  z.object({
    fieldName: z.string(),
    old: z.number().optional(),
    new: z.number(),
  }),
]);

export const UpdateItem = z.object({
  action: z.literal("UPDATE"),
  table: z.string().optional(),
  id: z.number().int().positive(),
  updates: z.union([StringFieldUpdate, IntFieldUpdate]).array(),
});

const SnapshotField = z.object({
  fieldName: z.string(),
  value: z.union([z.string(), z.number(), z.null()]),
});

const FieldResolution = z.object({
  fieldName: z.string(),
  resolvedValue: z.union([z.string(), z.number(), z.null()]),
  justification: z.string().optional(),
});

const MergeItem = z.object({
  action: z.literal("MERGE"),
  table: z.string(),
  sourceId: z.number().int().positive(),
  targetId: z.number().int().positive(),
  sourceSnapshot: SnapshotField.array(),
  targetSnapshot: SnapshotField.array(),
  fieldResolutions: FieldResolution.array(),
});

export const ChangeRequestPayload = z.union([CreateItem, UpdateItem, MergeItem]);

export type ChangeRequestPayloadType = z.infer<typeof ChangeRequestPayload>;

export function isDeleteToken(
  value: unknown
): value is { deleteToken: "DELETE" } {
  return DeleteToken.safeParse(value).success;
}

export function buildDataFromFields(
  fields: Array<{
    fieldName: string;
    old?: string | number;
    new: string | number | { deleteToken: "DELETE" };
  }>
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    data[field.fieldName] = isDeleteToken(field.new) ? null : field.new;
  }
  return data;
}
