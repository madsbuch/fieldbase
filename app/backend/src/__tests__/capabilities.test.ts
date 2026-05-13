/**
 * Capability matrix tests. The matrix is queried by both routes (to gate
 * features) and the frontend (to hide affordances) — any change here ripples,
 * so we lock the expected shape down.
 */
import { describe, expect, it } from "bun:test";
import {
  CapabilityDisabledError,
  modeFromEnv,
  resolveCapabilities,
  requireCapability,
} from "@fieldbase/shared/capabilities";

describe("modeFromEnv", () => {
  it("defaults to web deployment", () => {
    expect(modeFromEnv({})).toEqual({ deployment: "web" });
  });
  it("picks up FIELDBASE_DEPLOYMENT=desktop", () => {
    expect(modeFromEnv({ FIELDBASE_DEPLOYMENT: "desktop" })).toEqual({ deployment: "desktop" });
  });
  it("falls back to web for unknown values", () => {
    expect(modeFromEnv({ FIELDBASE_DEPLOYMENT: "rogue" })).toEqual({ deployment: "web" });
  });
});

describe("resolveCapabilities", () => {
  it("enables multiUser/oauth/remoteMcp/s3Storage/urlToPdf on web", () => {
    const caps = resolveCapabilities({ deployment: "web" });
    expect(caps.multiUser).toBe(true);
    expect(caps.oauth).toBe(true);
    expect(caps.remoteMcp).toBe(true);
    expect(caps.localMcp).toBe(false);
    expect(caps.s3Storage).toBe(true);
    expect(caps.urlToPdf).toBe(true);
    expect(caps.vectorSearch).toBe(true);
  });
  it("flips the multi-user/remote bits off on desktop and turns local MCP on", () => {
    const caps = resolveCapabilities({ deployment: "desktop" });
    expect(caps.multiUser).toBe(false);
    expect(caps.oauth).toBe(false);
    expect(caps.remoteMcp).toBe(false);
    expect(caps.localMcp).toBe(true);
    expect(caps.s3Storage).toBe(false);
    expect(caps.urlToPdf).toBe(false);
    expect(caps.vectorSearch).toBe(true);
  });
});

describe("requireCapability", () => {
  it("throws CapabilityDisabledError when the cap is off", () => {
    const mode = { deployment: "desktop" as const };
    const caps = resolveCapabilities(mode);
    expect(() => requireCapability(caps, "multiUser", mode)).toThrow(CapabilityDisabledError);
  });
  it("no-ops when the cap is on", () => {
    const mode = { deployment: "web" as const };
    const caps = resolveCapabilities(mode);
    expect(() => requireCapability(caps, "multiUser", mode)).not.toThrow();
  });
});
