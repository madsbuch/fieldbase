/**
 * Connection-string parsing — quick checks on the dialect inference rules so
 * a regression in scheme handling is caught before it reaches setup-time.
 */
import { describe, expect, it } from "bun:test";
import { parseConnectionString } from "../config.ts";

describe("parseConnectionString", () => {
  it("infers postgres from postgres:// scheme", () => {
    expect(parseConnectionString("postgres://u:p@h:5432/db")).toEqual({
      dialect: "postgres",
      url: "postgres://u:p@h:5432/db",
    });
  });

  it("infers postgres from postgresql:// scheme", () => {
    expect(parseConnectionString("postgresql://u:p@h:5432/db").dialect).toBe("postgres");
  });

  it("strips the sqlite: prefix and infers sqlite", () => {
    expect(parseConnectionString("sqlite:./fieldbase.sqlite")).toEqual({
      dialect: "sqlite",
      url: "./fieldbase.sqlite",
    });
  });

  it("supports sqlite::memory:", () => {
    expect(parseConnectionString("sqlite::memory:").dialect).toBe("sqlite");
  });

  it("falls back to sqlite for bare .sqlite paths", () => {
    expect(parseConnectionString("/tmp/foo.sqlite").dialect).toBe("sqlite");
  });

  it("rejects an ambiguous string", () => {
    expect(() => parseConnectionString("mysql://x")).toThrow();
  });
});
