import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import {
  cancelPasskeyRecovery,
  completePasskeyRecovery,
  PASSKEY_RECOVERY_WAIT_MS,
} from "./passkey-recovery";
import {
  extractPersistedGatewayBundle,
  sweepPendingGatewayRows,
  type MintBroadcastStatus,
} from "./gateway-reconcile";
import {
  classifyRelayerNonceError,
  executeSerializedBaseRelayerOperation,
  broadcastTopUpOnce,
} from "./cdp";
import { keccak256 } from "viem";

it.each(["already known","nonce too low","replacement transaction underpriced","timeout"])("reconciles accepted top-up by signed hash on %s", async error => {
  let pending = 9;
  const send = vi.fn(async () => { pending++; throw Error(error); });
  expect(await broadcastTopUpOnce("0x1234",send)).toBe(keccak256("0x1234"));
  expect(pending).toBe(10);
  expect(send).toHaveBeenCalledOnce();
});
import { passkeys, verifications, approvalPasswords, userMfaSettings, gatewayDeposits, gatewayMints } from "@/db/schema";

vi.mock("@/lib/notifications", () => ({
  notifySafe: vi.fn(async () => undefined),
}));
vi.mock("@/lib/wallet-events", () => ({
  emitWalletBalanceEvent: vi.fn(),
}));

import { notifySafe } from "@/lib/notifications";

// ---------------------------------------------------------------------------
// #178 (F-02): Atomic passkey recovery vs cancel & rollback behavioral tests
// ---------------------------------------------------------------------------
describe("#178 (F-02): atomic passkey recovery", () => {
  interface RecoveryStore {
    verifications: Array<{ id: string; identifier: string; value: string; expiresAt: Date }>;
    passkeys: Array<{ id: string; userId: string }>;
    pins: Map<string, { hash: string; outboundCooldownUntil: Date | null }>;
  }

  function createTransactionalRecoveryDb(initial: RecoveryStore) {
    let state: RecoveryStore = {
      verifications: initial.verifications.map((v) => ({ ...v })),
      passkeys: initial.passkeys.map((p) => ({ ...p })),
      pins: new Map(initial.pins),
    };
    let lockChain = Promise.resolve();

    const makeTx = (draft: RecoveryStore) => ({
      execute: async () => undefined,
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: () => {
              if (table === passkeys) return { for: async () => draft.passkeys };
              if (table === verifications) {
                return draft.verifications.filter((v) => v.identifier.startsWith("passkey-recovery:"));
              }
              return [];
            },
          }),
        }),
      }),
      delete: (table: unknown) => ({
        where: () => {
          const runDelete = () => {
            if (table === verifications) {
              const removed = draft.verifications.splice(0, draft.verifications.length);
              return removed.map((r) => ({ id: r.id }));
            }
            if (table === passkeys) {
              const removed = draft.passkeys.splice(0, draft.passkeys.length);
              return removed.map((r) => ({ id: r.id }));
            }
            return [];
          };
          const removed = runDelete();
          return {
            returning: async () => removed,
            then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
              Promise.resolve(removed).then(onF, onR),
          };
        },
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => {
          const apply = () => {
            if (table === approvalPasswords) {
              draft.pins.set(String(val.userId), {
                hash: String(val.hash),
                outboundCooldownUntil: (val.outboundCooldownUntil as Date | null) ?? null,
              });
            } else if (table === verifications) {
              draft.verifications.push({
                id: String(val.id),
                identifier: String(val.identifier),
                value: String(val.value),
                expiresAt: val.expiresAt as Date,
              });
            }
          };
          return {
            onConflictDoUpdate: async () => {
              apply();
            },
            then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
              apply();
              return Promise.resolve(undefined).then(onF, onR);
            },
          };
        },
      }),
      update: (table: unknown) => ({
        set: () => ({
          where: async () => {
            void table;
            void userMfaSettings;
          },
        }),
      }),
    });

    const db = {
      transaction: async <T>(fn: (tx: ReturnType<typeof makeTx>) => Promise<T>): Promise<T> => {
        let release!: () => void;
        const prev = lockChain;
        lockChain = new Promise<void>((resolve) => {
          release = resolve;
        });
        await prev;
        // Snapshot for atomic rollback on error.
        const draft: RecoveryStore = {
          verifications: state.verifications.map((v) => ({ ...v })),
          passkeys: state.passkeys.map((p) => ({ ...p })),
          pins: new Map(state.pins),
        };
        try {
          const result = await fn(makeTx(draft));
          state = draft;
          return result;
        } finally {
          release();
        }
      },
      getState: () => state,
    };
    return db;
  }

  function readyStore(now: Date): RecoveryStore {
    const readyAt = new Date(now.getTime() - 1_000);
    return {
      verifications: [
        {
          id: "ver-1",
          identifier: "passkey-recovery:user-1",
          value: JSON.stringify({ startedAt: new Date(now.getTime() - PASSKEY_RECOVERY_WAIT_MS - 1_000).toISOString(), readyAt: readyAt.toISOString() }),
          expiresAt: new Date(now.getTime() + 60_000),
        },
      ],
      passkeys: [{ id: "pk-1", userId: "user-1" }],
      pins: new Map([["user-1", { hash: "pin:v1:old", outboundCooldownUntil: null }]]),
    };
  }

  it("rolls back passkey deletion and recovery consumption if PIN write fails mid-transaction", async () => {
    const now = new Date();
    const fakeDb = createTransactionalRecoveryDb(readyStore(now));

    await expect(
      completePasskeyRecovery(fakeDb as never, {
        userId: "user-1",
        signedInAt: now,
        newPin: "839204",
        now,
        onBeforePinWriteInTx: () => {
          throw new Error("injected PIN write failure");
        },
      }),
    ).rejects.toThrow("injected PIN write failure");

    // Full rollback: passkey, old PIN, and recovery record all remain intact.
    expect(fakeDb.getState().passkeys).toHaveLength(1);
    expect(fakeDb.getState().pins.get("user-1")?.hash).toBe("pin:v1:old");
    expect(fakeDb.getState().verifications).toHaveLength(1);
  });

  it("serializes cancel vs complete so exactly one wins", async () => {
    const now = new Date();
    const fakeDb = createTransactionalRecoveryDb(readyStore(now));

    const [cancelRes, completeRes] = await Promise.all([
      cancelPasskeyRecovery(fakeDb as never, "user-1"),
      completePasskeyRecovery(fakeDb as never, { userId: "user-1", signedInAt: now, newPin: "839204", now }),
    ]);

    expect(cancelRes.cancelled).toBe(true);
    expect(completeRes.ok).toBe(false);
    if (!completeRes.ok) expect(completeRes.reason).toBe("not_started");
    // Passkeys stayed untouched because cancel won.
    expect(fakeDb.getState().passkeys).toHaveLength(1);
  });

  it("serializes two concurrent completions so exactly one succeeds", async () => {
    const now = new Date();
    const fakeDb = createTransactionalRecoveryDb(readyStore(now));

    const [first, second] = await Promise.all([
      completePasskeyRecovery(fakeDb as never, { userId: "user-1", signedInAt: now, newPin: "839204", now }),
      completePasskeyRecovery(fakeDb as never, { userId: "user-1", signedInAt: now, newPin: "948172", now }),
    ]);

    const wins = [first, second].filter((r) => r.ok).length;
    expect(wins).toBe(1);
    expect(fakeDb.getState().passkeys).toHaveLength(0);
    expect(fakeDb.getState().pins.get("user-1")?.outboundCooldownUntil).not.toBeNull();
  });

  it("blocks premature completion before 48h maturity without touching passkeys", async () => {
    const now = new Date();
    const store = readyStore(now);
    store.verifications[0].value = JSON.stringify({
      startedAt: now.toISOString(),
      readyAt: new Date(now.getTime() + 60_000).toISOString(),
    });
    const fakeDb = createTransactionalRecoveryDb(store);

    const res = await completePasskeyRecovery(fakeDb as never, {
      userId: "user-1",
      signedInAt: now,
      newPin: "839204",
      now,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("cooldown_active");
    expect(fakeDb.getState().passkeys).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// #182 (F-06) & #183 (F-07): Gateway broadcast verification & bundle recovery
// ---------------------------------------------------------------------------
describe("#182 (F-06) & #183 (F-07): gateway reconciliation", () => {
  type MintRow = {
    id: string;
    userId: string;
    networkMode: string;
    destChain: string;
    recipient: string;
    token: string;
    receiveUnits: bigint;
    status: string;
    useForwarder: boolean;
    retryCount: number;
    burnIntentJson: unknown;
    burnSignature: string | null;
    attestation: string | null;
    attestationSig: string | null;
    mintTxHash: string | null;
    errorMessage: string | null;
    createdAt: Date;
  };

  function createGatewayDb(initialMints: MintRow[]) {
    const mints = initialMints.map((m) => ({ ...m }));
    let selectStep = 0;

    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => {
                if (table === gatewayDeposits) return [];
                if (table === gatewayMints) {
                  // Sweep calls gatewayMints twice per pass: first `signed`, then `attested`.
                  const phase = selectStep % 2;
                  selectStep += 1;
                  if (phase === 0) return mints.filter((m) => m.status === "signed");
                  return mints.filter((m) => m.status === "attested" && !m.useForwarder && m.retryCount < 12);
                }
                return [];
              },
            }),
          }),
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Record<string, unknown>) => ({
          where: () => {
            if (table === gatewayMints && mints[0]) {
              Object.assign(mints[0], patch);
            }
            const ret = mints[0] ? [{ id: mints[0].id }] : [];
            return {
              returning: async () => ret,
              then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
                Promise.resolve(ret).then(onF, onR),
            };
          },
        }),
      }),
      getMint: () => mints[0],
    };
    return db;
  }

  it("#182: pending broadcast stays attested without finalizing or double-relaying; reverted retries once; confirmed finalizes once", async () => {
    vi.mocked(notifySafe).mockClear();
    const baseRow: MintRow = {
      id: "mint-1",
      userId: "user-1",
      networkMode: "mainnet",
      destChain: "base",
      recipient: "0x2222222222222222222222222222222222222222",
      token: "USDC",
      receiveUnits: 5_000_000n,
      status: "attested",
      useForwarder: false,
      retryCount: 0,
      burnIntentJson: null,
      burnSignature: null,
      attestation: "0xaaaa",
      attestationSig: "0xbbbb",
      mintTxHash: `0x${"1".repeat(64)}`,
      errorMessage: null,
      createdAt: new Date(Date.now() - 10 * 60_000),
    };
    const fakeDb = createGatewayDb([baseRow]);
    const relayEvm = vi.fn(async () => ({ txHash: `0x${"2".repeat(64)}` as Hex }));
    let broadcastState: MintBroadcastStatus = "pending";

    // Sweep 1: broadcast is still pending -> MUST NOT finalize, MUST NOT notify, MUST NOT re-relay.
    const r1 = await sweepPendingGatewayRows(fakeDb as never, "mainnet", {
      verifyBroadcast: async ({ txHash }) => txHash.endsWith("22") ? "confirmed" : broadcastState,
      relayEvm: relayEvm as never,
    });
    expect(r1.finalizedMints).toBe(0);
    expect(r1.retriedMints).toBe(0);
    expect(fakeDb.getMint().status).toBe("attested");
    expect(relayEvm).not.toHaveBeenCalled();
    expect(notifySafe).not.toHaveBeenCalled();

    // Sweep 2: broadcast reverted -> clears stale hash, retries once, confirms, finalizes once.
    broadcastState = "failed";
    const r2 = await sweepPendingGatewayRows(fakeDb as never, "mainnet", {
      verifyBroadcast: async ({ txHash }) => txHash.endsWith("22") ? "confirmed" : broadcastState,
      relayEvm: relayEvm as never,
    });
    expect(r2.retriedMints).toBe(1);
    expect(r2.finalizedMints).toBe(1);
    expect(relayEvm).toHaveBeenCalledTimes(1);
    expect(fakeDb.getMint().status).toBe("finalized");
    expect(fakeDb.getMint().mintTxHash).toBe(`0x${"2".repeat(64)}`);
    expect(notifySafe).toHaveBeenCalledTimes(1);
  });

  it.each([true,false])("#183: replays ordered allocations and fee with enableForwarder=%s and rejects legacy rows", async enableForwarder => {
    const items = [
      { burnIntent: { spec: "src-1" }, signature: `0x${"11".repeat(65)}` as Hex },
      { burnIntent: { spec: "src-2" }, signature: `0x${"22".repeat(65)}` as Hex },
      { burnIntent: { spec: "fee-1" }, signature: `0x${"33".repeat(65)}` as Hex },
    ];
    const v2Bundle = {
      __fazerBundleVersion: 2,
      items,
      enableForwarder,
      networkMode: "mainnet",
    };

    const extracted = extractPersistedGatewayBundle(v2Bundle);
    expect(extracted.ok).toBe(true);
    if (extracted.ok) {
      expect(extracted.bundle.items).toHaveLength(3);
      expect(extracted.bundle.enableForwarder).toBe(enableForwarder);
    }

    expect(extractPersistedGatewayBundle({...v2Bundle,enableForwarder:"false"}).ok).toBe(false);
    expect(extractPersistedGatewayBundle({...v2Bundle,networkMode:null}).ok).toBe(false);
    const legacy = extractPersistedGatewayBundle({ spec: "src-1" });
    expect(legacy.ok).toBe(false);

    // Crash recovery on v2 bundle forwards exact 3-item payload + enableForwarder=true.
    const submitTransfer = vi.fn(async () => ({
      transferId: "tx-1",
      attestation: "0xatt" as Hex,
      signature: "0xsig" as Hex,
    }));
    const v2Db = createGatewayDb([
      {
        id: "mint-v2",
        userId: "user-1",
        networkMode: "mainnet",
        destChain: "base",
        recipient: "0x2222222222222222222222222222222222222222",
        token: "USDC",
        receiveUnits: 5_000_000n,
        status: "signed",
        useForwarder: enableForwarder,
        retryCount: 0,
        burnIntentJson: v2Bundle,
        burnSignature: "0x1111",
        attestation: null,
        attestationSig: null,
        mintTxHash: null,
        errorMessage: null,
        createdAt: new Date(Date.now() - 5 * 60_000),
      },
    ]);
    await sweepPendingGatewayRows(v2Db as never, "mainnet", { submitTransfer: submitTransfer as never, relayEvm: vi.fn().mockRejectedValue(Error("offline")) });
    await sweepPendingGatewayRows(v2Db as never, "mainnet", { submitTransfer: submitTransfer as never, relayEvm: vi.fn().mockRejectedValue(Error("offline")) });
    expect(submitTransfer).toHaveBeenCalledTimes(1);
    expect(submitTransfer).toHaveBeenCalledWith(items, { enableForwarder, networkMode: "mainnet" });
    expect(v2Db.getMint().status).toBe("attested");

    // Crash recovery on legacy v1 row NEVER calls submitTransfer.
    const submitLegacy = vi.fn();
    const legacyDb = createGatewayDb([
      {
        id: "mint-v1",
        userId: "user-1",
        networkMode: "mainnet",
        destChain: "base",
        recipient: "0x2222222222222222222222222222222222222222",
        token: "USDC",
        receiveUnits: 5_000_000n,
        status: "signed",
        useForwarder: false,
        retryCount: 0,
        burnIntentJson: { spec: "only-first-item" },
        burnSignature: "0x1111",
        attestation: null,
        attestationSig: null,
        mintTxHash: null,
        errorMessage: null,
        createdAt: new Date(Date.now() - 5 * 60_000),
      },
    ]);
    await sweepPendingGatewayRows(legacyDb as never, "mainnet", { submitTransfer: submitLegacy as never });
    expect(submitLegacy).not.toHaveBeenCalled();
    expect(legacyDb.getMint().status).toBe("signed");
    expect(legacyDb.getMint().errorMessage).toContain("manual reconciliation");
  });
});

// ---------------------------------------------------------------------------
// #185 (F-09): Base relayer nonce error classes never duplicate ETH top-ups
// ---------------------------------------------------------------------------
describe("#185 (F-09): Base relayer nonce retry safety", () => {
  const HASH_1 = `0x${"a".repeat(64)}` as Hex;
  const HASH_2 = `0x${"b".repeat(64)}` as Hex;

  it("classifies already_known, nonce_too_low, and replacement_underpriced accurately", () => {
    expect(classifyRelayerNonceError(new Error("already known"))).toBe("already_known");
    expect(classifyRelayerNonceError(new Error("nonce too low: next nonce 12"))).toBe("nonce_too_low");
    expect(classifyRelayerNonceError(new Error("replacement transaction underpriced"))).toBe("replacement_underpriced");
    expect(classifyRelayerNonceError(new Error("insufficient funds"))).toBeNull();
  });

  it("does NOT duplicate a value transfer on `already known` and returns the reconciled hash", async () => {
    let calls = 0;
    const hash = await executeSerializedBaseRelayerOperation({
      getPendingNonce: async () => 7,
      submitWithNonce: async () => {
        calls += 1;
        throw new Error("already known");
      },
      allowBlindNonceRetry: false,
      reconcileAmbiguous: async ({ errorKind }) => {
        expect(errorKind).toBe("already_known");
        return { resolvedHash: HASH_1 };
      },
    });
    expect(hash).toBe(HASH_1);
    expect(calls).toBe(1);
  });

  it("does NOT allocate a new nonce on `replacement transaction underpriced` for value transfers", async () => {
    let calls = 0;
    await expect(
      executeSerializedBaseRelayerOperation({
        getPendingNonce: async () => 7,
        submitWithNonce: async () => {
          calls += 1;
          throw new Error("replacement transaction underpriced");
        },
        allowBlindNonceRetry: false,
        reconcileAmbiguous: async ({ errorKind }) => {
          expect(errorKind).toBe("replacement_underpriced");
          return { canRetryWithFreshNonce: false };
        },
      }),
    ).rejects.toThrow("replacement transaction underpriced");
    expect(calls).toBe(1);
  });

  it("does NOT duplicate when original broadcast landed with lost response and advancing pending nonce", async () => {
    let pendingNonce = 7;
    let calls = 0;
    const hash = await executeSerializedBaseRelayerOperation({
      getPendingNonce: async () => pendingNonce,
      submitWithNonce: async () => {
        calls += 1;
        pendingNonce = 8; // Original broadcast actually landed on-chain!
        throw new Error("nonce too low");
      },
      allowBlindNonceRetry: false,
      reconcileAmbiguous: async ({ attemptedNonce, errorKind }) => {
        expect(attemptedNonce).toBe(7);
        expect(errorKind).toBe("nonce_too_low");
        return { resolvedHash: HASH_1 };
      },
    });
    expect(hash).toBe(HASH_1);
    expect(calls).toBe(1);
  });

  it("retries once with fresh pending nonce ONLY when reconciliation proves our transfer did not land", async () => {
    let pendingNonce = 7;
    const seenNonces: number[] = [];
    const hash = await executeSerializedBaseRelayerOperation({
      getPendingNonce: async () => pendingNonce,
      submitWithNonce: async (nonce) => {
        seenNonces.push(nonce);
        if (seenNonces.length === 1) {
          pendingNonce = 8;
          throw new Error("nonce too low");
        }
        return { txHash: HASH_2 };
      },
      allowBlindNonceRetry: false,
      reconcileAmbiguous: async () => ({ canRetryWithFreshNonce: true }),
    });
    expect(hash).toBe(HASH_2);
    expect(seenNonces).toEqual([7, 8]);
  });
});
