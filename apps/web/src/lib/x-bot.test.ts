import { describe, expect, it } from "vitest";
import { fetchXMentions, fetchXParentTweet, fetchXUserById, postXReply, xBotEnv } from "./x-bot";

const CREDS = { consumerKey: "ck", consumerSecret: "cs", token: "t", tokenSecret: "ts" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("xBotEnv", () => {
  const full = {
    X_BOT_USER_ID: "900",
    X_BOT_USERNAME: "FazerBot",
    X_CONSUMER_KEY: "ck",
    X_CONSUMER_SECRET: "cs",
    X_BOT_ACCESS_TOKEN: "t",
    X_BOT_ACCESS_TOKEN_SECRET: "ts",
  };

  it("is off when nothing is set, and refuses a half-finished setup", () => {
    expect(xBotEnv({})).toBeNull();
    expect(xBotEnv(full)?.X_BOT_USERNAME).toBe("FazerBot");
    expect(() => xBotEnv({ ...full, X_BOT_ACCESS_TOKEN_SECRET: undefined })).toThrow();
    expect(() => xBotEnv({ ...full, X_BOT_USERNAME: "@FazerBot" })).toThrow();
  });
});

describe("fetchXMentions", () => {
  it("reads replies with their author, the post they answer, and where to start next", async () => {
    const urls: URL[] = [];
    const fetchImpl = (async (input: URL) => {
      urls.push(input);
      return json({
        data: [
          {
            id: "61",
            author_id: "200",
            text: "@alice @FazerBot 5",
            conversation_id: "50",
            created_at: "2026-10-28T09:00:00.000Z",
            in_reply_to_user_id: "100",
            edit_history_tweet_ids: ["61"],
            referenced_tweets: [{ type: "replied_to", id: "50" }],
            entities: { mentions: [{ id: "100", username: "alice" }, { id: "900", username: "FazerBot" }] },
          },
          // Missing its author: dropped, since who wrote it is what the payment trusts.
          { id: "62", text: "@FazerBot 5", conversation_id: "50", created_at: "2026-10-28T09:00:00.000Z" },
        ],
        includes: {
          users: [
            { id: "200", username: "bob" },
            { id: "100", username: "alice" },
          ],
          tweets: [{ id: "50", author_id: "100", text: "gm", entities: { mentions: [] } }],
        },
        meta: { newest_id: "62", result_count: 2 },
      });
    }) as unknown as typeof fetch;

    const read = await fetchXMentions({ botUserId: "900", sinceId: "40", startTime: new Date(), bearer: "b", fetchImpl });
    expect(read.newestId).toBe("62");
    expect(read.posts).toEqual([
      {
        id: "61",
        authorId: "200",
        authorUsername: "bob",
        text: "@alice @FazerBot 5",
        conversationId: "50",
        createdAt: "2026-10-28T09:00:00.000Z",
        inReplyToUserId: "100",
        inReplyToUsername: "alice",
        repliedToId: "50",
        editHistoryIds: ["61"],
        mentionIds: ["100", "900"],
        mentions: [
          { id: "100", username: "alice" },
          { id: "900", username: "FazerBot" },
        ],
        referencedTypes: ["replied_to"],
        repliedTo: { id: "50", authorId: "100", mentionIds: [] },
      },
    ]);
    expect(urls[0].pathname).toBe("/2/users/900/mentions");
    expect(urls[0].searchParams.get("since_id")).toBe("40");
    expect(urls[0].searchParams.get("expansions")).toBeNull();
    expect(urls[0].searchParams.get("user.fields")).toBeNull();
  });

  it("parses zero-expansion mentions using entities.mentions and repliedToId", async () => {
    const fetchImpl = (async () =>
      json({
        data: [
          {
            id: "81",
            author_id: "200",
            text: "@alice @FazerBot send 5",
            conversation_id: "50",
            created_at: "2026-10-28T09:00:00.000Z",
            in_reply_to_user_id: "100",
            edit_history_tweet_ids: ["81"],
            referenced_tweets: [{ type: "replied_to", id: "50" }],
            entities: { mentions: [{ id: "100", username: "alice" }, { id: "900", username: "FazerBot" }] },
          },
        ],
        meta: { newest_id: "81" },
      })) as unknown as typeof fetch;

    const read = await fetchXMentions({ botUserId: "900", sinceId: "40", startTime: new Date(), bearer: "b", fetchImpl });
    expect(read.posts).toEqual([
      {
        id: "81",
        authorId: "200",
        authorUsername: null,
        text: "@alice @FazerBot send 5",
        conversationId: "50",
        createdAt: "2026-10-28T09:00:00.000Z",
        inReplyToUserId: "100",
        inReplyToUsername: "alice",
        repliedToId: "50",
        editHistoryIds: ["81"],
        mentionIds: ["100", "900"],
        mentions: [
          { id: "100", username: "alice" },
          { id: "900", username: "FazerBot" },
        ],
        referencedTypes: ["replied_to"],
        repliedTo: null,
      },
    ]);
  });

  it("starts from a time on the first read, follows pages, and fails loudly on errors", async () => {
    const pages = [json({ data: [], meta: { newest_id: "70", next_token: "p2" } }), json({ data: [], meta: {} })];
    const urls: URL[] = [];
    const fetchImpl = (async (input: URL) => {
      urls.push(input);
      return pages.shift()!;
    }) as unknown as typeof fetch;
    const start = new Date("2026-10-28T09:00:00.000Z");
    expect((await fetchXMentions({ botUserId: "900", sinceId: null, startTime: start, bearer: "b", fetchImpl })).newestId).toBe("70");
    expect(urls[0].searchParams.get("start_time")).toBe(start.toISOString());
    expect(urls[1].searchParams.get("pagination_token")).toBe("p2");

    const failing = (async () => json({}, 429)) as unknown as typeof fetch;
    await expect(fetchXMentions({ botUserId: "900", sinceId: null, startTime: start, bearer: "b", fetchImpl: failing })).rejects.toThrow(/429/);
  });
});

describe("postXReply", () => {
  it("replies in the thread with a signed request and returns the new post's ID", async () => {
    let seen: RequestInit | undefined;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen = init;
      return json({ data: { id: "77", text: "hi" } }, 201);
    }) as unknown as typeof fetch;
    expect(await postXReply({ credentials: CREDS, inReplyTo: "61", text: "hi", fetchImpl })).toBe("77");
    expect(JSON.parse(String(seen?.body))).toEqual({ text: "hi", reply: { in_reply_to_tweet_id: "61" } });
    expect(new Headers(seen?.headers).get("authorization")).toMatch(/^OAuth .*oauth_signature="/);
  });
});

describe("lazy X lookups", () => {
  it("fetches a parent tweet and user profile lazily, returning null on 404", async () => {
    const parent = await fetchXParentTweet({
      tweetId: "50",
      bearer: "b",
      fetchImpl: (async () =>
        json({
          data: { id: "50", author_id: "100", entities: { mentions: [{ id: "999", username: "other" }] } },
          includes: { users: [{ id: "100", username: "alice" }] },
        })) as unknown as typeof fetch,
    });
    expect(parent).toEqual({ id: "50", authorId: "100", authorUsername: "alice", mentionIds: ["999"] });
    expect(
      await fetchXParentTweet({
        tweetId: "50",
        bearer: "b",
        fetchImpl: (async () => json({}, 404)) as unknown as typeof fetch,
      }),
    ).toBeNull();

    const user = await fetchXUserById({
      userId: "100",
      bearer: "b",
      fetchImpl: (async () =>
        json({ data: { id: "100", username: "alice", created_at: "2020-01-01T00:00:00.000Z" } })) as unknown as typeof fetch,
    });
    expect(user).toEqual({ id: "100", username: "alice", createdAt: "2020-01-01T00:00:00.000Z" });
    expect(
      await fetchXUserById({
        userId: "100",
        bearer: "b",
        fetchImpl: (async () => json({}, 404)) as unknown as typeof fetch,
      }),
    ).toBeNull();
  });
});
