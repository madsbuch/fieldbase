#!/usr/bin/env bun
/**
 * fieldbase CLI — talks to a running Fieldbase backend over HTTP.
 * Default base URL is http://localhost:3000 (override via FIELDBASE_URL).
 * Auth: bearer token from FIELDBASE_TOKEN if set, otherwise unauthenticated
 * (works fine against single-user/desktop deployments).
 */
import { Command } from "commander";

const baseUrl = process.env.FIELDBASE_URL ?? "http://localhost:3000";
const token = process.env.FIELDBASE_TOKEN;

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((init?.headers as Record<string, string>) ?? {}),
  };
  if (token !== undefined) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(baseUrl + path, { ...init, headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }
  return (await res.json()) as T;
}

const program = new Command();
program.name("fieldbase").description("Fieldbase CLI").version("0.0.1");

program
  .command("health")
  .description("Check API health")
  .action(async () => console.log(await req("/health")));

program
  .command("caps")
  .description("Show deployment mode and enabled capabilities")
  .action(async () => console.log(JSON.stringify(await req("/api/capabilities"), null, 2)));

const data = program.command("data").description("Workspace data");
data
  .command("list <table>")
  .option("-p, --page <n>", "page number", "1")
  .option("-s, --size <n>", "page size", "50")
  .action(async (table: string, opts: { page: string; size: string }) => {
    const res = await req(`/api/data/${encodeURIComponent(table)}?page=${opts.page}&pageSize=${opts.size}`);
    console.log(JSON.stringify(res, null, 2));
  });
data
  .command("get <table> <id>")
  .action(async (table: string, id: string) => {
    console.log(JSON.stringify(await req(`/api/data/${encodeURIComponent(table)}/${id}`), null, 2));
  });

const schema = program.command("schema").description("Schema introspection");
schema.command("list").action(async () => console.log(JSON.stringify(await req("/api/schema"), null, 2)));
schema
  .command("describe <table>")
  .action(async (table: string) =>
    console.log(JSON.stringify(await req(`/api/schema/${encodeURIComponent(table)}`), null, 2))
  );

const cr = program.command("cr").description("Change requests");
cr.command("list")
  .option("-s, --status <status>", "filter by status")
  .action(async (opts: { status?: string }) => {
    const q = opts.status === undefined ? "" : `?status=${opts.status}`;
    console.log(JSON.stringify(await req(`/api/change-requests${q}`), null, 2));
  });
cr.command("approve <id>").action(async (id: string) =>
  console.log(await req(`/api/change-requests/${id}/approve`, { method: "POST" }))
);
cr.command("reject <id>")
  .option("--reason <reason>")
  .action(async (id: string, opts: { reason?: string }) =>
    console.log(
      await req(`/api/change-requests/${id}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason: opts.reason }),
      })
    )
  );

const evidence = program.command("evidence").description("Evidence catalog");
evidence.command("list").action(async () => console.log(JSON.stringify(await req("/api/evidence"), null, 2)));
evidence
  .command("search <query>")
  .option("-k, --top <k>", "result count", "10")
  .action(async (q: string, opts: { top: string }) =>
    console.log(
      JSON.stringify(
        await req("/api/evidence/search", {
          method: "POST",
          body: JSON.stringify({ query: q, k: Number(opts.top) }),
        }),
        null,
        2
      )
    )
  );

const codebook = program.command("codebook").description("Codebook");
codebook.command("show").action(async () => console.log(JSON.stringify(await req("/api/codebook"), null, 2)));
codebook
  .command("set-table <table> <comment>")
  .description("Set or update the comment for a table")
  .action(async (table: string, comment: string) => {
    await req(`/api/codebook/table/${encodeURIComponent(table)}`, {
      method: "PUT",
      body: JSON.stringify({ comment }),
    });
    console.log(`Updated comment for table '${table}'.`);
  });
codebook
  .command("set-column <table> <column> <comment>")
  .description("Set or update the comment for a column")
  .action(async (table: string, column: string, comment: string) => {
    await req(
      `/api/codebook/column/${encodeURIComponent(table)}/${encodeURIComponent(column)}`,
      { method: "PUT", body: JSON.stringify({ comment }) }
    );
    console.log(`Updated comment for '${table}.${column}'.`);
  });

const codingRules = program.command("coding-rules").description("Coding rules");
codingRules
  .command("list")
  .action(async () => console.log(JSON.stringify(await req("/api/coding-rules"), null, 2)));
codingRules
  .command("show <id>")
  .action(async (id: string) =>
    console.log(JSON.stringify(await req(`/api/coding-rules/${id}`), null, 2))
  );
codingRules
  .command("add <description>")
  .action(async (description: string) =>
    console.log(
      JSON.stringify(
        await req("/api/coding-rules", {
          method: "POST",
          body: JSON.stringify({ description }),
        }),
        null,
        2
      )
    )
  );
codingRules
  .command("remove <id>")
  .action(async (id: string) =>
    console.log(await req(`/api/coding-rules/${id}`, { method: "DELETE" }))
  );
codingRules
  .command("violations <id>")
  .action(async (id: string) =>
    console.log(JSON.stringify(await req(`/api/coding-rules/${id}/violations`), null, 2))
  );

program
  .command("whoami")
  .action(async () => console.log(JSON.stringify(await req("/api/users/me"), null, 2)));

await program.parseAsync(process.argv);
