import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EnvironmentConfigError } from "./env";
import { guarded } from "./http";
import { isTransient, retryTransient, UpstreamError, withUpstream, withUpstreamRetry } from "./upstream";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("isTransient", () => {
  it("retries network noise, timeouts, 429 and 5xx", () => {
    expect(isTransient(new TypeError("fetch failed"))).toBe(true);
    expect(isTransient(new Error("RPC timeout reading optimism balance"))).toBe(true);
    expect(isTransient(Object.assign(new Error("nope"), { status: 503 }))).toBe(true);
    expect(isTransient(Object.assign(new Error("nope"), { response: { status: 429 } }))).toBe(true);
  });

  it("never retries a 4xx or an app error", () => {
    expect(isTransient(Object.assign(new Error("nope"), { status: 400 }))).toBe(false);
    expect(isTransient(new Error("Insufficient USDC balance"))).toBe(false);
    expect(isTransient(new Error("Wallet already exists"))).toBe(false);
  });

  it("reads through drizzle's Failed query wrapper to the pg cause", () => {
    const pgDown = new Error("Failed query: select 1", {
      cause: new Error("Connection terminated unexpectedly"),
    });
    expect(isTransient(pgDown)).toBe(true);
  });

  it("treats Postgres connection SQLSTATEs as transient", () => {
    for (const code of ["08006", "08000", "53300", "57P01", "57P03", "ECONNREFUSED", "ETIMEDOUT"]) {
      expect(isTransient(Object.assign(new Error("x"), { code })), code).toBe(true);
    }
    expect(isTransient(Object.assign(new Error("x"), { code: "23505" }))).toBe(false);
  });
});

describe("retryTransient", () => {
  it("retries once on a transient failure then succeeds", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValue("ok");
    await expect(retryTransient(fn, { delayMs: 0 })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("throws immediately on a non-transient failure", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("Insufficient USDC balance"));
    await expect(retryTransient(fn, { delayMs: 0 })).rejects.toThrow("Insufficient USDC balance");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gives up after the attempt budget and throws the last error", async () => {
    const fn = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(retryTransient(fn, { attempts: 3, delayMs: 0 })).rejects.toThrow("fetch failed");
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe("withUpstream", () => {
  it("tags failures with a user-facing message and keeps the cause", async () => {
    const cause = new Error("dial tcp: i/o timeout");
    const err = await withUpstream("the wallet service", async () => {
      throw cause;
    }).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err.message).toBe("Couldn't reach the wallet service right now, try again in a moment.");
    expect(err.cause).toBe(cause);
  });

  it("lets passthrough errors through unwrapped", async () => {
    class LegacySca extends Error {}
    const err = await withUpstreamRetry(
      "the wallet service",
      async () => {
        throw new LegacySca("legacy");
      },
      (e) => e instanceof LegacySca,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(LegacySca);
    expect(err).not.toBeInstanceOf(UpstreamError);
  });
});

describe("ensureDbWarm, cold-start shield", () => {
  it("warms once per window and retries a transient pooler failure", async () => {
    const { ensureDbWarm } = await import("@/db/client");
    const run = vi.fn().mockRejectedValueOnce(new Error("Failed query: select 1", {
      cause: new Error("Connection terminated unexpectedly"),
    })).mockResolvedValue(undefined);
    await expect(ensureDbWarm(run)).resolves.toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    // Second call inside the window is a no-op, the pooler is already warm.
    await expect(ensureDbWarm(run)).resolves.toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("swallows a permanent failure, the real query reports it, not the warm", async () => {
    const { ensureDbWarm } = await import("@/db/client");
    const run = vi.fn().mockRejectedValue(new Error("DATABASE_URL must be set"));
    await expect(ensureDbWarm(run)).resolves.toBe(false); // never throws
  });
});

describe("guarded, error classification + refId", () => {
  const readError = async (res: Response) => (await res.json()) as { error: { code: string; message: string; refId?: string } };

  it("returns a traceable refId on unexpected failures", async () => {
    const res = await guarded("test/route", async () => {
      throw new Error("postgres: connection terminated");
    });
    expect(res.status).toBe(503);
    const { error } = await readError(res);
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    expect(error.refId).toMatch(/^[0-9a-f]{8}$/);
    expect(error.message).toContain(`(Ref: ${error.refId})`);
    expect(error.message).toContain("Fazer is temporarily unavailable");
  });

  it("names the failing upstream service instead of the generic message", async () => {
    const res = await guarded("bridge/burn", async () => {
      throw new UpstreamError("the Optimism network");
    });
    const { error } = await readError(res);
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    expect(error.message).toContain("Couldn't reach the Optimism network");
    expect(error.message).not.toContain("Fazer is temporarily unavailable");
    expect(error.refId).toMatch(/^[0-9a-f]{8}$/);
  });

  it("returns an actionable message when a network mode environment config is missing", async () => {
    const res = await guarded("verify/intents:create", async () => {
      throw new EnvironmentConfigError("mainnet", "Escrow mainnet configuration missing ESCROW_LIVE_ADDRESS");
    });
    expect(res.status).toBe(503);
    const { error } = await readError(res);
    expect(error.code).toBe("SERVICE_UNAVAILABLE");
    expect(error.message).toBe("Mainnet payments are not configured yet. Switch to Testnet Mode in Settings to continue.");
    expect(error.message).not.toContain("Fazer is temporarily unavailable");
    expect(error.message).not.toContain("ESCROW_LIVE_ADDRESS");
    expect(error.refId).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("reliability wiring (source guards)", () => {
  it("outbound transaction routes declare an explicit maxDuration", () => {
    for (const rel of [
      "src/app/api/bridge/burn/route.ts",
      "src/app/api/bridge/claim/route.ts",
      "src/app/api/bridge/history/mint/route.ts",
      "src/app/api/send/fazer/route.ts",
      "src/app/api/send/crypto/route.ts",
      "src/app/api/gateway/deposit/route.ts",
      "src/app/api/gateway/mint/route.ts",
    ]) {
      expect(src(rel), rel).toMatch(/export const maxDuration = 60/);
    }
  });

  it("wallet provisioning and chain reads go through the retry wrapper", () => {
    expect(src("src/lib/circle.ts")).toMatch(/withUpstreamRetry\("the wallet service"/);
    expect(src("src/lib/wallets.ts")).toMatch(/withUpstreamRetry\("the wallet service"/);
    expect(src("src/lib/cctp.ts")).toMatch(/withUpstreamRetry\(`the \$\{.*shortName\} network`/);
  });

  it("guarded() warms the pooler before the handler and eth_gasPrice can't kill a quote", () => {
    expect(src("src/lib/http.ts")).toContain("await ensureDbWarm()");
    expect(src("src/lib/gas-oracle.ts")).toMatch(/retryTransient\(\(\) => client\.getGasPrice\(\)\)\.catch/);
  });

  it("classifies Supabase Session Mode pool exhaustion (EMAXCONNSESSION) as transient", () => {
    expect(
      isTransient(new Error("(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15")),
    ).toBe(true);
  });

  it("Better Auth route warms DB and logs failures; bridge quote caps retries and scopes balances", () => {
    const authRoute = src("src/app/api/auth/[...all]/route.ts");
    expect(authRoute).toContain("await ensureDbWarm()");
    expect(authRoute).toContain("Better Auth handler threw");

    const quoteRoute = src("src/app/api/bridge/quote/route.ts");
    expect(quoteRoute).toContain("chainsToBalance");
    expect(quoteRoute).toContain("readBoundedBalance");

    const bridgeView = src("src/components/cctp-bridge-view.tsx");
    expect(bridgeView).toContain("MAX_QUOTE_AUTO_RETRIES");
    expect(bridgeView).toContain("activeController?.abort()");
  });

  it("binds own-wallet bridge passkey step-up recipient to 'self' on both client and server", () => {
    expect(src("src/lib/bridge-context.tsx")).toContain('recipient: params.recipientAddress || "self"');
    expect(src("src/app/api/bridge/burn/route.ts")).toContain('recipient: validatedExternalRecipient ?? "self"');
  });

  it("the bridge error banner wraps at word boundaries, not mid-word", () => {
    const view = src("src/components/cctp-bridge-view.tsx");
    const line = view.split("\n").find((l) => l.includes("errorMessage"));
    const cls = view.slice(Math.max(0, view.indexOf("{txState.errorMessage}") - 300), view.indexOf("{txState.errorMessage}"));
    expect(line).toBeTruthy();
    expect(cls).toContain("break-words");
    expect(cls).not.toContain("break-all");
  });

  it("a dropped connection recovers through reconnecting, never a false failure", () => {
    const ctx = src("src/lib/bridge-context.tsx");
    // Transport drops enter the idempotency-key recovery flow; the destructive failure copy is gone.
    expect(ctx).not.toContain("Connection lost, check your network and try again.");
    expect(ctx).toContain("isReconnecting: true");
    expect(ctx).toContain("/api/bridge/burn/status?idempotencyKey=");
  });
});
