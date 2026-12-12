import { afterEach, describe, expect, it, vi } from "vitest";
import { retryBackoffMs } from "@/lib/ui-retry";

process.env.DATABASE_URL = "postgresql://dots@127.0.0.1:5432/dots";

describe("db client pooling", () => {
  afterEach(async () => {
    const g = globalThis as unknown as {
      __fazerDb?: { pool: { end: () => Promise<void> } };
    };
    await g.__fazerDb?.pool.end().catch(() => {});
    delete g.__fazerDb;
    delete process.env.DATABASE_LISTEN_URL;
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("uses a dedicated session-mode URL for LISTEN, falling back to DATABASE_URL", async () => {
    process.env.DATABASE_LISTEN_URL = "postgresql://dots@127.0.0.1:5433/dots";
    const { databaseListenUrl } = await import("./client");
    expect(databaseListenUrl()).toBe("postgresql://dots@127.0.0.1:5433/dots");
    delete process.env.DATABASE_LISTEN_URL;
    expect(databaseListenUrl()).toBe(process.env.DATABASE_URL);
  });

  it("reuses one pool across module re-imports (HMR) via globalThis", async () => {
    const first = await import("./client");
    const second = await import("./client");
    vi.resetModules();
    const third = await import("./client");
    expect(first.db()).toBe(second.db());
    expect(first.db()).toBe(third.db());
    const g = globalThis as unknown as { __fazerDb?: { pool: { totalCount: number } } };
    expect(g.__fazerDb?.pool.totalCount).toBeDefined();
  });

  it("caps default pool size to 2 when DATABASE_URL uses Supabase Session Mode (:5432)", async () => {
    const { isSupabaseSessionPoolerUrl, resolvePoolMax } = await import("./client");
    const sessionUrl = "postgresql://user:pw@aws-0-ap-south-1.pooler.supabase.com:5432/postgres";
    const txUrl = "postgresql://user:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true";
    expect(isSupabaseSessionPoolerUrl(sessionUrl)).toBe(true);
    expect(isSupabaseSessionPoolerUrl(txUrl)).toBe(false);
    expect(resolvePoolMax(sessionUrl, undefined)).toBe(2);
    expect(resolvePoolMax(txUrl, undefined)).toBe(4);
    expect(resolvePoolMax(sessionUrl, "6")).toBe(6);
  });

  it("classifies connection-establishment failures as safe-to-retry, never mid-query errors", async () => {
    const { isConnectTimeFailure } = await import("./client");
    expect(isConnectTimeFailure(new Error("timeout exceeded when trying to connect"))).toBe(true);
    expect(isConnectTimeFailure(new Error("Connection terminated due to connection timeout"))).toBe(true);
    // Drizzle wraps pg errors in its own Error with the pg error as `cause` - classify through it.
    const wrapped = new Error("Failed query: select 1");
    (wrapped as { cause?: unknown }).cause = new Error("timeout exceeded when trying to connect");
    expect(isConnectTimeFailure(wrapped)).toBe(true);
    // Anything that can surface after the query reached the backend must never be retried here.
    expect(isConnectTimeFailure(new Error("Connection terminated unexpectedly"))).toBe(false);
    expect(isConnectTimeFailure(new Error("duplicate key value violates unique constraint"))).toBe(false);
    expect(isConnectTimeFailure(new Error("Connection ended"))).toBe(false);
  });

  it("keeps exactly one shared LISTEN connection across chat and wallet channels", async () => {
    const shared = await import("../lib/pg-listen");
    // Neither realtime bus constructs its own pg Client anymore; both register their channel
    // on the shared connection instead.
    const fs = await import("node:fs");
    const walletSource = fs.readFileSync(new URL("../lib/wallet-events.ts", import.meta.url), "utf8");
    const chatSource = fs.readFileSync(new URL("../lib/chat-events.ts", import.meta.url), "utf8");
    for (const source of [walletSource, chatSource]) {
      expect(source).not.toContain("new Client");
      expect(source).toContain("listenOnSharedPgConnection");
    }
    expect(typeof shared.listenOnSharedPgConnection).toBe("function");
  });
});

describe("retryBackoffMs", () => {
  it("doubles from 3s and caps at 30s", () => {
    expect(retryBackoffMs(0)).toBe(3_000);
    expect(retryBackoffMs(1)).toBe(6_000);
    expect(retryBackoffMs(2)).toBe(12_000);
    expect(retryBackoffMs(3)).toBe(24_000);
    expect(retryBackoffMs(4)).toBe(30_000);
    expect(retryBackoffMs(10)).toBe(30_000);
  });
});
