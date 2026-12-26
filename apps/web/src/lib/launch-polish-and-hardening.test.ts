import { describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { formatApprovalSummary } from "@/components/approval-prompt";
import { normalizeAmount, normalizeBalance } from "@/lib/amount";
import { claimCdpDeliveryDb, releaseCdpDeliveryDb } from "@/lib/cdp-webhook";
import { sanitizeErrorPathname } from "@/lib/error-log";
import { encodeStepUpScope } from "@/lib/mfa";
import { refreshSessionFreshness } from "@/lib/session";

describe("#140 frontend polish", () => {
  it("rejects ambiguous 1,234 / 1,000 comma inputs while keeping unambiguous forms", () => {
    expect(normalizeAmount("1,234")).toBeNull();
    expect(normalizeAmount("1,000")).toBeNull();
    expect(normalizeBalance("1,000")).toBeNull();
    expect(normalizeAmount("1,000.50")).toBe("1000.50");
    expect(normalizeAmount("12,345,678")).toBe("12345678");
    expect(normalizeAmount("12,5")).toBe("12.5");
    expect(normalizeAmount("0,001")).toBe("0.001");
  });

  it("redacts claim, verify, and long token path segments before logging errors", () => {
    expect(sanitizeErrorPathname("/claim/secret-claim-token-12345?foo=bar#hash")).toBe("/claim/[redacted]");
    expect(sanitizeErrorPathname("/c/abc123token")).toBe("/c/[redacted]");
    expect(sanitizeErrorPathname("/verify/intent-99999")).toBe("/verify/[redacted]");
    expect(sanitizeErrorPathname("/wallet/0123456789abcdef0123456789abcdef")).toBe("/wallet/[redacted]");
    expect(sanitizeErrorPathname("/send")).toBe("/send");
    expect(sanitizeErrorPathname("")).toBe("/");
  });

  it("formats payment and transfer approval summaries for passkey and PIN sheets", () => {
    expect(
      formatApprovalSummary({
        type: "payment",
        platform: "x",
        handle: "@alice",
        amount: "25",
        token: "USDC",
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
      }),
    ).toBe("25 USDC to @alice");

    expect(
      formatApprovalSummary({
        type: "transfer",
        kind: "crypto_send",
        chain: "base",
        recipient: "0x1234567890abcdef1234567890abcdef12345678",
        amount: "10.5",
        token: "USDC",
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
      }),
    ).toBe("10.5 USDC to 0x1234...5678");

    expect(formatApprovalSummary({ type: "passkeys" })).toBeNull();
  });
});

describe("#139 CSP directives", () => {
  it("ships tightened baseline CSP directives on every route group", async () => {
    const groups = (await nextConfig.headers!()) as Array<{
      source: string;
      headers: Array<{ key: string; value: string }>;
    }>;
    const csps = groups.flatMap((g) =>
      g.headers.filter((h) => h.key === "Content-Security-Policy").map((h) => h.value),
    );
    expect(csps.length).toBeGreaterThanOrEqual(3);
    for (const csp of csps) {
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");
      expect(csp).toContain("img-src 'self' data: blob: https:");
      expect(csp).toContain("font-src 'self' data:");
      expect(csp).toContain("connect-src 'self' https: wss:");
      expect(csp).toContain("frame-src 'self' https://oauth.telegram.org");
    }
  });
});

describe("#138 webhook replay and retry rollback", () => {
  it("claims CDP deliveries once in DB, drops replays, and releases on error so retries run", async () => {
    const rows = new Set<string>();
    const fakeDb = {
      insert: () => ({
        values: (val: { id: string }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              if (rows.has(val.id)) return [];
              rows.add(val.id);
              return [{ id: val.id }];
            },
          }),
        }),
      }),
      delete: () => ({
        where: async () => {
          rows.clear();
        },
      }),
    };

    const sig = `t=1700000000,v0=${"a".repeat(64)}`;
    expect(await claimCdpDeliveryDb(fakeDb as never, sig, 1_700_000_000_000)).toBe(true);
    expect(await claimCdpDeliveryDb(fakeDb as never, sig, 1_700_000_001_000)).toBe(false);

    await releaseCdpDeliveryDb(fakeDb as never, sig);
    expect(await claimCdpDeliveryDb(fakeDb as never, sig, 1_700_000_002_000)).toBe(true);
  });
});

describe("#137 auth hardening", () => {
  it("updates only updatedAt in refreshSessionFreshness and never overwrites createdAt", async () => {
    const setSpy = vi.fn(() => ({ where: vi.fn(async () => undefined) }));
    const fakeDb = { update: () => ({ set: setSpy }) };
    const now = new Date("2026-12-26T10:00:00Z");

    await refreshSessionFreshness(fakeDb as never, "sess_1", now);

    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy).toHaveBeenCalledWith({ updatedAt: now });
  });

  it("binds step-up scopes to an optional actionHash while remaining backward-compatible", () => {
    expect(encodeStepUpScope("send")).toBe("send");
    expect(encodeStepUpScope("send", null)).toBe("send");
    const a = encodeStepUpScope("send", "to:0xabc:amount:100");
    const b = encodeStepUpScope("send", "to:0xdef:amount:100");
    expect(a).toMatch(/^send:[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });
});
