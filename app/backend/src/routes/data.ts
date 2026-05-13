import { Elysia, t } from "elysia";
import { queryTable, getRecord, deleteRecord } from "../services/data.service.ts";
import { listEntityChangeRequests, listEntityEvidence } from "../services/entity.service.ts";
import { getRowStatuses, triggerAssessment } from "../services/quality-assessment.service.ts";

export const dataRoutes = new Elysia({ prefix: "/api/data" })
  .get(
    "/:table",
    async ({ params, query }) => {
      const page = Number(query.page) || 1;
      const pageSize = Math.min(Number(query.pageSize) || 50, 200);
      const sortDirection = query.sortDirection === "desc" ? "desc" : "asc";

      const filters: Record<string, string> = {};
      for (const [key, val] of Object.entries(query)) {
        const m = key.match(/^filter\[(.+)\]$/);
        if (m !== null && m[1] !== undefined && typeof val === "string") {
          filters[m[1]] = val;
        }
      }

      return queryTable(params.table, {
        page,
        pageSize,
        search: typeof query.search === "string" ? query.search : undefined,
        searchColumn: typeof query.searchColumn === "string" ? query.searchColumn : undefined,
        sortColumn: typeof query.sortColumn === "string" ? query.sortColumn : undefined,
        sortDirection,
        filters: Object.keys(filters).length > 0 ? filters : undefined,
      });
    },
    {
      params: t.Object({ table: t.String() }),
      query: t.Record(t.String(), t.Optional(t.String())),
    }
  )
  .get(
    "/:table/:id",
    async ({ params }) => {
      const record = await getRecord(params.table, Number(params.id));
      if (record === null) throw new Error("Record not found");
      return record;
    },
    { params: t.Object({ table: t.String(), id: t.String() }) }
  )
  .delete(
    "/:table/:id",
    async ({ params }) => {
      const deleted = await deleteRecord(params.table, Number(params.id));
      if (!deleted) throw new Error("Record not found");
      return { success: true };
    },
    { params: t.Object({ table: t.String(), id: t.String() }) }
  )
  .get(
    "/:table/:id/change-requests",
    ({ params }) => listEntityChangeRequests(params.table, Number(params.id)),
    { params: t.Object({ table: t.String(), id: t.String() }) }
  )
  .get(
    "/:table/:id/evidence",
    ({ params }) => listEntityEvidence(params.table, Number(params.id)),
    { params: t.Object({ table: t.String(), id: t.String() }) }
  )
  // QA endpoints mounted under /api/data/... because that's where the
  // spreadsheet UI looks for them (it does a single GET per page render with
  // the visible row ids, and a POST to kick off a run for one row).
  .get(
    "/:table/quality-assessment-statuses",
    ({ params, query }) => {
      const raw = typeof query.ids === "string" ? query.ids : "";
      const ids = raw
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n));
      return getRowStatuses(params.table, ids);
    },
    {
      params: t.Object({ table: t.String() }),
      query: t.Object({ ids: t.Optional(t.String()) }),
    }
  )
  .post(
    "/:table/:id/quality-assessments",
    ({ params }) => triggerAssessment(params.table, Number(params.id)),
    { params: t.Object({ table: t.String(), id: t.String() }) }
  );
