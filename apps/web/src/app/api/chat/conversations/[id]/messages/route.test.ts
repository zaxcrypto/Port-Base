import { describe, expect, it } from "vitest";
import { encodeMessageCursor } from "@/lib/chat-server";
import { parseMessagesQuery } from "./route";

const params = (init: Record<string, string>) => new URLSearchParams(init);
const cursor = () => encodeMessageCursor(new Date("2026-11-20T15:00:00.000Z"), "3f6a1b2c-9d4e-4f7a-8b9c-0d1e2f3a4b5c");

describe("parseMessagesQuery", () => {
  it("defaults to the latest page of 20", () => {
    expect(parseMessagesQuery(params({}))).toEqual({ limit: 20, decoded: null });
  });

  it("accepts a limit up to 50 and a valid cursor", () => {
    const parsed = parseMessagesQuery(params({ limit: "50", before: cursor() }));
    expect("error" in parsed).toBe(false);
    if (!("error" in parsed)) {
      expect(parsed.limit).toBe(50);
      expect(parsed.decoded?.id).toBe("3f6a1b2c-9d4e-4f7a-8b9c-0d1e2f3a4b5c");
    }
  });

  it("rejects limits outside 1..50 and non-numeric values", () => {
    for (const limit of ["0", "51", "abc", "-3"]) {
      const parsed = parseMessagesQuery(params({ limit }));
      expect("error" in parsed).toBe(true);
    }
  });

  it("rejects a malformed cursor with a 400 error", () => {
    for (const bad of ["zzz", "aGVsbG8", Buffer.from("x|y").toString("base64url")]) {
      const parsed = parseMessagesQuery(params({ before: bad }));
      expect("error" in parsed && parsed.error).toBe("Invalid message cursor");
    }
  });
});
