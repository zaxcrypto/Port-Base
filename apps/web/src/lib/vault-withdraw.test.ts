import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bufferedVaultCallGasLimit,
  capSameTokenGasFeeUnits,
  resolveWithdrawalExecution,
  VAULT_CALL_MAX_GAS_LIMIT,
  VAULT_CALL_MIN_GAS_LIMIT,
} from "./vault-withdraw";

const SRC = join(__dirname, "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("bufferedVaultCallGasLimit", () => {
  it("adds 35% + 60k so the bundler estimate is never the ceiling", () => {
    // The real failed mainnet op: estimate 420,792 stranded at 580,531 actual gas; the
    // retry that succeeded at 428,984 must sit well under the buffered limit.
    expect(bufferedVaultCallGasLimit(420_792n)).toBe(628_069n);
    expect(bufferedVaultCallGasLimit(420_792n)).toBeGreaterThan(582_981n);
  });

  it("clamps to the floor and the ceiling", () => {
    expect(bufferedVaultCallGasLimit(1_000n)).toBe(VAULT_CALL_MIN_GAS_LIMIT);
    expect(bufferedVaultCallGasLimit(10_000_000n)).toBe(VAULT_CALL_MAX_GAS_LIMIT);
  });

  it("floors non-positive estimates", () => {
    expect(bufferedVaultCallGasLimit(0n)).toBe(VAULT_CALL_MIN_GAS_LIMIT);
    expect(bufferedVaultCallGasLimit(-50n)).toBe(VAULT_CALL_MIN_GAS_LIMIT);
  });
});

describe("resolveWithdrawalExecution", () => {
  const shares = 89_008_267_694_454_599n;
  const maxWithdrawUnits = 100_000n;

  it("always redeems every share for a full exit", () => {
    for (const requestedUnits of [null, 50_000n, 0n]) {
      const plan = resolveWithdrawalExecution({ requestedUnits, isFull: true, shares, maxWithdrawUnits });
      expect(plan).toEqual({ kind: "redeem", shares, expectedAssetsUnits: maxWithdrawUnits });
    }
  });

  it("upgrades a manual near-full amount to redeem so share rounding cannot revert", () => {
    // User types the rounded display amount 0.10 against a 0.099999/0.10/0.100005 position:
    // withdraw(assets) would round shares up and revert ExceededMaxWithdraw.
    for (const max of [99_999n, 100_000n, 100_005n]) {
      const plan = resolveWithdrawalExecution({ requestedUnits: 100_000n, isFull: false, shares, maxWithdrawUnits: max });
      expect(plan, `max=${max}`).toEqual({ kind: "redeem", shares, expectedAssetsUnits: max });
    }
  });

  it("keeps a real partial withdrawal as withdraw(assets)", () => {
    const plan = resolveWithdrawalExecution({ requestedUnits: 50_000n, isFull: false, shares, maxWithdrawUnits });
    expect(plan).toEqual({ kind: "withdraw", assetsUnits: 50_000n, expectedAssetsUnits: 50_000n });
  });

  it("rejects amounts beyond the position plus dust", () => {
    const plan = resolveWithdrawalExecution({ requestedUnits: 150_000n, isFull: false, shares, maxWithdrawUnits });
    expect(plan).toEqual({ kind: "exceeds_position", maxWithdrawUnits });
  });

  it("rejects zero/negative amounts and empty positions", () => {
    expect(resolveWithdrawalExecution({ requestedUnits: 0n, isFull: false, shares, maxWithdrawUnits }).kind).toBe("invalid");
    expect(resolveWithdrawalExecution({ requestedUnits: 10n, isFull: false, shares: 0n, maxWithdrawUnits }).kind).toBe("empty");
    expect(resolveWithdrawalExecution({ requestedUnits: null, isFull: true, shares: 0n, maxWithdrawUnits }).kind).toBe("empty");
  });
});

describe("capSameTokenGasFeeUnits", () => {
  it("caps the fee at available headroom", () => {
    expect(capSameTokenGasFeeUnits(20_000n, 10_000n)).toBe(10_000n);
    expect(capSameTokenGasFeeUnits(5_000n, 10_000n)).toBe(5_000n);
  });

  it("returns zero when there is no headroom or no fee", () => {
    expect(capSameTokenGasFeeUnits(10_000n, 0n)).toBe(0n);
    expect(capSameTokenGasFeeUnits(0n, 10_000n)).toBe(0n);
    expect(capSameTokenGasFeeUnits(10_000n, -5n)).toBe(0n);
  });
});

describe("withdrawal route wiring", () => {
  const route = read("app/api/vaults/action/route.ts");

  it("pins buffered gas on the vault call and the fixed cap on fee calls", () => {
    for (const token of ["bufferedVaultCallGasLimit", "ERC20_TRANSFER_OVERRIDE_GAS_LIMIT", "resolveWithdrawalExecution", "capSameTokenGasFeeUnits", "overrideGasLimit"]) {
      expect(route, `route must use ${token}`).toContain(token);
    }
    // maxWithdraw must be read so near-full manual amounts can upgrade to redeem.
    expect(route).toContain('"maxWithdraw"');
    // Exactly one withdraw notification - the old code emitted it twice.
    const withdrawEmits = route.match(/emitVaultActionNotification\(userId, "withdraw"/g) ?? [];
    expect(withdrawEmits.length).toBe(1);
    const depositEmits = route.match(/emitVaultActionNotification\(userId, "deposit"/g) ?? [];
    expect(depositEmits.length).toBe(1);
  });

  it("the live withdrawal drawer resets cleanly on failure and offers a retry", () => {
    const drawer = read("features/vaults/components/vault-withdraw-drawer-live.tsx");
    expect(drawer).toContain("clearFlowState(scopedFlowKey(FLOW_KEYS.vault))");
    expect(drawer).toContain("Retry Withdrawal");
    // No timers or auto-retry loops may be introduced on the error path.
    expect(drawer).not.toContain("setInterval");
    expect(drawer).not.toContain("setTimeout");
  });
});
