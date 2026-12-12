import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Param } from "drizzle-orm";

interface StoredNotification {
  id: string;
  userId: string;
  type: "payment" | "security" | "system";
  title: string;
  body: string;
  metadata: Record<string, unknown> | null;
  readAt: Date | null;
  createdAt: Date;
}

const storedRows: StoredNotification[] = [];
const currentRequestCookies = new Map<string, string>();

function collectSqlParams(node: unknown, out: unknown[] = []): unknown[] {
  if (!node || typeof node !== "object") return out;
  if (node instanceof Param) {
    out.push(node.value);
    return out;
  }
  const chunks = (node as { queryChunks?: unknown[] }).queryChunks;
  if (Array.isArray(chunks)) {
    for (const chunk of chunks) {
      collectSqlParams(chunk, out);
    }
  }
  return out;
}

function makeFakeDatabase() {
  return {
    select(shape: Record<string, unknown>) {
      return {
        from() {
          return {
            where(whereExpr: unknown) {
              const params = collectSqlParams(whereExpr);
              // App Lock read enforcement rows (settings, payment PIN, lock state): this fixture
              // user has none of them, so enforcement disengages exactly as it does for a real
              // PIN-less user and the notification reads below run unimpeded.
              if ("enabled" in shape || "hash" in shape || "lockedAt" in shape) {
                return {
                  limit: async () => [] as unknown[],
                };
              }
              if ("unread" in shape) {
                const userId = String(params[0] ?? "");
                const unread = storedRows.filter((r) => r.userId === userId && r.readAt === null).length;
                return Promise.resolve([{ unread }]);
              }
              return {
                orderBy() {
                  return {
                    limit(maxRows: number) {
                      const stringParams = params.filter((value): value is string => typeof value === "string");
                      const userId = stringParams[0] ?? "";
                      const isBootstrap = "readAt" in shape;
                      let rows = storedRows.filter((r) => r.userId === userId);
                      if (!isBootstrap) {
                        const cursorId = stringParams[1] ?? "";
                        const cursorDate = params.find((v): v is Date => v instanceof Date);
                        if (cursorDate) {
                          const cursorMs = cursorDate.getTime();
                          rows = rows.filter((r) => {
                            const ms = r.createdAt.getTime();
                            return ms > cursorMs || (ms === cursorMs && r.id > cursorId);
                          });
                        }
                      }
                      rows.sort((a, b) => {
                        const dt = b.createdAt.getTime() - a.createdAt.getTime();
                        return dt !== 0 ? dt : b.id.localeCompare(a.id);
                      });
                      return Promise.resolve(rows.slice(0, maxRows));
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    connection: vi.fn(async () => {}),
  };
});

// The fake DB answers every select with the same row, which App Lock's credential lookup would
// read as an enrolled passkey; this suite is not about App Lock, so the read gate is neutral here.
vi.mock("@/lib/app-lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-lock")>()),
  requireAppLockReadAccess: vi.fn(async () => null),
}));

vi.mock("@/db/client", () => ({
  db: () => makeFakeDatabase(),
  ensureDbWarm: async () => true,
}));

vi.mock("@/lib/rate-limit", () => ({
  limitRequest: vi.fn(async () => null),
}));

vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => {
    if (currentRequestCookies.get("cookie")?.includes("fazer_session=valid-session")) {
      return { id: "user-1" };
    }
    return Response.json({ error: { code: "UNAUTHORIZED", message: "Sign in required" } }, { status: 401 });
  }),
}));

import { proxy } from "@/proxy";
import { GET } from "./route";
import {
  createBackgroundNotificationWatcher,
  createOrbPillController,
  DEFAULT_ORB_NOTIFY_STATE,
  ORB_AUTH_BACKOFF_MS,
  type OrbNotificationItem,
  type OrbNotifyDebugState,
  type OrbNotifyStorageState,
} from "../../../../../../extension/src/orb-notifications";

async function writeNodeResponse(res: ServerResponse, webRes: Response): Promise<void> {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const buf = Buffer.from(await webRes.arrayBuffer());
  res.end(buf);
}

describe("Floating Orb Notifications End-to-End (HTTP -> proxy -> /api/notifications/latest -> watcher -> pill)", () => {
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = `${baseUrl}${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    currentRequestCookies.set("cookie", headers.get("cookie") ?? "");
    try {
      const nextReq = new NextRequest(url, { method: req.method ?? "GET", headers });
      const blocked = proxy(nextReq);
      if (blocked) {
        await writeNodeResponse(res, blocked);
        return;
      }
      if (nextReq.nextUrl.pathname === "/api/notifications/latest") {
        const routeRes = await GET(nextReq);
        await writeNodeResponse(res, routeRes);
        return;
      }
      res.statusCode = 404;
      res.end("Not Found");
    } finally {
      currentRequestCookies.delete("cookie");
    }
  });

  beforeAll(async () => {
    // The proxy fails closed on extension origins unless the deployment allowlists the extension
    // ID, so this fixture runs the way a real extension-supporting deployment is configured.
    vi.stubEnv("ALLOWED_EXTENSION_IDS", "apebmljnjgpppiaojmdmehdhpdknngji");
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    storedRows.length = 0;
  });

  it("blocks third-party cross-site Origins while allowing MV3 background GET /api/notifications/latest through to live pill", async () => {
    // 1. Third-party page with Origin header + Sec-Fetch-Site: cross-site stays blocked with 403.
    const blockedRes = await fetch(`${baseUrl}/api/notifications/latest`, {
      headers: {
        Origin: "https://evil.example",
        "Sec-Fetch-Site": "cross-site",
        "Sec-Fetch-Mode": "cors",
        Cookie: "fazer_session=valid-session",
      },
    });
    expect(blockedRes.status).toBe(403);
    expect(await blockedRes.json()).toMatchObject({ error: { code: "CROSS_SITE_REQUEST" } });

    // 2. Seed a fresh (<120s) unread Circle USDC deposit notification before extension bootstrap.
    const t0 = Date.now() - 5_000;
    storedRows.push({
      id: "11111111-1111-4111-8111-111111111111",
      userId: "user-1",
      type: "payment",
      title: "USDC Received",
      body: "Received 10.00 USDC on Arc Testnet.",
      metadata: {
        category: "payment",
        amountUsdc: "10.00",
        chain: "arc",
        actionUrl: "/activity",
      },
      readAt: null,
      createdAt: new Date(t0),
    });

    // Wire real OrbPillController with controllable timeout registry.
    let seq = 0;
    const timers = new Map<number, { fn: () => void; ms: number }>();
    const shownPills: string[] = [];
    let hiddenPills = 0;
    const pill = createOrbPillController({
      isPanelOpen: () => false,
      onShow: (summary) => shownPills.push(summary),
      onHide: () => {
        hiddenPills += 1;
      },
      setTimeoutFn: (fn, ms) => {
        const id = ++seq;
        timers.set(id, { fn, ms });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: (t) => {
        if (t !== undefined) timers.delete(t as unknown as number);
      },
      now: () => 10_000,
    });

    let watcherState: OrbNotifyStorageState = { ...DEFAULT_ORB_NOTIFY_STATE };
    let debugState = null as OrbNotifyDebugState | null;
    let clock = 100_000;
    let sendCookie = true;

    const watcher = createBackgroundNotificationWatcher({
      webOrigin: baseUrl,
      // Dimmed idle orb state must still poll.
      getIdleState: async () => "idle",
      getState: async () => watcherState,
      setState: async (next) => {
        watcherState = next;
      },
      setDebugState: async (nextDebug) => {
        debugState = nextDebug;
      },
      // Simulate Chrome MV3 service worker CORS GET: Origin: chrome-extension://<allowlisted id>
      // plus Sec-Fetch-Site: cross-site, which is what the real worker actually sends.
      fetchFn: ((input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set("Origin", "chrome-extension://apebmljnjgpppiaojmdmehdhpdknngji");
        headers.set("Sec-Fetch-Site", "cross-site");
        headers.set("Sec-Fetch-Mode", "cors");
        if (sendCookie) headers.set("Cookie", "fazer_session=valid-session");
        return fetch(input, { ...init, headers });
      }) as typeof fetch,
      getActiveTabId: async () => 99,
      sendToTab: async (tabId, message) => {
        expect(tabId).toBe(99);
        pill.enqueue(message.items as OrbNotificationItem[]);
      },
      now: () => clock,
    });

    // First poll (no `since` cursor yet) passes proxy.ts, but the pre-existing API row is only
    // a baseline. It seeds cursor/ledger state silently and must never replay as a live pill.
    const bootstrapOutcome = await watcher.poll();
    expect(bootstrapOutcome).toEqual({ polled: true, delivered: 0, status: 200 });
    expect(debugState?.lastStatus).toBe(200);
    expect(debugState?.lastDelivered).toBe(0);
    expect(watcherState.cursor).toBeTruthy();
    expect(watcherState.baselineHydrated).toBe(true);
    expect(watcherState.seenIds).toContain(`11111111-1111-4111-8111-111111111111:${new Date(t0).toISOString()}`);
    expect(shownPills).toEqual([]);
    expect(pill.isShowing()).toBe(false);
    expect(timers.size).toBe(0);

    // Immediate re-poll hits real 304 Not Modified and never replays the baseline notification.
    clock += 20_000;
    const notModified = await watcher.poll();
    expect(notModified).toEqual({ polled: true, delivered: 0, reason: "not_modified", status: 304 });
    expect(shownPills).toEqual([]);

    // 3. New USDC deposit arrives after cursor seed -> delta poll delivers it -> 5s pill slides out.
    storedRows.push({
      id: "22222222-2222-4222-8222-222222222222",
      userId: "user-1",
      type: "payment",
      title: "USDC Received",
      body: "Received 25.00 USDC on Base Sepolia.",
      metadata: {
        category: "payment",
        amountUsdc: "25.00",
        chain: "base",
        actionUrl: "/activity",
      },
      readAt: null,
      createdAt: new Date(Date.now() + 1_000),
    });

    clock += 20_000;
    const deltaOutcome = await watcher.poll();
    expect(deltaOutcome).toEqual({ polled: true, delivered: 1, status: 200 });
    expect(shownPills).toEqual(["25 USDC received on Base"]);
    expect(pill.isShowing()).toBe(true);
    expect([...timers.values()][0]?.ms).toBe(5000);

    // 5s timer closes the live delta pill cleanly.
    const firstTimer = [...timers.entries()][0]!;
    timers.delete(firstTimer[0]);
    firstTimer[1].fn();
    expect(hiddenPills).toBe(1);
    expect(pill.isShowing()).toBe(false);

    // Updating a coalesced row in place makes the same id a genuinely new occurrence. The
    // cursor tuple must return it again, while exact replays of the old occurrence stay deduped.
    const deltaRow = storedRows.find((row) => row.id === "22222222-2222-4222-8222-222222222222");
    expect(deltaRow).toBeTruthy();
    if (deltaRow) {
      deltaRow.body = "Received 30.00 USDC on Base Sepolia.";
      deltaRow.metadata = { ...deltaRow.metadata, amountUsdc: "30.00" };
      deltaRow.createdAt = new Date(Date.now() + 2_000);
    }
    clock += 20_000;
    const refreshedOccurrence = await watcher.poll();
    expect(refreshedOccurrence).toEqual({ polled: true, delivered: 1, status: 200 });
    expect(shownPills).toEqual(["25 USDC received on Base", "30 USDC received on Base"]);
    const refreshedTimer = [...timers.entries()].at(-1)!;
    timers.delete(refreshedTimer[0]);
    refreshedTimer[1].fn();
    expect(hiddenPills).toBe(2);
    expect(pill.isShowing()).toBe(false);

    // 4. Missing session cookie returns real 401 -> 30s in-memory backoff -> resetBackoff recovers cleanly.
    sendCookie = false;
    clock += 20_000;
    const unauth = await watcher.poll();
    expect(unauth).toEqual({ polled: true, delivered: 0, reason: "unauthorized", status: 401 });
    expect(watcherState.authBackoffUntil).toBe(0);
    expect((await watcher.poll()).reason).toBe("auth_backoff");

    sendCookie = true;
    clock += ORB_AUTH_BACKOFF_MS;
    const recovered = await watcher.poll();
    expect(recovered).toEqual({ polled: true, delivered: 0, status: 200 });
    expect((await watcher.poll()).status).toBe(304);
  });

  it("lets MV3 extension call decline/end posts through the proxy while website posts stay blocked", async () => {
    const callId = "33333333-3333-4333-8333-333333333333";
    for (const action of ["decline", "end"] as const) {
      const extensionRes = await fetch(`${baseUrl}/api/chat/calls/${callId}/${action}`, {
        method: "POST",
        headers: {
          Origin: "chrome-extension://apebmljnjgpppiaojmdmehdhpdknngji",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
        },
      });
      // The fixture server has no call route; 404 proves the proxy did not stop the extension post.
      expect(extensionRes.status).toBe(404);

      const websiteRes = await fetch(`${baseUrl}/api/chat/calls/${callId}/${action}`, {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
        },
      });
      expect(websiteRes.status).toBe(403);
    }
  });
});
