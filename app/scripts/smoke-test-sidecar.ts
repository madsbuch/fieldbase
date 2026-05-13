#!/usr/bin/env bun
/**
 * End-to-end smoke test for the desktop sidecar binary.
 *
 * Boots the compiled fieldbase-backend executable with the env vars the Tauri
 * shell would supply, then exercises the routes that the frontend hits before
 * the user completes setup:
 *
 *   GET  /health           → 200 { status: "ok" }
 *   GET  /api/capabilities → deployment shape + capability matrix
 *   GET  /api/setup        → "unconfigured" on a fresh config
 *   POST /api/setup/test   → reports failure on a deliberately bogus URL
 *
 * Cleans up the temp config + storage dirs and kills the process. Exit code
 * 0 = sidecar healthy, 1 = something is wrong (with the failing call logged).
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = new URL("../", import.meta.url).pathname;

function sidecarTriple(): string {
  if (process.platform === "darwin" && process.arch === "arm64") return "aarch64-apple-darwin";
  if (process.platform === "darwin" && process.arch === "x64") return "x86_64-apple-darwin";
  if (process.platform === "linux" && process.arch === "x64") return "x86_64-unknown-linux-gnu";
  if (process.platform === "linux" && process.arch === "arm64") return "aarch64-unknown-linux-gnu";
  if (process.platform === "win32" && process.arch === "x64") return "x86_64-pc-windows-msvc";
  throw new Error(`Unsupported host platform: ${process.platform}/${process.arch}`);
}

const sidecar = join(repoRoot, "backend/sidecar-bin", `fieldbase-backend-${sidecarTriple()}`);
if (!existsSync(sidecar)) {
  console.error(`Sidecar binary not found: ${sidecar}`);
  console.error("Run: bun run --filter @fieldbase/backend build:sidecar");
  process.exit(1);
}

const workDir = mkdtempSync(join(tmpdir(), "fieldbase-smoke-"));
const configPath = join(workDir, "config.json");
const storagePath = join(workDir, "storage");

// Bind to a high, ephemeral port to avoid clobbering a running dev server.
const port = 33000 + Math.floor(Math.random() * 1000);
const baseUrl = `http://127.0.0.1:${port}`;

const child = spawn(sidecar, [], {
  env: {
    ...process.env,
    FIELDBASE_DEPLOYMENT: "desktop",
    FIELDBASE_AUTH_MODE: "single",
    FIELDBASE_STORAGE: "local",
    FIELDBASE_STORAGE_LOCAL_PATH: storagePath,
    FIELDBASE_CONFIG_PATH: configPath,
    PORT: String(port),
  },
  stdio: ["ignore", "pipe", "pipe"],
});

const logs: string[] = [];
child.stdout.on("data", (b) => logs.push(`[stdout] ${b}`));
child.stderr.on("data", (b) => logs.push(`[stderr] ${b}`));

let failures = 0;
const tests: { name: string; run: () => Promise<void> }[] = [
  {
    name: "GET /health returns 200 ok",
    run: async () => {
      const res = await fetch(`${baseUrl}/health`);
      assert(res.status === 200, `expected 200, got ${res.status}`);
      const body = (await res.json()) as { status: string };
      assert(body.status === "ok", `expected status=ok, got ${body.status}`);
    },
  },
  {
    name: "GET /api/capabilities returns desktop mode",
    run: async () => {
      const res = await fetch(`${baseUrl}/api/capabilities`);
      assert(res.status === 200, `expected 200, got ${res.status}`);
      const body = (await res.json()) as {
        mode: { deployment: string };
        capabilities: { multiUser: boolean; localMcp: boolean };
      };
      assert(body.mode.deployment === "desktop", `deployment=${body.mode.deployment}`);
      assert(body.capabilities.multiUser === false, "multiUser should be off on desktop");
      assert(body.capabilities.localMcp === true, "localMcp should be on on desktop");
    },
  },
  {
    name: "GET /api/setup reports unconfigured on fresh config",
    run: async () => {
      const res = await fetch(`${baseUrl}/api/setup`);
      assert(res.status === 200, `expected 200, got ${res.status}`);
      const body = (await res.json()) as { kind: string };
      assert(body.kind === "unconfigured", `kind=${body.kind}`);
    },
  },
  {
    name: "POST /api/setup/test rejects an unreachable URL",
    run: async () => {
      const res = await fetch(`${baseUrl}/api/setup/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionString: "postgres://nobody:nobody@127.0.0.1:1/none",
        }),
      });
      assert(res.status === 200, `expected 200, got ${res.status}`);
      const body = (await res.json()) as { ok: boolean };
      assert(body.ok === false, "expected ok=false for an unreachable URL");
    },
  },
  {
    name: "GET /api/data/foo returns 503 with hint (DB not configured)",
    run: async () => {
      const res = await fetch(`${baseUrl}/api/data/foo`);
      assert(res.status === 503, `expected 503, got ${res.status}`);
      const body = (await res.json()) as { hint: string };
      assert(body.hint.includes("/api/setup"), `expected setup hint, got "${body.hint}"`);
    },
  },
];

async function assert(cond: boolean, msg: string): Promise<void> {
  if (!cond) throw new Error(msg);
}

async function waitReady(): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {
      // server not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Sidecar did not become ready within 10s");
}

try {
  await waitReady();
  for (const t of tests) {
    try {
      await t.run();
      console.log(`  ok  ${t.name}`);
    } catch (err) {
      failures++;
      console.error(`  ✗   ${t.name}: ${err instanceof Error ? err.message : err}`);
    }
  }
} catch (err) {
  failures++;
  console.error(`Sidecar startup failed: ${err instanceof Error ? err.message : err}`);
  console.error(logs.join(""));
} finally {
  child.kill("SIGTERM");
  rmSync(workDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} smoke check${failures === 1 ? "" : "s"} failed.`);
  if (failures > 0 && logs.length > 0) {
    console.error("Sidecar log tail:");
    console.error(logs.slice(-20).join(""));
  }
  process.exit(1);
}
console.log(`\nAll ${tests.length} smoke checks passed.`);
