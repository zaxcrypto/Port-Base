import { describe, expect, it } from "vitest";
import { isUuid, UUID_RE } from "./uuid";

describe("isUuid", () => {
  it("accepts canonical v1-v5 UUIDs case-insensitively", () => {
    expect(isUuid("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isUuid("550E8400-E29B-41D4-A716-446655440000")).toBe(true);
    expect(isUuid("00000000-0000-0000-0000-000000000000")).toBe(true);
    expect(UUID_RE.test("f47ac10b-58cc-4372-a567-0e02b2c3d479")).toBe(true);
  });

  it("rejects all-hyphen, missing segments, short/long, and non-hex shapes", () => {
    expect(isUuid("------------------------------------")).toBe(false);
    expect(isUuid("550e8400e29b41d4a716446655440000")).toBe(false);
    expect(isUuid("550e8400-e29b-41d4-a716-44665544000")).toBe(false);
    expect(isUuid("550e8400-e29b-41d4-a716-4466554400000")).toBe(false);
    expect(isUuid("550e8400-e29b-41d4-a716-44665544000g")).toBe(false);
    expect(isUuid("550e8400-e29b-41d4-a716")).toBe(false);
    expect(isUuid("")).toBe(false);
    expect(isUuid(" 550e8400-e29b-41d4-a716-446655440000")).toBe(false);
    expect(isUuid("550e8400-e29b-41d4-a716-446655440000 ")).toBe(false);
  });
});
