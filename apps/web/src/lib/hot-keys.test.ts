import { describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

// A throwaway test key (not a real secret).
const KEY = `0x${"11".repeat(32)}`;
const KEY2 = `0x${"22".repeat(32)}`;
const ADDR = privateKeyToAccount(KEY as `0x${string}`).address;
const ADDR2 = privateKeyToAccount(KEY2 as `0x${string}`).address;

function mainnetEnv(extra: Record<string, string> = {}) {
  return {
    ESCROW_LIVE_ADDRESS: "0x00000000000000000000000000000000000000aa",
    ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY: KEY,
    ESCROW_LIVE_DEPLOY_BLOCK: "100",
    ...extra,
  };
}

async function fresh() {
  vi.resetModules();
  const mod = await import("./hot-keys");
  return mod;
}

describe("parseHexPrivateKey", () => {
  it("accepts with and without 0x and rejects bad input without echoing it", async () => {
    const { parseHexPrivateKey } = await fresh();
    expect(parseHexPrivateKey(KEY, "K")).toBe(KEY);
    expect(parseHexPrivateKey(` ${KEY.slice(2)} `, "K")).toBe(KEY);
    for (const bad of [undefined, "", "0x1234", "zz" + KEY.slice(2), KEY + "ff"]) {
      try {
        parseHexPrivateKey(bad as string | undefined, "MY_SECRET_VAR");
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).toBe("MY_SECRET_VAR is not a valid 32-byte hex private key");
        if (bad) expect((e as Error).message).not.toContain(bad.slice(0, 8));
      }
    }
  });
});

describe("claimSignerAccount", () => {
  it("uses the env key and honors the address pin", async () => {
    const { claimSignerAccount, registerClaimSignerProvider } = await fresh();
    registerClaimSignerProvider(null);
    const account = await claimSignerAccount("mainnet", mainnetEnv({ ESCROW_LIVE_CLAIM_SIGNER_ADDRESS: ADDR }));
    expect(account.address).toBe(ADDR);
    await expect(claimSignerAccount("mainnet", mainnetEnv({ ESCROW_LIVE_CLAIM_SIGNER_ADDRESS: ADDR.toUpperCase() }))).resolves.toBeTruthy();
  });

  it("fails closed when the derived signer does not match the pin", async () => {
    const { claimSignerAccount, registerClaimSignerProvider } = await fresh();
    registerClaimSignerProvider(null);
    await expect(
      claimSignerAccount("mainnet", mainnetEnv({ ESCROW_LIVE_CLAIM_SIGNER_ADDRESS: ADDR2 })),
    ).rejects.toThrow(/claim signer does not match the pinned ESCROW_LIVE_CLAIM_SIGNER_ADDRESS/);
  });

  it("works unpinned and uses a registered provider when present", async () => {
    const { claimSignerAccount, registerClaimSignerProvider } = await fresh();
    registerClaimSignerProvider(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const account = await claimSignerAccount("mainnet", mainnetEnv());
    expect(account.address).toBe(ADDR);
    // Warn once per process about the unpinned mainnet signer.
    const pinned = await claimSignerAccount("mainnet", mainnetEnv());
    expect(pinned).toBe(account);
    const warnings = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("not pinned"));
    expect(warnings.length).toBe(1);
    warn.mockRestore();

    registerClaimSignerProvider((mode) => privateKeyToAccount((mode === "mainnet" ? KEY2 : KEY) as `0x${string}`));
    const viaProvider = await claimSignerAccount("mainnet", {});
    expect(viaProvider.address).toBe(ADDR2);
    registerClaimSignerProvider(null);
  });
});

describe("auditHotKeys", () => {
  it("flags shared keys and the extension wildcard", async () => {
    const { auditHotKeys } = await fresh();
    const env = mainnetEnv({ RELAYER_PRIVATE_KEY: KEY.slice(2), ALLOWED_EXTENSION_IDS: "*" });
    const audit = auditHotKeys(env);
    expect(audit.ok).toBe(false);
    expect(audit.findings.join(" ")).toContain("RELAYER_PRIVATE_KEY");
    expect(audit.findings.join(" ")).toContain("wildcard");
    for (const f of audit.findings) {
      expect(f).not.toContain(KEY.slice(0, 12));
      expect(f).not.toContain(ADDR);
    }
  });

  it("flags mainnet/testnet claim signer sharing and stays quiet on clean config", async () => {
    const { auditHotKeys } = await fresh();
    const audit = auditHotKeys(mainnetEnv({ ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY: KEY }));
    expect(audit.ok).toBe(false);
    expect(audit.findings[0]).toContain("testnet claim signers share a key");
    const clean = auditHotKeys(mainnetEnv({ RELAYER_PRIVATE_KEY: KEY2, ESCROW_TESTNET_CLAIM_SIGNER_PRIVATE_KEY: KEY2 }));
    expect(clean.ok).toBe(true);
  });
});

describe("hotKeyAlerts", () => {
  it("returns nothing for testnet and nothing when thresholds are unset", async () => {
    const { hotKeyAlerts } = await fresh();
    expect(await hotKeyAlerts({} as never, "testnet", { env: { ALLOWED_EXTENSION_IDS: "x" } })).toEqual([]);
    expect(
      await hotKeyAlerts({} as never, "mainnet", {
        env: { ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY: KEY, ESCROW_LIVE_ADDRESS: "0x00000000000000000000000000000000000000aa", ESCROW_LIVE_DEPLOY_BLOCK: "1" },
      }),
    ).toEqual([]);
  });

  it("triggers balance and volume alerts from injected readers", async () => {
    const { hotKeyAlerts } = await fresh();
    const env = { RELAYER_MIN_BALANCE_WEI: "100", RELAYER_MAX_BALANCE_WEI: "500", CLAIM_VOLUME_ALERT_PER_HOUR: "3" };
    const low = await hotKeyAlerts({} as never, "mainnet", { env, relayerBalanceWei: async () => 50n, claimsLastHour: async () => 0 });
    expect(low.map((a) => a.key)).toEqual(["relayer-balance-low"]);
    const high = await hotKeyAlerts({} as never, "mainnet", { env, relayerBalanceWei: async () => 700n, claimsLastHour: async () => 9 });
    expect(high.map((a) => a.key)).toEqual(["relayer-balance-high", "claim-volume"]);
    for (const a of [...low, ...high]) expect(a.text).not.toMatch(/0x[0-9a-f]{10,}/);
  });
});
