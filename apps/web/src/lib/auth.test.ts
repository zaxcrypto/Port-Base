import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { authEnv, createAuth } from "./auth";

const VALID = {
  BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
  BETTER_AUTH_URL: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "secret",
};

describe("authEnv", () => {
  it("accepts a complete configuration", () => {
    expect(authEnv(VALID)).toEqual(VALID);
  });

  it("fails closed when a value is missing", () => {
    for (const key of Object.keys(VALID)) {
      const env: Record<string, string | undefined> = { ...VALID, [key]: undefined };
      expect(() => authEnv(env), key).toThrow();
    }
  });

  it("rejects a short secret", () => {
    expect(() => authEnv({ ...VALID, BETTER_AUTH_SECRET: "too-short" })).toThrow();
  });

  it("requires https outside local development", () => {
    expect(() => authEnv({ ...VALID, BETTER_AUTH_URL: "http://dotspay.app" })).toThrow(/https/);
    expect(authEnv({ ...VALID, BETTER_AUTH_URL: "https://dotspay.app" }).BETTER_AUTH_URL).toBe("https://dotspay.app");
  });
});

describe("Better Auth's rate limit", () => {
  // /ok reads nothing from the database, so a stand-in is enough.
  const auth = createAuth({ db: {} as Database, env: VALID });
  const ok = (ip: string) => auth.handler(new Request("http://localhost:3000/api/auth/ok", { headers: { "x-real-ip": ip } }));

  it("counts each caller by X-Real-IP, not all callers together", async () => {
    for (let i = 0; i < 100; i++) expect((await ok("198.51.100.1")).status).toBe(200);
    expect((await ok("198.51.100.1")).status).toBe(429);
    expect((await ok("198.51.100.2")).status).toBe(200);
  });
});
