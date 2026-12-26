import { beforeEach, expect, it, vi } from "vitest";
import { pendingFingerprint } from "@/lib/submission";
import { POST } from "./route";

const gate = vi.hoisted(() => ({
  rows: vi.fn(), release: vi.fn(), lookup: vi.fn(), lock: vi.fn(), update: vi.fn(), won: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "sender" }) }));
vi.mock("@/lib/rate-limit", () => ({ limitRequest: async () => null }));
vi.mock("@/lib/app-lock", () => ({ requireAppLockReadAccess: gate.lock }));
vi.mock("@/lib/cdp", () => ({ lookupBaseOperation: gate.lookup }));
vi.mock("@/lib/outbound-spend", () => ({ releaseReservedSpend: gate.release }));
vi.mock("@/db/client", () => ({ ensureDbWarm: async () => {}, db: () => ({
  select: () => ({ from: () => ({ where: () => ({ limit: gate.rows }) }) }),
  transaction: (run: (tx: unknown) => Promise<void>) => run({ update: () => ({ set: gate.update }) }),
}) }));

const hash = `0x${"ab".repeat(32)}`;
const tx = `0x${"cd".repeat(32)}`;
function check(mode = "mainnet") {
  return POST(new Request("https://localhost/api/mainnet/confirmation", {
    method: "POST", headers: { "x-fazer-network-mode": mode },
    body: JSON.stringify({ kind: "swap", idempotencyKey: "933972b9-2e4c-40ad-8d69-a34911c5c606" }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.lock.mockResolvedValue(null);
  gate.rows.mockResolvedValue([{ status: "pending", id: "gate", txHash: hash,
    requestFingerprint: pendingFingerprint("swap:A:B:5:gate", "swap", { reserved: true, dayUtc: "2026-12-25" }, 5n),
  }]);
  gate.update.mockReturnValue({ where: () => ({ returning: gate.won }) });
  gate.won.mockResolvedValue([{ id: "gate" }]);
});

it("refuses a locked session or wrong network before reading the operation", async () => {
  gate.lock.mockResolvedValueOnce(new Response(null, { status: 423 }));
  expect((await check()).status).toBe(423);
  expect((await check("testnet")).status).toBe(400);
  expect(gate.rows).not.toHaveBeenCalled();
});

it("retains the gate until the matching receipt is complete", async () => {
  gate.lookup.mockResolvedValueOnce({ network: "base", userOpHash: hash, status: "pending" });
  expect((await check()).status).toBe(202);
  expect(gate.update).not.toHaveBeenCalled();
  gate.lookup.mockResolvedValueOnce({ network: "base", userOpHash: hash, status: "complete", transactionHash: tx });
  expect(await (await check()).json()).toEqual({ status: "confirmed" });
  expect(gate.lookup).toHaveBeenCalledWith("sender", hash);
  expect(gate.update).toHaveBeenCalledWith(expect.objectContaining({ status: "completed", txHash: tx, requestFingerprint: "swap:A:B:5:gate" }));
  expect(gate.release).not.toHaveBeenCalled();
});

it("releases only the original reserved amount once when concurrent checks observe failure", async () => {
  gate.lookup.mockResolvedValue({ network: "base", userOpHash: hash, status: "failed" });
  gate.won.mockResolvedValueOnce([{ id: "gate" }]).mockResolvedValueOnce([]);
  await Promise.all([check(), check()]);
  expect(gate.release).toHaveBeenCalledExactlyOnceWith(expect.anything(), "sender", 5n, "2026-12-25", "mainnet");
});
