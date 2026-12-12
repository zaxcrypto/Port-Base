import { describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", () => ({ db: () => { throw new Error("db must not be touched"); } }));

import { CDP_SPONSORED_RESERVATION, isCdpSponsoredReservation, isCdpSponsoredSend } from "./cdp-sponsored-send";
import { consumeRelayerGas, releaseRelayerGas, reserveRelayerGas } from "./relayer-engine";

const untouchable = new Proxy({}, { get: () => { throw new Error("database must not be touched"); } }) as never;

describe("Base mainnet CDP-sponsored sends bypass the relayer wallet", () => {
  it("applies only to Base on mainnet", () => {
    expect(isCdpSponsoredSend("mainnet", "base")).toBe(true);
    expect(isCdpSponsoredSend("testnet", "base")).toBe(false);
    expect(isCdpSponsoredSend("mainnet", "arbitrum")).toBe(false);
    expect(isCdpSponsoredReservation("mainnet", "base", "crypto_send")).toBe(true);
    expect(isCdpSponsoredReservation("mainnet", "base", "fazer_send")).toBe(true);
    expect(isCdpSponsoredReservation("mainnet", "base", "bridge_burn")).toBe(false);
    expect(isCdpSponsoredReservation("testnet", "base", "crypto_send")).toBe(false);
  });

  it("reserves without a database or relayer health check, and consume/release are no-ops", async () => {
    const res = await reserveRelayerGas(
      { chainId: "base", userId: "u", kind: "crypto_send", idempotencyKey: "k", reservedWei: 1n, networkMode: "mainnet" },
      untouchable,
    );
    expect(res).toEqual({ ok: true, reservationId: CDP_SPONSORED_RESERVATION });
    await expect(consumeRelayerGas(CDP_SPONSORED_RESERVATION, { actualWei: 1n }, untouchable)).resolves.toBeUndefined();
    await expect(releaseRelayerGas(CDP_SPONSORED_RESERVATION, untouchable)).resolves.toBeUndefined();
  });

  it("still enforces non-positive reservations", async () => {
    const res = await reserveRelayerGas(
      { chainId: "base", userId: "u", kind: "crypto_send", idempotencyKey: "k", reservedWei: 0n, networkMode: "mainnet" },
      untouchable,
    );
    expect(res.ok).toBe(false);
  });
});
