import { describe, expect, it } from "vitest";
import { listRecentContacts } from "./profiles";

/**
 * Chainable stand-in for drizzle's query builder: every builder method returns the same object and
 * awaiting it resolves the next queued row set, in call order (myChats, sentTo, receivedFrom, then
 * the optional peers read, then the final profiles read).
 */
function fakeDb(resultSets: unknown[][]) {
  const queue = [...resultSets];
  const chain: Record<string, unknown> = {};
  const self = new Proxy(chain, {
    get(target, prop) {
      if (prop === "then") {
        const rows = queue.shift() ?? [];
        return (resolve: (v: unknown) => void) => resolve(rows);
      }
      if (!(prop in target)) target[prop as string] = () => self;
      return target[prop as string];
    },
  });
  return self as never;
}

const PROFILE_ROW = {
  userId: "u-peer",
  username: "peer",
  displayName: "Peer",
  avatarUrl: null,
  bio: null,
  isPrivate: false,
};

function dbWithChatAndTransfers(chatAt: unknown, transferAt: unknown) {
  return fakeDb([
    [{ conversationId: "c1", hiddenAt: null, at: chatAt }],
    [{ other: "u-peer", at: transferAt }],
    [],
    [{ conversationId: "c1", userId: "u-peer" }],
    [PROFILE_ROW],
  ]);
}

describe("listRecentContacts timestamp coercion", () => {
  it("sorts string timestamps without throwing", async () => {
    const users = await listRecentContacts(
      dbWithChatAndTransfers("2026-12-14T10:00:00.000Z", "2026-12-14T11:00:00.000Z"),
      { userId: "u-self", limit: 5 },
    );
    expect(users).toHaveLength(1);
    expect(users[0]?.username).toBe("peer");
  });

  it("sorts numeric epoch timestamps without throwing", async () => {
    const users = await listRecentContacts(dbWithChatAndTransfers(1797260000000, 1797261000000), {
      userId: "u-self",
      limit: 5,
    });
    expect(users).toHaveLength(1);
  });

  it("drops unparseable timestamps instead of crashing the sort", async () => {
    const users = await listRecentContacts(dbWithChatAndTransfers("not-a-date", null), {
      userId: "u-self",
      limit: 5,
    });
    expect(users).toHaveLength(0);
  });

  it("mixing driver-native Dates and raw strings orders by real time", async () => {
    const db = fakeDb([
      [{ conversationId: "c1", hiddenAt: null, at: "2026-12-14T10:00:00.000Z" }],
      [
        { other: "u-peer", at: new Date("2026-12-14T09:00:00.000Z") },
        { other: "u-other", at: "2026-12-14T12:00:00.000Z" },
      ],
      [],
      [{ conversationId: "c1", userId: "u-peer" }],
      [
        PROFILE_ROW,
        { ...PROFILE_ROW, userId: "u-other", username: "other" },
      ],
    ]);
    const users = await listRecentContacts(db, { userId: "u-self", limit: 5 });
    expect(users.map((u) => u.username)).toEqual(["other", "peer"]);
  });
});
