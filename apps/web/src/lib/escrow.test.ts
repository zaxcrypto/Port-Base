import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { hashTypedData, recoverTypedDataAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ARC_TESTNET_MULTI_ESCROW_ADDRESS, claimDomain, claimTypes, escrowAbi, isMultiEscrow, recipientKey, refundDelaySeconds, signClaim } from "./escrow";

// Same vectors as test_vectors_matchOffchainEncoding in contracts/test/DotsPayEscrow.t.sol.
const SALT = `0x${"11".repeat(32)}` as Hex;
const RECIPIENT = "0xc54af165e0824f88b97943efd4de0235bebc2aa146daec869b6733b5bb076052";
const FARCASTER_RECIPIENT = "0x068e3ff0dc84cbeaed6d7e74e5eeda059ff84182040c9fafd347069dbd263195";
const GITHUB_RECIPIENT = "0xa9b012765f38c3ce34f16fcfbab8669d32f83f7e7a6d414a34c201f3d3660f88";
const DISCORD_RECIPIENT = "0xf27ddd7f97c3429e98bd888b8043950b012d3e656183f6f48ed2e263bfb80766";
const TELEGRAM_RECIPIENT = "0x64e93445b4ad70701e665f6acc1c6e21ac8618baca541a92a2e66f31c1274ff9";
const GOOGLE_RECIPIENT = "0x053a68a2e02e5149568590ad8aa2f918491ee3b9ee2c84119e4cf42867781fac";
const ESCROW = "0x000000000000000000000000000000000000D075";
const TO = "0x0000000000000000000000000000000000000B0b";
const FOUNDRY_CHAIN_ID = 31337;

describe("recipientKey", () => {
  it("matches the contract-side encoding, for X as before other platforms, a FID and a GitHub user ID", () => {
    expect(recipientKey("x", "12345", SALT)).toBe(RECIPIENT);
    expect(recipientKey("farcaster", "12345", SALT)).toBe(FARCASTER_RECIPIENT);
    expect(recipientKey("github", "12345", SALT)).toBe(GITHUB_RECIPIENT);
    expect(recipientKey("discord", "12345", SALT)).toBe(DISCORD_RECIPIENT);
    expect(recipientKey("telegram", "12345", SALT)).toBe(TELEGRAM_RECIPIENT);
    expect(recipientKey("google", "12345", SALT)).toBe(GOOGLE_RECIPIENT);
    // Discord user IDs run to 19 digits, which still fit in 64 bits.
    expect(() => recipientKey("discord", "1999999999999999999", SALT)).not.toThrow();
  });

  it("keeps an X user ID and the same number as a FID apart", () => {
    expect(recipientKey("x", "12345", SALT)).not.toBe(recipientKey("farcaster", "12345", SALT));
  });

  it("changes with the salt, so deposits stay unlinkable", () => {
    expect(recipientKey("x", "12345", `0x${"22".repeat(32)}`)).not.toBe(RECIPIENT);
  });

  it("rejects handles and malformed IDs", () => {
    expect(() => recipientKey("x", "elonmusk", SALT)).toThrow();
    expect(() => recipientKey("farcaster", "12345678901234567890", SALT)).toThrow();
  });
});

describe("claim signature", () => {
  const message = { depositId: 7n, recipient: RECIPIENT, to: TO, deadline: 1_800_000_000n } as const;

  it("hashes to the digest the contract computes", () => {
    const digest = hashTypedData({
      domain: claimDomain(ESCROW, FOUNDRY_CHAIN_ID),
      types: claimTypes,
      primaryType: "Claim",
      message,
    });
    expect(digest).toBe("0x64ba18d3749f8ab663769361d2d0c658cf1eac16c58ddd4edccc09e7ad5a7a32");
  });

  it("recovers to the signer", async () => {
    const signer = privateKeyToAccount(`0x${"ab".repeat(32)}`);
    const signature = await signClaim(signer, ESCROW, message);
    const recovered = await recoverTypedDataAddress({
      domain: claimDomain(ESCROW),
      types: claimTypes,
      primaryType: "Claim",
      message,
      signature,
    });
    expect(recovered).toBe(signer.address);
  });
});

describe("escrowAbi", () => {
  // Reads the Solidity source so a contract change that is not mirrored here fails the web tests.
  // The shared ABI serves both escrows: each entry must match the contract that declares it
  // (DotsPayEscrow, or FazerMultiEscrow for V2-only views like heldTotal).
  const contracts = [
    "../../../../contracts/src/DotsPayEscrow.sol",
    "../../../../contracts/src/FazerMultiEscrow.sol",
  ].map((p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8").replace(/\s+/g, " "));
  const solidityParams = (name: string, kind: "function" | "event") => {
    for (const source of contracts) {
      const m = source.match(new RegExp(`${kind} ${name}\\(([^)]*)\\)`));
      if (m) return m[1].split(",").map((p) => p.trim().split(" ")[0]).filter(Boolean);
      // A public mapping's getter takes its key type (FazerMultiEscrow's heldTotal is one).
      const pub = kind === "function" ? source.match(new RegExp(`mapping\\((\\w+)[^)]*\\)\\s+public ${name}\\b`)) : null;
      if (pub) return [pub[1]];
    }
    throw new Error(`${kind} ${name} not found in either escrow contract`);
  };

  it("matches every function's parameter types in the escrow contracts", () => {
    for (const item of escrowAbi) {
      if (item.type !== "function") continue;
      expect(item.inputs.map((i) => i.type), item.name).toEqual(solidityParams(item.name, "function"));
    }
  });

  it("matches every event's parameter types", () => {
    for (const item of escrowAbi) {
      if (item.type !== "event") continue;
      expect(item.inputs.map((i) => i.type), item.name).toEqual(solidityParams(item.name, "event"));
    }
  });

  it("reads the deposit struct with the fee in the contract's field order", () => {
    const getDeposit = escrowAbi.find((i) => i.type === "function" && i.name === "getDeposit");
    const fields = getDeposit && "outputs" in getDeposit ? (getDeposit.outputs[0] as unknown as { components: readonly { name: string }[] }).components.map((c) => c.name) : [];
    expect(fields).toEqual(["sender", "createdAt", "status", "token", "refundAt", "amount", "fee", "recipient"]);
  });

  it("turns the sender's refund days into the deposit's refundDelay, within the contract's 1 to 30 days", () => {
    expect(refundDelaySeconds(1)).toBe(86_400n);
    expect(refundDelaySeconds(7)).toBe(604_800n);
    expect(refundDelaySeconds(30)).toBe(2_592_000n);
    for (const bad of [0, 31, 1.5, -1]) expect(() => refundDelaySeconds(bad)).toThrow(/1 to 30 days/);
  });
});

describe("multi-escrow claim domain", () => {
  const V2 = "0xB345EEb622aD2295a6fC5622b482c6ac5d84455F";
  const message = { depositId: 3n, recipient: RECIPIENT, to: TO, deadline: 1_800_000_000n } as const;

  it("names the domain FazerMultiEscrow for the V2 address (case-insensitive), DotsPayEscrow otherwise", () => {
    const env = { ESCROW_V2_LIVE_ADDRESS: V2 };
    expect(isMultiEscrow(V2, env)).toBe(true);
    expect(isMultiEscrow(V2.toLowerCase() as typeof V2, env)).toBe(true);
    expect(isMultiEscrow(ESCROW, env)).toBe(false);
    expect(isMultiEscrow(V2, {})).toBe(false);
    expect(claimDomain(V2, 8453).name).toBe("DotsPayEscrow"); // env unset: legacy name
    vi.stubEnv("ESCROW_V2_LIVE_ADDRESS", V2);
    try {
      expect(claimDomain(V2, 8453).name).toBe("FazerMultiEscrow");
      expect(claimDomain(ESCROW, 8453).name).toBe("DotsPayEscrow");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a V2 claim signature recovers under the FazerMultiEscrow domain, never the legacy one", async () => {
    vi.stubEnv("ESCROW_V2_LIVE_ADDRESS", V2);
    try {
      const signer = privateKeyToAccount(`0x${"cd".repeat(32)}`);
      const signature = await signClaim(signer, V2, message, 8453);
      const recovered = await recoverTypedDataAddress({
        domain: { name: "FazerMultiEscrow", version: "1", chainId: 8453, verifyingContract: V2 },
        types: claimTypes,
        primaryType: "Claim",
        message,
        signature,
      });
      expect(recovered).toBe(signer.address);
      const wrong = await recoverTypedDataAddress({
        domain: { name: "DotsPayEscrow", version: "1", chainId: 8453, verifyingContract: V2 },
        types: claimTypes,
        primaryType: "Claim",
        message,
        signature,
      });
      expect(wrong).not.toBe(signer.address);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a legacy claim signature recovers under DotsPayEscrow, never FazerMultiEscrow", async () => {
    vi.stubEnv("ESCROW_V2_LIVE_ADDRESS", V2);
    try {
      const signer = privateKeyToAccount(`0x${"ab".repeat(32)}`);
      const signature = await signClaim(signer, ESCROW, message, 8453);
      const recovered = await recoverTypedDataAddress({
        domain: { name: "DotsPayEscrow", version: "1", chainId: 8453, verifyingContract: ESCROW },
        types: claimTypes,
        primaryType: "Claim",
        message,
        signature,
      });
      expect(recovered).toBe(signer.address);
      const wrong = await recoverTypedDataAddress({
        domain: { name: "FazerMultiEscrow", version: "1", chainId: 8453, verifyingContract: ESCROW },
        types: claimTypes,
        primaryType: "Claim",
        message,
        signature,
      });
      expect(wrong).not.toBe(signer.address);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("Arc Testnet FazerMultiEscrow claim domain (chainId 5042002)", () => {
  // The active Arc Testnet escrow is a FazerMultiEscrow deployment that was never wired through
  // ESCROW_V2_* env vars; claims used to sign under DotsPayEscrow and revert in estimation.
  const ARC_TESTNET_CHAIN_ID = 5042002;
  const LEGACY_TESTNET_ESCROW = "0xb9d5a116b21Cf394B56Eac38a2Ff244Fc474323A";
  const message = { depositId: 5n, recipient: RECIPIENT, to: TO, deadline: 1_800_000_000n } as const;

  it("pins the active testnet escrow to FazerMultiEscrow without any env", () => {
    expect(isMultiEscrow(ARC_TESTNET_MULTI_ESCROW_ADDRESS, {}, ARC_TESTNET_CHAIN_ID)).toBe(true);
    expect(isMultiEscrow(ARC_TESTNET_MULTI_ESCROW_ADDRESS.toLowerCase() as typeof ARC_TESTNET_MULTI_ESCROW_ADDRESS, {}, ARC_TESTNET_CHAIN_ID)).toBe(true);
    expect(claimDomain(ARC_TESTNET_MULTI_ESCROW_ADDRESS, ARC_TESTNET_CHAIN_ID)).toEqual({
      name: "FazerMultiEscrow",
      version: "1",
      chainId: ARC_TESTNET_CHAIN_ID,
      verifyingContract: ARC_TESTNET_MULTI_ESCROW_ADDRESS,
    });
    // The mainnet V2 address is still only multi when the env says so.
    expect(isMultiEscrow("0xB345EEb622aD2295a6fC5622b482c6ac5d84455F", {})).toBe(false);
  });

  it("never lets the pinned testnet escrow relabel a claim on any other chain", () => {
    // Base Mainnet: the testnet deployment must stay on the legacy domain.
    expect(isMultiEscrow(ARC_TESTNET_MULTI_ESCROW_ADDRESS, {}, 8453)).toBe(false);
    expect(claimDomain(ARC_TESTNET_MULTI_ESCROW_ADDRESS, 8453).name).toBe("DotsPayEscrow");
    // Without a chain context the conservative answer is still DotsPayEscrow, so callers like
    // payments.ts that omit chainId cannot accidentally treat it as multi.
    expect(isMultiEscrow(ARC_TESTNET_MULTI_ESCROW_ADDRESS, {})).toBe(false);
    // But ESCROW_V2_TESTNET_ADDRESS stays env-driven regardless of chainId.
    const testnetV2 = "0x0000000000000000000000000000000000000e5c";
    expect(isMultiEscrow(testnetV2, { ESCROW_V2_TESTNET_ADDRESS: testnetV2 })).toBe(true);
    expect(isMultiEscrow(testnetV2, { ESCROW_V2_TESTNET_ADDRESS: testnetV2 }, ARC_TESTNET_CHAIN_ID)).toBe(true);
    expect(isMultiEscrow(testnetV2, { ESCROW_V2_TESTNET_ADDRESS: testnetV2 }, 8453)).toBe(false);
  });

  it("honors ESCROW_V2_TESTNET_ADDRESS symmetrically with the live var", () => {
    const testnetV2 = "0x0000000000000000000000000000000000000e5c";
    expect(isMultiEscrow(testnetV2, { ESCROW_V2_TESTNET_ADDRESS: testnetV2 })).toBe(true);
    expect(isMultiEscrow(ESCROW, { ESCROW_V2_TESTNET_ADDRESS: testnetV2 })).toBe(false);
    // Malformed values never promote an arbitrary escrow to the multi domain.
    expect(isMultiEscrow(ESCROW, { ESCROW_V2_TESTNET_ADDRESS: "not-an-address" })).toBe(false);
  });

  it("keeps the legacy testnet escrow on the DotsPayEscrow domain", () => {
    expect(isMultiEscrow(LEGACY_TESTNET_ESCROW, {})).toBe(false);
    expect(claimDomain(LEGACY_TESTNET_ESCROW, ARC_TESTNET_CHAIN_ID).name).toBe("DotsPayEscrow");
  });

  it("a testnet claim signature recovers under FazerMultiEscrow, never DotsPayEscrow", async () => {
    const signer = privateKeyToAccount(`0x${"ef".repeat(32)}`);
    const signature = await signClaim(signer, ARC_TESTNET_MULTI_ESCROW_ADDRESS, message, ARC_TESTNET_CHAIN_ID);
    const recovered = await recoverTypedDataAddress({
      domain: { name: "FazerMultiEscrow", version: "1", chainId: ARC_TESTNET_CHAIN_ID, verifyingContract: ARC_TESTNET_MULTI_ESCROW_ADDRESS },
      types: claimTypes,
      primaryType: "Claim",
      message,
      signature,
    });
    expect(recovered).toBe(signer.address);
    const wrong = await recoverTypedDataAddress({
      domain: { name: "DotsPayEscrow", version: "1", chainId: ARC_TESTNET_CHAIN_ID, verifyingContract: ARC_TESTNET_MULTI_ESCROW_ADDRESS },
      types: claimTypes,
      primaryType: "Claim",
      message,
      signature,
    });
    expect(wrong).not.toBe(signer.address);
  });
});
