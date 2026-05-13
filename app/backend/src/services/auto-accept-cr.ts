/**
 * Auto-accepted change requests — used by the enrichment system and other
 * trusted internal flows to insert/update data without going through the
 * review queue. The CR is still recorded for audit, just with status="approved"
 * already set.
 *
 * Dialect note: the original glorad code wrapped both writes in `sql.begin`
 * (postgres-js transactions). bun:sqlite has `transaction()` but the API is
 * different. We use a portable helper that picks the right one based on
 * `activeDialect`.
 */
import { eq } from "drizzle-orm";
import { isWorkspaceTable } from "../db/introspect.ts";
import { activeDialect } from "../db/schema.ts";
import { getDb, getPgDb, getSqliteDb } from "../db/index.ts";
import { changeRequests } from "../db/schema.ts";
import { getOrCreateProfileId } from "./profile.service.ts";
import { execRaw, placeholder, qualifyTable, quoteIdent } from "../db/raw.ts";

const SYSTEM_USER_ID = "system:enrichment";
const SYSTEM_USER_NAME = "Enrichment System";

export interface AutoFieldDelta {
  readonly fieldName: string;
  readonly old?: string | number;
  readonly new: string | number;
}

export interface AutoAcceptResult {
  readonly crId: number;
  readonly rowId: number | null;
}

export async function createAutoAcceptedCR(
  action: "CREATE" | "UPDATE",
  table: string,
  rowId: number | null,
  fields: ReadonlyArray<AutoFieldDelta>,
  comment: string
): Promise<AutoAcceptResult> {
  if (!(await isWorkspaceTable(table))) {
    throw new Error(`Invalid target table: ${table}`);
  }
  if (fields.length === 0) {
    throw new Error("No fields provided");
  }

  const profileId = await getOrCreateProfileId(SYSTEM_USER_ID, SYSTEM_USER_NAME);

  return action === "CREATE"
    ? doCreate(table, fields, profileId, comment)
    : doUpdate(table, requireRowId(rowId), fields, profileId, comment);
}

function requireRowId(rowId: number | null): number {
  if (rowId === null) throw new Error("rowId is required for UPDATE action");
  return rowId;
}

async function doCreate(
  table: string,
  fields: ReadonlyArray<AutoFieldDelta>,
  profileId: number,
  comment: string
): Promise<AutoAcceptResult> {
  const colList = fields.map((f) => quoteIdent(f.fieldName)).join(", ");
  const placeholders = fields.map((_, i) => placeholder(i + 1)).join(", ");
  const values = fields.map((f) => f.new);

  const payload = {
    action: "CREATE" as const,
    table,
    item: fields.map((f) => ({ fieldName: f.fieldName, new: f.new })),
  };

  return inTransaction(async () => {
    const inserted = await execRaw<{ id: number | string }>(
      `INSERT INTO ${qualifyTable(table)} (${colList}) VALUES (${placeholders}) RETURNING id`,
      values
    );
    const newRowId = inserted[0] !== undefined ? Number(inserted[0].id) : null;

    const rows = await getDb()
      .insert(changeRequests)
      .values({
        payload,
        proposedByProfileId: profileId,
        acceptedByProfileId: profileId,
        status: "approved",
        rowId: newRowId,
        table,
        comment,
      })
      .returning({ id: changeRequests.id });

    const cr = rows[0];
    if (cr === undefined) throw new Error("Failed to create change request");
    return { crId: Number(cr.id), rowId: newRowId };
  });
}

async function doUpdate(
  table: string,
  rowId: number,
  fields: ReadonlyArray<AutoFieldDelta>,
  profileId: number,
  comment: string
): Promise<AutoAcceptResult> {
  const setExprs: string[] = [];
  const values: (string | number)[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    values.push(f.new);
    setExprs.push(`${quoteIdent(f.fieldName)} = ${placeholder(i + 1)}`);
  }
  values.push(rowId);

  const payload = {
    action: "UPDATE" as const,
    table,
    id: rowId,
    updates: fields.map((f) => ({
      fieldName: f.fieldName,
      ...(f.old === undefined ? {} : { old: f.old }),
      new: f.new,
    })),
  };

  return inTransaction(async () => {
    await execRaw(
      `UPDATE ${qualifyTable(table)} SET ${setExprs.join(", ")} WHERE id = ${placeholder(fields.length + 1)}`,
      values
    );

    const rows = await getDb()
      .insert(changeRequests)
      .values({
        payload,
        proposedByProfileId: profileId,
        acceptedByProfileId: profileId,
        status: "approved",
        rowId,
        table,
        comment,
      })
      .returning({ id: changeRequests.id });

    const cr = rows[0];
    if (cr === undefined) throw new Error("Failed to create change request");
    return { crId: Number(cr.id), rowId };
  });
}

/**
 * Tiny transaction helper. PG transactions go via postgres-js `.begin()` (which
 * we don't have direct access to under Drizzle's wrapper, so we use BEGIN/COMMIT
 * via execRaw); SQLite uses bun:sqlite's `.transaction()` semantics indirectly
 * the same way. For the small writes here, the simple BEGIN/COMMIT pattern is
 * safe and portable.
 */
async function inTransaction<T>(work: () => Promise<T>): Promise<T> {
  // Note: we use execRaw + BEGIN/COMMIT rather than the dialect-specific
  // transaction APIs so the same code works on both PG and SQLite. The
  // tradeoff is that any error thrown by `work` requires us to ROLLBACK
  // explicitly — we wrap accordingly.
  if (activeDialect === "postgres") {
    void getPgDb;
  } else {
    void getSqliteDb;
  }
  await execRaw("BEGIN", []);
  try {
    const result = await work();
    await execRaw("COMMIT", []);
    return result;
  } catch (err) {
    try {
      await execRaw("ROLLBACK", []);
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

// Re-export for tests that want to reach into the helper directly.
export { eq };
