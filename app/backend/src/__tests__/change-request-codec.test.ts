/**
 * Codec tests for ChangeRequestPayload. The Zod schema is the contract between
 * the MCP server, the routes, and the frontend — a regression here is silent
 * data corruption.
 */
import { describe, expect, it } from "bun:test";
import {
  ChangeRequestPayload,
  buildDataFromFields,
  isDeleteToken,
} from "@fieldbase/shared/codecs/change-request";

describe("ChangeRequestPayload", () => {
  it("accepts a CREATE with mixed string and int fields", () => {
    const result = ChangeRequestPayload.safeParse({
      action: "CREATE",
      table: "Company",
      item: [
        { fieldName: "name", new: "Acme" },
        { fieldName: "founded_year", new: 1985 },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("accepts an UPDATE with DELETE token", () => {
    const result = ChangeRequestPayload.safeParse({
      action: "UPDATE",
      table: "Company",
      id: 7,
      updates: [{ fieldName: "founded_year", new: { deleteToken: "DELETE" } }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects an UPDATE without id", () => {
    const result = ChangeRequestPayload.safeParse({
      action: "UPDATE",
      table: "Company",
      updates: [{ fieldName: "name", new: "X" }],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a MERGE with field resolutions", () => {
    const result = ChangeRequestPayload.safeParse({
      action: "MERGE",
      table: "Company",
      sourceId: 1,
      targetId: 2,
      sourceSnapshot: [{ fieldName: "name", value: "Old" }],
      targetSnapshot: [{ fieldName: "name", value: "New" }],
      fieldResolutions: [
        { fieldName: "name", resolvedValue: "New", justification: "newer" },
      ],
    });
    expect(result.success).toBe(true);
  });
});

describe("buildDataFromFields", () => {
  it("translates DELETE tokens into null", () => {
    const data = buildDataFromFields([
      { fieldName: "name", new: "Acme" },
      { fieldName: "discontinued_year", new: { deleteToken: "DELETE" } },
    ]);
    expect(data).toEqual({ name: "Acme", discontinued_year: null });
  });

  it("preserves number values", () => {
    const data = buildDataFromFields([{ fieldName: "year", new: 2024 }]);
    expect(data).toEqual({ year: 2024 });
  });
});

describe("isDeleteToken", () => {
  it("recognizes the canonical shape", () => {
    expect(isDeleteToken({ deleteToken: "DELETE" })).toBe(true);
  });
  it("rejects mismatched shapes", () => {
    expect(isDeleteToken({ deleteToken: "OTHER" })).toBe(false);
    expect(isDeleteToken("DELETE")).toBe(false);
    expect(isDeleteToken(null)).toBe(false);
  });
});
