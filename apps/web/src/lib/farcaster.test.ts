import { describe, expect, it } from "vitest";
import { createFarcasterLookup, farcasterAccountSince, farcasterUsernameOf, lookupFarcasterUser } from "./farcaster";

/** A fake fetch that answers each URL from a table: [status, body], or throws for "down". */
function fake(answers: Record<string, [number, unknown] | "down">) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const answer = answers[url];
    if (answer === "down") throw new Error("network down");
    if (!answer) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const NAME = "https://fnames.farcaster.xyz/transfers/current?name=alice";
const PROFILE = "https://api.farcaster.xyz/v2/user?fid=1234";
const transfer = (over: Record<string, unknown> = {}) => ({ transfer: { id: 9, timestamp: 1_700_000_000, username: "alice", from: 0, to: 1234, ...over } });
const profile = (over: Record<string, unknown> = {}) => ({ result: { user: { fid: 1234, username: "alice", displayName: "Alice", pfp: { url: "https://img.example/a.png" }, ...over } } });

describe("lookupFarcasterUser", () => {
  it("takes the FID from the name registry, and the name and photo from Farcaster for that FID", async () => {
    const { fetchImpl } = fake({ [NAME]: [200, transfer()], [PROFILE]: [200, profile()] });
    expect(await lookupFarcasterUser("alice", fetchImpl)).toEqual({
      ok: true,
      user: { handle: "alice", userId: "1234", name: "Alice", avatarUrl: "https://img.example/a.png" },
    });
  });

  it("says not found for a name nobody holds, or one given up", async () => {
    expect(await lookupFarcasterUser("alice", fake({}).fetchImpl)).toEqual({ ok: false, reason: "not_found" });
    expect(await lookupFarcasterUser("alice", fake({ [NAME]: [200, transfer({ to: 0 })] }).fetchImpl)).toEqual({ ok: false, reason: "not_found" });
  });

  it("never looks up something that isn't a Farcaster username", async () => {
    const { fetchImpl, calls } = fake({});
    for (const name of ["Alice", "-alice", "alice.eth", "a".repeat(17), ""]) {
      expect(await lookupFarcasterUser(name, fetchImpl), name).toEqual({ ok: false, reason: "not_found" });
    }
    expect(calls).toEqual([]);
  });

  it("blocks the payment when the registry is down or answers oddly", async () => {
    for (const answer of ["down", [500, {}], [200, { transfer: null }], [200, transfer({ username: "bob" })], [200, transfer({ to: -1 })], [200, transfer({ to: "1234" })]] as const) {
      const lookup = await lookupFarcasterUser("alice", fake({ [NAME]: answer as [number, unknown] | "down" }).fetchImpl);
      expect(lookup, JSON.stringify(answer)).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  it("blocks the payment when Farcaster's API describes a different account", async () => {
    const { fetchImpl } = fake({ [NAME]: [200, transfer()], [PROFILE]: [200, profile({ fid: 99 })] });
    expect(await lookupFarcasterUser("alice", fetchImpl)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("still pays the registry's FID when only the name and photo are missing, showing the username", async () => {
    const { fetchImpl } = fake({ [NAME]: [200, transfer()], [PROFILE]: "down" });
    expect(await lookupFarcasterUser("alice", fetchImpl)).toEqual({ ok: true, user: { handle: "alice", userId: "1234", name: "alice", avatarUrl: null } });
    const plain = fake({ [NAME]: [200, transfer()], [PROFILE]: [200, profile({ displayName: " ", pfp: { url: "http://img.example/a.png" } })] });
    expect(await lookupFarcasterUser("alice", plain.fetchImpl)).toEqual({ ok: true, user: { handle: "alice", userId: "1234", name: "alice", avatarUrl: null } });
  });
});

describe("farcasterAccountSince and farcasterUsernameOf", () => {
  it("dates an account by the first name it got, and reads its username now", async () => {
    const { fetchImpl } = fake({
      "https://fnames.farcaster.xyz/transfers?fid=1234": [
        200,
        { transfers: [{ to: 1234, timestamp: 1_700_000_500 }, { to: 1234, timestamp: 1_600_000_000 }, { to: 77, timestamp: 1_500_000_000 }] },
      ],
      "https://fnames.farcaster.xyz/transfers/current?fid=1234": [200, transfer()],
    });
    expect(await farcasterAccountSince("1234", fetchImpl)).toEqual(new Date(1_600_000_000 * 1000));
    expect(await farcasterUsernameOf("1234", fetchImpl)).toBe("alice");
  });

  it("says nothing it can't back up", async () => {
    const { fetchImpl } = fake({
      "https://fnames.farcaster.xyz/transfers?fid=1234": [200, { transfers: [{ to: 77, timestamp: 1_500_000_000 }] }],
      "https://fnames.farcaster.xyz/transfers/current?fid=1234": [200, transfer({ to: 5 })],
    });
    expect(await farcasterAccountSince("1234", fetchImpl)).toBeNull();
    expect(await farcasterUsernameOf("1234", fetchImpl)).toBeNull();
    // A FID with no name at all: the registry answers 404.
    expect(await farcasterUsernameOf("4321", fetchImpl)).toBeNull();
  });

  it("throws when the registry doesn't answer, so an outage never passes for an account with no age", async () => {
    const outages: ([number, unknown] | "down")[] = ["down", [500, { error: "oops" }], [429, {}]];
    for (const answer of outages) {
      const { fetchImpl } = fake({
        "https://fnames.farcaster.xyz/transfers?fid=1234": answer,
        "https://fnames.farcaster.xyz/transfers/current?fid=1234": answer,
      });
      await expect(farcasterAccountSince("1234", fetchImpl)).rejects.toThrow();
      await expect(farcasterUsernameOf("1234", fetchImpl)).rejects.toThrow();
    }
    const odd = fake({ "https://fnames.farcaster.xyz/transfers?fid=1234": [200, { nope: true }] });
    await expect(farcasterAccountSince("1234", odd.fetchImpl)).rejects.toThrow();
  });
});

describe("createFarcasterLookup", () => {
  it("caches previews for a minute, but a payment always reads the registry fresh", async () => {
    const { fetchImpl, calls } = fake({ [NAME]: [200, transfer()], [PROFILE]: [200, profile()] });
    let clock = 0;
    const lookup = createFarcasterLookup({ fetchImpl, now: () => clock });
    await lookup("alice");
    await lookup("alice");
    expect(calls.filter((c) => c === NAME)).toHaveLength(1);
    await lookup("alice", { fresh: true });
    expect(calls.filter((c) => c === NAME)).toHaveLength(2);
    clock = 61_000;
    await lookup("alice");
    expect(calls.filter((c) => c === NAME)).toHaveLength(3);
  });
});
