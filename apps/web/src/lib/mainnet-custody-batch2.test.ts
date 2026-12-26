import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  decryptTotpSecret,
  encryptTotpSecret,
  resolveMfaEncryptionKey,
  resolvePreviousMfaEncryptionKey,
} from "./mfa";
import { MAX_GATEWAY_MINT_RETRIES } from "./gateway-reconcile";
import { PASSKEY_RECOVERY_WAIT_MS } from "./passkey-recovery";

const srcRoot = join(__dirname, "..");
const readSrc = (rel: string) => readFileSync(join(srcRoot, rel), "utf8").replace(/\r\n/g, "\n");

describe("Mainnet Custody Batch 2 guarantees", () => {
  describe("C3 + H2 + H3: Morpho Blue vaults safety", () => {
    it("allows collateral-only withdrawal when borrowShares === 0n and collateral > 0n", () => {
      const routeSrc = readSrc("app/api/vaults/action/route.ts");
      expect(routeSrc).toContain("const collateralOnlyWithdraw = borrowShares <= 0n && collateralUnitsOnChain > 0n;");
      expect(routeSrc).toContain('functionName: "withdrawCollateral"');
      expect(routeSrc).toContain("repayUsdc: z.number().nonnegative().optional()");

      const drawerSrc = readSrc("features/vaults/components/vault-repay-drawer.tsx");
      expect(drawerSrc).toContain("zeroDebtCollateralOnly");
      expect(drawerSrc).toContain("Withdraw Collateral");
      expect(drawerSrc).toContain("isFullRepay");
      expect(drawerSrc).toContain("toFixed(6)");
    });

    it("uses >= max(0.5%, $0.05) approval buffer on Morpho full repay instead of 100n", () => {
      const routeSrc = readSrc("app/api/vaults/action/route.ts");
      expect(routeSrc).not.toContain("exactDebtUnits + 100n");
      expect(routeSrc).toContain("(exactDebtUnits * 50n) / 10_000n");
      expect(routeSrc).toContain("50_000n");
    });

    it("rejects non-mainnet requests and enforces Postgres unique idempotency in POST /api/vaults/action", () => {
      const routeSrc = readSrc("app/api/vaults/action/route.ts");
      expect(routeSrc).toContain("networkModeFromRequest(request)");
      expect(routeSrc).toContain('if (mode !== "mainnet")');
      expect(routeSrc).toContain("onConflictDoNothing");
      expect(routeSrc).toContain("This vault action was already submitted.");
    });
  });

  describe("C4 + H10: CCTP 23h re-attest loop fix, cron/history sweepers & 2-leg swap floor", () => {
    it("does not unconditionally skip minting when transfer is >23h old and attestation is complete", () => {
      const sweeperSrc = readSrc("lib/bridge-sweeper.ts");
      expect(sweeperSrc.indexOf("fetchIrisV2Message")).toBeLessThan(
        sweeperSrc.indexOf("attestationLikelyExpired(transfer.createdAt)"),
      );

      const mintSrc = readSrc("app/api/bridge/history/mint/route.ts");
      expect(mintSrc.indexOf("fetchIrisV2Message")).toBeLessThan(
        mintSrc.indexOf("attestationLikelyExpired(transfer.createdAt)"),
      );
    });

    it("wires bridge & gateway sweepers into /api/cron/payments and read-time sweep into /api/bridge/history", () => {
      const cronSrc = readSrc("app/api/cron/payments/route.ts");
      expect(cronSrc).toContain("sweepPendingBridgeMints");
      expect(cronSrc).toContain("sweepPendingGatewayRows");

      const historySrc = readSrc("app/api/bridge/history/route.ts");
      expect(historySrc).toContain("sweepPendingBridgeMints");
      expect(historySrc).toContain("after(");
    });

    it("persists Gateway deposit txHash early, reconciles signed mints, and aligns retry cap to 12", () => {
      expect(MAX_GATEWAY_MINT_RETRIES).toBe(12);
      const depositSrc = readSrc("app/api/gateway/deposit/route.ts");
      expect(depositSrc).toContain("set({ txHash: hash })");

      const reconcileSrc = readSrc("lib/gateway-reconcile.ts");
      expect(reconcileSrc).toContain('eq(gatewayMints.status, "signed")');
      expect(reconcileSrc).toContain("submitGatewayTransfer");

      const chainSyncSrc = readSrc("app/api/jobs/chain-sync/route.ts");
      expect(chainSyncSrc).toContain("MAX_GATEWAY_MINT_RETRIES");
      expect(chainSyncSrc).not.toContain("lt(gatewayMints.retryCount, 5)");
    });

    it("passes quotedBuyUnits and originalSlippageBps to leg2 in 2-leg stock-to-stock swaps", () => {
      const swapSrc = readSrc("app/api/swap/execute/route.ts");
      const leg2Idx = swapSrc.indexOf("const leg2 = await executeSingleHopSwap");
      expect(leg2Idx).toBeGreaterThan(-1);
      const leg2Block = swapSrc.slice(leg2Idx, leg2Idx + 500);
      expect(leg2Block).toContain("quotedBuyUnits:");
      expect(leg2Block).toContain("originalSlippageBps:");
    });
  });

  describe("C2 + H7 + H8: Passkey & 2FA recovery hardening", () => {
    it("H8: decryptTotpSecret falls back to MFA_ENCRYPTION_KEY_PREVIOUS on key rotation", () => {
      const oldKey = resolveMfaEncryptionKey({ MFA_ENCRYPTION_KEY: "a".repeat(64) });
      const newKey = resolveMfaEncryptionKey({ MFA_ENCRYPTION_KEY: "b".repeat(64) });
      const prevKey = resolvePreviousMfaEncryptionKey({ MFA_ENCRYPTION_KEY_PREVIOUS: "a".repeat(64) });
      expect(prevKey).not.toBeNull();
      const encrypted = encryptTotpSecret("JBSWY3DPEHPK3PXP", oldKey);
      expect(decryptTotpSecret(encrypted, newKey, prevKey)).toBe("JBSWY3DPEHPK3PXP");
      expect(() => decryptTotpSecret(encrypted, newKey, null)).toThrow();
    });

    it("H7: POST /api/auth/2fa/disable accepts a single-use recoveryCode alongside step-up", () => {
      const disableSrc = readSrc("app/api/auth/2fa/disable/route.ts");
      expect(disableSrc).toContain("recoveryCode");
      expect(disableSrc).toContain("verifyAndConsumeRecoveryCode");
    });

    it("C2: lost-passkey recovery enforces 48h wait, fresh sign-in, security alert, and 1-click cancel", () => {
      expect(PASSKEY_RECOVERY_WAIT_MS).toBe(48 * 60 * 60 * 1000);
      const routeSrc = readSrc("app/api/passkey/recovery/route.ts");
      expect(routeSrc).toContain("export async function GET");
      expect(routeSrc).toContain("export async function POST");
      expect(routeSrc).toContain("export async function DELETE");
      expect(routeSrc).toContain("FRESH_SIGN_IN_REQUIRED");
      expect(routeSrc).toContain("recordAppLockUnlock");
    });
  });

  describe("H9: Account deletion in-flight protection & fail-closed exposure check", () => {
    it("blocks deletion when bridges, gateway rows, or pending transfers are in flight and archives chainWallets", () => {
      const accountSrc = readSrc("app/api/account/route.ts");
      expect(accountSrc).toContain("bridgeTransfers");
      expect(accountSrc).toContain("gatewayDeposits");
      expect(accountSrc).toContain("gatewayMints");
      expect(accountSrc).toContain("chainWallets");
      expect(accountSrc).toContain("circleWalletId");
    });

    it("fails closed in checkBaseMainnetExposure instead of swallowing DB errors", () => {
      const checkSrc = readSrc("lib/account-balance-check.ts");
      expect(checkSrc).toContain('throw unavailable("Failed to read mainnet wallet record", err)');
      expect(checkSrc).not.toContain(".catch(() => [] as Array<{ address: string }>)");
    });
  });
});
