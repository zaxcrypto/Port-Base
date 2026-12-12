import { describe, expect, it } from "vitest";
import { canAutoReadVaults, createVaultReadGate, isVaultReadRefusal, VAULT_READ_BLOCK_MS } from "./vault-read-gate";
import { listenReconnectDelayMs } from "./pg-listen";

describe("isVaultReadRefusal", () => {
  it("blocks exactly the statuses a retry cannot fix", () => {
    for (const status of [401, 403, 423, 429]) {
      expect(isVaultReadRefusal(status), `${status}`).toBe(true);
    }
    for (const status of [0, 200, 204, 400, 404, 408, 500, 502, 503, 504]) {
      expect(isVaultReadRefusal(status), `${status}`).toBe(false);
    }
  });
});

describe("createVaultReadGate", () => {
  const gateWithClock = () => {
    let t = 1_000_000;
    const gate = createVaultReadGate(() => t);
    return { gate, advance: (ms: number) => (t += ms) };
  };

  it("blocks background reads for exactly 60s after a refusal", () => {
    const { gate, advance } = gateWithClock();
    expect(gate.blocked()).toBe(false);
    for (const status of [401, 403, 423, 429]) {
      gate.reset();
      gate.note(status);
      expect(gate.blocked(), `${status}`).toBe(true);
      advance(VAULT_READ_BLOCK_MS - 1);
      expect(gate.blocked(), `${status} before deadline`).toBe(true);
      advance(1);
      expect(gate.blocked(), `${status} at deadline`).toBe(false);
    }
  });

  it("does not block on success, server errors, or network failure", () => {
    const { gate } = gateWithClock();
    for (const status of [200, 204, 500, 502, 503, 0]) {
      gate.note(status);
      expect(gate.blocked(), `${status}`).toBe(false);
    }
  });

  it("reset lifts the block immediately", () => {
    const { gate } = gateWithClock();
    gate.note(401);
    expect(gate.blocked()).toBe(true);
    gate.reset();
    expect(gate.blocked()).toBe(false);
  });
});

describe("canAutoReadVaults", () => {
  it("requires mainnet, a signed-in user and a /vaults route, and never reads on landing demos", () => {
    const signedIn = { isMainnet: true, userId: "user-1", appLockBlocked: false };
    // Auto reads fire only while the user is actually on /vaults (onVaultsRoute comes from the pathname prefix).
    expect(canAutoReadVaults({ ...signedIn, pathname: "/vaults", onVaultsRoute: true })).toBe(true);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/vaults/abc", onVaultsRoute: true })).toBe(true);

    // Every non-vault route stays silent even when signed in on mainnet.
    expect(canAutoReadVaults({ ...signedIn, pathname: "/wallet", onVaultsRoute: false })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/send", onVaultsRoute: false })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/claim", onVaultsRoute: false })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/", onVaultsRoute: false })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: null, onVaultsRoute: false })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/demographics", onVaultsRoute: false })).toBe(false);

    expect(canAutoReadVaults({ isMainnet: false, userId: "user-1", pathname: "/vaults", appLockBlocked: false, onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ isMainnet: true, userId: null, pathname: "/vaults", appLockBlocked: false, onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ isMainnet: false, userId: null, pathname: "/vaults", appLockBlocked: false, onVaultsRoute: true })).toBe(false);

    expect(canAutoReadVaults({ ...signedIn, pathname: "/demo/send", onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/demo/wallet", onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/demo/", onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ ...signedIn, pathname: "/demo/vaults", onVaultsRoute: true })).toBe(false);
  });

  it("never auto-reads while the shared App Lock state is blocked, for every other input", () => {
    const base = { appLockBlocked: true };
    expect(canAutoReadVaults({ ...base, isMainnet: true, userId: "user-1", pathname: "/vaults", onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ ...base, isMainnet: true, userId: "user-1", pathname: null, onVaultsRoute: false })).toBe(false);
    expect(canAutoReadVaults({ ...base, isMainnet: true, userId: "user-1", pathname: "/demographics", onVaultsRoute: false })).toBe(false);
    expect(canAutoReadVaults({ ...base, isMainnet: false, userId: "user-1", pathname: "/vaults", onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ ...base, isMainnet: true, userId: null, pathname: "/vaults", onVaultsRoute: true })).toBe(false);
    expect(canAutoReadVaults({ ...base, isMainnet: true, userId: "user-1", pathname: "/demo/send", onVaultsRoute: false })).toBe(false);
  });
});

describe("listenReconnectDelayMs", () => {
  it("grows 3s, 6s, 12s ... and caps at 60s before jitter", () => {
    const mid = () => 0.5;
    expect(listenReconnectDelayMs(0, mid)).toBe(3_000);
    expect(listenReconnectDelayMs(1, mid)).toBe(3_000);
    expect(listenReconnectDelayMs(2, mid)).toBe(6_000);
    expect(listenReconnectDelayMs(3, mid)).toBe(12_000);
    expect(listenReconnectDelayMs(4, mid)).toBe(24_000);
    expect(listenReconnectDelayMs(5, mid)).toBe(48_000);
    expect(listenReconnectDelayMs(6, mid)).toBe(60_000);
    expect(listenReconnectDelayMs(12, mid)).toBe(60_000);
  });

  it("applies jitter inside [0.8x, 1.2x] of the base delay", () => {
    expect(listenReconnectDelayMs(2, () => 0)).toBe(4_800);
    expect(listenReconnectDelayMs(2, () => 1)).toBe(7_200);
    expect(listenReconnectDelayMs(6, () => 0)).toBe(48_000);
    expect(listenReconnectDelayMs(6, () => 1)).toBe(60_000 + 12_000);
  });
});
