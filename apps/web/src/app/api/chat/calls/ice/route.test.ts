import { afterEach, describe, expect, it } from "vitest";
import { fetchIceServers } from "./route";

const ENV_KEYS = ["CLOUDFLARE_TURN_KEY_ID", "CLOUDFLARE_TURN_API_TOKEN"] as const;
const savedEnv = { ...process.env };

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("chat calls ice route", () => {
  it("fails closed when Cloudflare TURN env is missing", async () => {
    delete process.env.CLOUDFLARE_TURN_KEY_ID;
    delete process.env.CLOUDFLARE_TURN_API_TOKEN;
    await expect(fetchIceServers()).rejects.toThrow("MISSING_TURN_ENV");

    process.env.CLOUDFLARE_TURN_KEY_ID = "key-id";
    await expect(fetchIceServers()).rejects.toThrow("MISSING_TURN_ENV");
  });

  it("parses the Cloudflare response and drops :53 urls", async () => {
    process.env.CLOUDFLARE_TURN_KEY_ID = "key-id";
    process.env.CLOUDFLARE_TURN_API_TOKEN = "token-123";
    const calls: { url: string; auth?: string }[] = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: (init?.headers as Record<string, string>)?.authorization });
      return new Response(
        JSON.stringify({
          iceServers: [
            { urls: ["stun:stun.cloudflare.com:3478"], username: undefined, credential: undefined },
            { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp"], username: "u", credential: "c" },
            { urls: "turn:turn.cloudflare.com:53?transport=tcp", username: "u", credential: "c" },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const { iceServers } = await fetchIceServers(mockFetch);
    expect(calls[0].url).toBe("https://rtc.live.cloudflare.com/v1/turn/keys/key-id/credentials/generate-ice-servers");
    expect(calls[0].auth).toBe("Bearer token-123");
    expect(iceServers).toHaveLength(2);
    expect(iceServers[0].urls).toEqual("stun:stun.cloudflare.com:3478");
    expect(iceServers[1].urls).toEqual("turn:turn.cloudflare.com:3478?transport=udp");
    expect(JSON.stringify(iceServers)).not.toContain(":53");
  });

  it("rejects when Cloudflare errors", async () => {
    process.env.CLOUDFLARE_TURN_KEY_ID = "key-id";
    process.env.CLOUDFLARE_TURN_API_TOKEN = "token";
    const mockFetch = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await expect(fetchIceServers(mockFetch)).rejects.toThrow("TURN_CREDENTIALS_FAILED");
  });
});
