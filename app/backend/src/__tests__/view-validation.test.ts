/**
 * View SQL validation — the user can write arbitrary SQL but we don't want
 * mutations or multi-statement bombs sneaking through. These are unit tests
 * on the validator alone; the actual CREATE VIEW runs against the DB and is
 * covered by smoke tests.
 */
import { describe, expect, it } from "bun:test";
import { validateViewSql } from "../services/view.service.ts";

describe("validateViewSql", () => {
  it("accepts plain SELECT", () => {
    expect(() => validateViewSql("SELECT id FROM Company")).not.toThrow();
  });
  it("accepts WITH clause", () => {
    expect(() => validateViewSql("WITH x AS (SELECT 1) SELECT * FROM x")).not.toThrow();
  });
  it("rejects INSERT", () => {
    expect(() => validateViewSql("INSERT INTO Company VALUES (1)")).toThrow();
  });
  it("rejects UPDATE", () => {
    expect(() => validateViewSql("UPDATE Company SET name = 'x'")).toThrow();
  });
  it("rejects DELETE", () => {
    expect(() => validateViewSql("DELETE FROM Company")).toThrow();
  });
  it("rejects semicolons (multi-statement defense)", () => {
    expect(() => validateViewSql("SELECT 1; DROP TABLE Company")).toThrow();
  });
});
