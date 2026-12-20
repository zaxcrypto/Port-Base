import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");
const readRoot = (rel: string) => readFileSync(join(__dirname, "..", "..", rel), "utf8");

describe("mock/dev endpoint production lockdown", () => {
  it("claim/reset returns 404 in production before touching mockMode", () => {
    const src = read("app/api/claim/reset/route.ts");
    const prodGuard = src.indexOf('process.env.NODE_ENV === "production"');
    const mockCall = src.indexOf("mockMode()");
    expect(prodGuard).toBeGreaterThan(-1);
    expect(prodGuard).toBeLessThan(mockCall);
    expect(src.slice(prodGuard, mockCall)).toContain('apiError(404, "NOT_FOUND"');
    // the guard short-circuits with a plain return, so mockMode never runs in prod
    expect(src.slice(prodGuard, mockCall)).toContain("return");
  });

  it("mockMode() itself fails closed whenever production runtime markers are present", () => {
    const src = read("lib/mock-mode.ts");
    expect(src).toContain('env.NODE_ENV === "production" || env.VERCEL_ENV === "production"');
    expect(src).toContain("if (productionRuntime(env)) return false");
    expect(src).toContain('return env.FAZER_API_MOCKS === "1" || env.DOTS_API_MOCKS === "1"');
    expect(src).not.toContain("throw new Error");
  });
});

describe("public route access without auth or App Lock loops", () => {
  it("/@<id> and /u/<id> are App Lock and boot-gate exempt", () => {
    const src = read("components/session.tsx");
    const exemptStart = src.indexOf("const appLockExempt =");
    const exemptEnd = src.indexOf(";", src.indexOf('pathname.startsWith("/telegram/")')) ;
    const block = src.slice(exemptStart, exemptEnd + 80);
    expect(block).toContain('pathname.startsWith("/@")');
    expect(block).toContain('pathname.startsWith("/u/")');
    // claim links stay exempt too
    expect(block).toContain('pathname.startsWith("/claim/")');
  });

  it("proxy matcher only guards /api so page routes never redirect-loop", () => {
    const src = read("proxy.ts");
    expect(src).toContain('matcher: "/api/((?!webhooks/).*)"');
  });
});

describe("payment integrity guards", () => {
  it("rejects self-transfer by Fazer ID and by wallet address", () => {
    const fazer = read("app/api/send/fazer/route.ts");
    expect(fazer).toContain("recipient.userId === user.id");
    expect(fazer).toContain("Cannot send to your own Fazer ID");
    const crypto = read("app/api/send/crypto/route.ts");
    expect(crypto).toContain("sourceWallet.address.toLowerCase() === to.toLowerCase()");
    expect(crypto).toContain("Cannot send to your own wallet address");
  });

  it("uses integer micro-units and rejects non-positive amounts", () => {
    const crypto = read("app/api/send/crypto/route.ts");
    expect(crypto).toContain("parseUsdc(amount)");
    expect(crypto).toContain("amountUnits <= 0n");
    const fazer = read("app/api/send/fazer/route.ts");
    expect(fazer).toContain("Amount must be greater than zero");
  });

  it("enforces idempotency keys on fazer sends", () => {
    const fazer = read("app/api/send/fazer/route.ts");
    expect(fazer).toContain("idempotencyKey");
    expect(fazer).toContain("fazerTransfers.idempotencyKey");
  });
});

describe("security headers", () => {
  it("frame-ancestors keeps the global app strict and allows any secure outer site for orb-embedded routes", () => {
    const src = readRoot("next.config.ts");
    expect(src).toContain("frame-ancestors 'self' chrome-extension: https://web.telegram.org https://*.telegram.org");
    expect(src).toContain("frame-ancestors 'self' chrome-extension: https:");
  });

  it("emits nosniff, referrer, permissions and HSTS headers globally", () => {
    const src = readRoot("next.config.ts");
    expect(src).toContain('"X-Content-Type-Options", value: "nosniff"');
    expect(src).toContain('"Referrer-Policy", value: "strict-origin-when-cross-origin"');
    expect(src).toContain("camera=(self), microphone=(self), geolocation=()");
    expect(src).toContain('"Strict-Transport-Security"');
    expect(src).toContain("max-age=63072000; includeSubDomains; preload");
  });
});
