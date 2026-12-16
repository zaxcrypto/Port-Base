import { describe, expect, it } from "vitest";
import { googleEmailAccountId } from "./google";
import { createPayment, isUsernameBoundRecipient, type PaymentDeps } from "./payments";
import { PLATFORMS, type Platform } from "./platforms";
import { telegramUsernameAccountId } from "./telegram";
import type { Database } from "@/db/client";
import type { AccountLookup } from "./account-lookup";

/** A database that holds nothing: a send that clears the recipient rules stops at "no_wallet". */
const emptyDb = {
  select: () => ({
    from: () => ({
      where: () => Promise.resolve([]),
      // findDotsRecipient joins wallets before filtering; empty either way.
      innerJoin: () => ({ where: () => Promise.resolve([]) }),
    }),
  }),
} as unknown as Database;

const lookupTo = (result: AccountLookup): PaymentDeps =>
  ({
    escrow: "0x00000000000000000000000000000000000E5c20",
    lookup: async () => result,
    balanceOf: async () => 1_000_000_000n,
    site: "http://localhost:3000",
    claimSecret: "claim-link-secret-for-tests-0123456789",
    rp: { rpId: "localhost", origin: "http://localhost:3000" },
  }) as PaymentDeps;

const base = (platform: Platform, handle: string, over: Record<string, unknown> = {}) => ({
  senderId: "sender",
  platform,
  handle,
  totalUnits: 5_000_000n,
  idempotencyKey: `key-${Math.random()}`,
  refundDays: 7,
  replyClaim: false,
  ...over,
});

const inTelegramRange = (id: string) => BigInt(id) >= 1n << 62n && BigInt(id) < 1n << 63n;

/** An email whose Google account ID falls in Telegram's pseudo ID range. */
function emailInTelegramRange(): string {
  for (let i = 0; i < 200; i++) {
    const email = `person${i}@gmail.com`;
    if (inTelegramRange(googleEmailAccountId(email))) return email;
  }
  throw new Error("no email found in range");
}

describe("createPayment platform rules", () => {
  const email = emailInTelegramRange();
  const id = googleEmailAccountId(email);

  it("never applies the Telegram username rule to an email, with or without a leading @", async () => {
    expect(inTelegramRange(id)).toBe(true);
    for (const handle of [email, `@${email}`]) {
      const clean = handle.replace(/^@/, "");
      const deps = lookupTo({ ok: true, user: { handle: clean, userId: id, name: clean, avatarUrl: null } });
      const res = await createPayment(emptyDb, deps, base("google", clean));
      expect(res).toEqual({ ok: false, reason: "no_wallet" });
    }
  });

  it("never applies it to any non-Telegram platform whose ID looks like a pseudo ID", async () => {
    for (const platform of PLATFORMS.filter((p) => p !== "telegram")) {
      const deps = lookupTo({ ok: true, user: { handle: "someone", userId: id, name: "someone", avatarUrl: null } });
      const res = await createPayment(emptyDb, deps, base(platform, "someone"));
      expect(res, platform).toEqual({ ok: false, reason: "no_wallet" });
    }
  });

  it("still refuses an unlinked Telegram username without the full protection rules", async () => {
    const pseudo = telegramUsernameAccountId("alice_bob");
    const flagged = lookupTo({ ok: true, user: { handle: "alice_bob", userId: pseudo, name: "@alice_bob", avatarUrl: null, usernameBound: true } });
    const unflagged = lookupTo({ ok: true, user: { handle: "alice_bob", userId: pseudo, name: "@alice_bob", avatarUrl: null } });
    for (const deps of [flagged, unflagged]) {
      for (const over of [{}, { isPrivate: true, claimPassword: "correct-horse-battery" }, { isPrivate: true, claimPassword: "correct-horse-battery", refundDays: 1, replyClaim: true }]) {
        const res = await createPayment(emptyDb, deps, base("telegram", "alice_bob", over));
        // Reply claims are refused earlier still (Telegram has none); either way the money never moves.
        expect(res.ok).toBe(false);
        if (!res.ok && !over.replyClaim) expect(res.reason).toBe("username_payment_rules");
      }
    }
    expect(isUsernameBoundRecipient("telegram", {}, pseudo)).toBe(true);
    expect(isUsernameBoundRecipient("telegram", {}, "5513112588")).toBe(false);
    expect(isUsernameBoundRecipient("google", { usernameBound: true }, id)).toBe(false);
  });

  it("reports a claim password given with its hash as its own refusal", async () => {
    const deps = lookupTo({ ok: true, user: { handle: email, userId: id, name: email, avatarUrl: null } });
    const res = await createPayment(emptyDb, deps, base("google", email, { claimPassword: "correct-horse-battery", claimPasswordHash: "scrypt$abc" }));
    expect(res).toEqual({ ok: false, reason: "claim_password_conflict" });
  });
});
