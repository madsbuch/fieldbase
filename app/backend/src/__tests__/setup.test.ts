/**
 * Setup-flow unit tests. The HTTP surface is exercised end-to-end by
 * scripts/smoke-test-sidecar.ts against a real compiled sidecar binary;
 * here we only assert the in-process state machine and the redaction
 * helpers that the smoke test can't easily reach.
 */
import { describe, expect, it, beforeAll } from "bun:test";

// Force unconfigured boot.
delete process.env.FIELDBASE_DATABASE_URL;
delete process.env.DATABASE_URL;
delete process.env.SQLITE_PATH;
process.env.FIELDBASE_DEPLOYMENT = "web";
process.env.FIELDBASE_CONFIG_PATH = `/tmp/fieldbase-test-${Date.now()}.json`;
process.env.FIELDBASE_AUTH_MODE = "single";

const { initDb, getState } = await import("../db/index.ts");
const { getSetupState } = await import("../services/setup.service.ts");

beforeAll(async () => {
  await initDb();
});

describe("setup state on a fresh install", () => {
  it("db reports kind=unconfigured with no env and no file", () => {
    expect(getState().kind).toBe("unconfigured");
  });

  it("getSetupState mirrors the db state and surfaces the config path", () => {
    const s = getSetupState("unknown");
    expect(s.kind).toBe("unconfigured");
    if (s.kind === "unconfigured") {
      const expectedPath = process.env.FIELDBASE_CONFIG_PATH;
      expect(expectedPath).toBeDefined();
      expect(s.configPath).toBe(expectedPath as string);
      expect(["postgres", "sqlite"]).toContain(s.activeDialect);
    }
  });
});
