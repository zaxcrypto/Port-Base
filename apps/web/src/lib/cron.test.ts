import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cronAuthorized, runPhase } from "./cron";

const SECRET = "a-cron-secret-that-is-at-least-32-chars";
const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("cronAuthorized", () => {
  it("accepts only the exact bearer secret", () => {
    expect(cronAuthorized(`Bearer ${SECRET}`, SECRET)).toBe(true);
    expect(cronAuthorized(`Bearer ${SECRET}x`, SECRET)).toBe(false);
    expect(cronAuthorized(SECRET, SECRET)).toBe(false);
    expect(cronAuthorized(null, SECRET)).toBe(false);
    expect(cronAuthorized("Bearer ", SECRET)).toBe(false);
  });

  it("refuses everything when the secret is missing or too short", () => {
    expect(cronAuthorized("Bearer ", "")).toBe(false);
    expect(cronAuthorized("Bearer short", "short")).toBe(false);
    expect(cronAuthorized("Bearer undefined", undefined)).toBe(false);
  });
});

describe("runPhase", () => {
  it("wraps a successful phase's fields under ok: true", async () => {
    const result = await runPhase(async () => ({ submitted: 3, synced: 2 }));
    expect(result).toEqual({ ok: true, submitted: 3, synced: 2 });
  });

  it("turns a thrown error into { ok: false, error } instead of rejecting", async () => {
    const result = await runPhase(async () => {
      throw new TypeError("fetch failed");
    });
    expect(result).toEqual({ ok: false, error: "fetch failed" });
    const odd = await runPhase(async () => {
      throw "weird";
    });
    expect(odd).toEqual({ ok: false, error: "weird" });
  });
});

describe("cron/payments route", () => {
  it("isolates every phase so one failure cannot 503 the pass", () => {
    const route = src("src/app/api/cron/payments/route.ts");
    for (const phase of ["runPaymentWorker", "runRelayWorker", "indexEscrow", "reconcileEscrow", "pruneExpired", "sendAlerts", "runClaimMentions"]) {
      expect(route, `${phase} must run inside runPhase`).toContain(`runPhase(() =>`);
    }
    // The pass always answers 200 with a per-phase report; a failed phase is { ok: false, error }.
    expect(route).toContain("cron pass phase failed");
    expect(route).toContain("flatPhases.every");
  });
});
