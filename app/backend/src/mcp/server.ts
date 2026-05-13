/**
 * MCP server. Exposes the workbench's read + change-proposal tools so external
 * agents can use Fieldbase as a structured-data backend.
 *
 * Two transports:
 *  - HTTP at /mcp                         (web deployment only)
 *  - stdio when env FIELDBASE_MCP_STDIO=1 (desktop sidecar — Tauri shells out)
 *
 * The HTTP transport is gated on capabilities.remoteMcp so SQLite/desktop
 * builds simply don't expose it.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Elysia } from "elysia";
import { capabilities, config } from "../config.ts";
import { validateMcpToken } from "../services/mcp-token.service.ts";
import { execRaw } from "../db/raw.ts";
import { isWorkspaceTable, listWorkspaceTables } from "../db/introspect.ts";
import { getFullCodebook } from "../services/codebook.service.ts";
import { getFullSchema } from "../services/schema.service.ts";
import { searchEvidenceSemantic } from "../services/evidence-search.service.ts";
import {
  createEvidence,
  listEvidence,
  linkEvidenceToChangeRequest,
} from "../services/evidence.service.ts";
import { createChangeRequest } from "../services/change-request.service.ts";
import { createView, dropView, listViews } from "../services/view.service.ts";
import {
  type ChangeRequestPayloadType,
  McpFieldUpdate,
} from "@fieldbase/shared/codecs/change-request";

export function buildMcpServer(actorUserId: string): McpServer {
  const server = new McpServer(
    { name: "fieldbase", version: "0.0.1" },
    {
      instructions: `Fieldbase MCP. Use get_codebook to learn the dataset, then either query (execute_sql_query, create_view) or propose changes (propose_create_change_request, propose_update_change_request). Every change request MUST cite evidence — create_evidence + the resulting id, then attach via the evidence_ids parameter.`,
    }
  );

  server.tool(
    "execute_sql_query",
    "Execute a read-only SELECT against the workspace data tables.",
    { sql: z.string() },
    async ({ sql }) => {
      if (!/^\s*select\b/i.test(sql)) {
        return { content: [{ type: "text", text: "Only SELECT statements are allowed" }], isError: true };
      }
      const rows = await execRaw<Record<string, unknown>>(sql, []);
      return { content: [{ type: "text", text: JSON.stringify(rows.slice(0, 200), null, 2) }] };
    }
  );

  server.tool("get_schema_info", "Full schema info for the workspace.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await getFullSchema(), null, 2) }],
  }));

  server.tool("get_codebook", "Domain documentation for every table and column.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await getFullCodebook(), null, 2) }],
  }));

  server.tool("list_tables", "List user-data tables.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await listWorkspaceTables()) }],
  }));

  server.tool(
    "create_view",
    "Save a SELECT as a reusable view.",
    { name: z.string(), sql: z.string() },
    async ({ name, sql }) => {
      await createView(name, sql);
      return { content: [{ type: "text", text: `Created view ${name}` }] };
    }
  );
  server.tool("list_views", "List saved views.", {}, async () => ({
    content: [{ type: "text", text: JSON.stringify(await listViews()) }],
  }));
  server.tool("drop_view", "Drop a view.", { name: z.string() }, async ({ name }) => {
    await dropView(name);
    return { content: [{ type: "text", text: `Dropped ${name}` }] };
  });

  server.tool(
    "search_evidence_semantic",
    "Find evidence relevant to a question via embedding similarity.",
    { query: z.string(), k: z.number().optional() },
    async ({ query, k }) => ({
      content: [{ type: "text", text: JSON.stringify(await searchEvidenceSemantic(query, k ?? 10)) }],
    })
  );

  server.tool(
    "list_evidence",
    "List all catalogued evidence items.",
    {},
    async () => ({ content: [{ type: "text", text: JSON.stringify(await listEvidence()) }] })
  );

  server.tool(
    "create_evidence",
    "Catalog a new source (URL, citation, etc).",
    {
      title: z.string(),
      url: z.string().optional(),
      source: z.string().optional(),
    },
    async (args) => {
      const ev = await createEvidence(args);
      return { content: [{ type: "text", text: JSON.stringify(ev) }] };
    }
  );

  server.tool(
    "propose_create_change_request",
    "Propose creating a new row in a workspace table.",
    {
      table: z.string(),
      fields: McpFieldUpdate.array(),
      evidence_ids: z.array(z.number()).min(1),
      comment: z.string().optional(),
    },
    async ({ table, fields, evidence_ids, comment }) => {
      if (!(await isWorkspaceTable(table))) {
        return { content: [{ type: "text", text: `Invalid table ${table}` }], isError: true };
      }
      const payload: ChangeRequestPayloadType = {
        action: "CREATE",
        table,
        item: fields,
      };
      const cr = await createChangeRequest(payload, actorUserId, undefined, comment, "agent");
      if (cr !== undefined) {
        for (const eid of evidence_ids) {
          await linkEvidenceToChangeRequest(cr.id, eid, null, null);
        }
      }
      return { content: [{ type: "text", text: JSON.stringify(cr) }] };
    }
  );

  server.tool(
    "propose_update_change_request",
    "Propose updating an existing row.",
    {
      table: z.string(),
      id: z.number().int().positive(),
      updates: McpFieldUpdate.array(),
      evidence_ids: z.array(z.number()).min(1),
      comment: z.string().optional(),
    },
    async ({ table, id, updates, evidence_ids, comment }) => {
      const payload: ChangeRequestPayloadType = { action: "UPDATE", table, id, updates };
      const cr = await createChangeRequest(payload, actorUserId, undefined, comment, "agent");
      if (cr !== undefined) {
        for (const eid of evidence_ids) await linkEvidenceToChangeRequest(cr.id, eid, null, null);
      }
      return { content: [{ type: "text", text: JSON.stringify(cr) }] };
    }
  );

  return server;
}

/**
 * Mount the HTTP transport on the Elysia app, gated by the remoteMcp capability.
 * Desktop builds will hit this and the request will simply 501.
 */
function resourceMetadataUrl(request: Request): string {
  const base = process.env["PUBLIC_URL"] ?? new URL(request.url).origin;
  return `${base}/.well-known/oauth-protected-resource`;
}

function unauthorizedResponse(request: Request, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(request)}"`,
    },
  });
}

/**
 * Stateless MCP HTTP transport. Each request gets a fresh server + transport
 * pair; sessions aren't maintained across requests. Authenticates via a Bearer
 * MCP token (created in Settings → MCP Integration, optionally issued through
 * the OAuth flow). Gated on the `remoteMcp` capability.
 */
export const mcpHttpRoutes = new Elysia()
  .post("/mcp", async ({ request, set }) => {
    if (!capabilities.remoteMcp) {
      set.status = 501;
      return { error: "Remote MCP not enabled in this deployment" };
    }

    const authorization = request.headers.get("authorization");
    if (authorization === null || !authorization.startsWith("Bearer ")) {
      return unauthorizedResponse(request, "Missing MCP token");
    }
    const rawToken = authorization.slice(7);
    const userId = await validateMcpToken(rawToken);
    if (userId === null) {
      return unauthorizedResponse(request, "Invalid or revoked MCP token");
    }

    // Dynamic import — the WebStandard transport pulls in extra modules we
    // don't want eagerly loaded on the cold path (e.g. stdio servers).
    // The transport implements the SDK's full Transport interface (start/send/
    // close in addition to handleRequest); we model the small shape we use
    // structurally rather than dragging the whole interface in.
    interface McpTransportShape {
      readonly handleRequest: (req: Request) => Promise<Response>;
    }
    const transportMod = (await import(
      "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
    )) as {
      WebStandardStreamableHTTPServerTransport: new (opts: {
        sessionIdGenerator?: undefined;
      }) => McpTransportShape;
    };

    const server = buildMcpServer(userId);
    const transport = new transportMod.WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    // Cast through unknown — server.connect expects the full Transport interface
    // and our structural alias only models the method we actually call.
    await server.connect(transport as unknown as Parameters<typeof server.connect>[0]);
    return transport.handleRequest(request);
  })
  .get("/mcp", ({ set }) => {
    set.status = 405;
    return { error: "Method not allowed in stateless MCP mode" };
  });

void config;

/** Boot a stdio transport — used by desktop builds when FIELDBASE_MCP_STDIO=1. */
export async function startStdioMcp(): Promise<void> {
  if (!capabilities.localMcp) return;
  if (process.env.FIELDBASE_MCP_STDIO !== "1") return;
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const server = buildMcpServer("local-user");
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
