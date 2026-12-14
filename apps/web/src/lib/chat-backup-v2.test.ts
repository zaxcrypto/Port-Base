import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateIdentityKeyPair, unwrapPrivateKeyWithPin, wrapPrivateKeyWithPin } from "./chat-crypto";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");

describe("v2 server-peppered backup wrapping", () => {
  it("v2 round-trips with pin and pepper", async () => {
    const pair = await generateIdentityKeyPair();
    const backup = await wrapPrivateKeyWithPin(pair.privateKeyJwk, "424242", 100_000, "a".repeat(64));
    expect(backup.kdfVersion).toBe(2);
    const unwrapped = await unwrapPrivateKeyWithPin(backup, "424242", "a".repeat(64));
    expect(unwrapped.d).toBe(pair.privateKeyJwk.d);
  });

  it("v2 refuses the right PIN with the wrong pepper, and vice versa", async () => {
    const pair = await generateIdentityKeyPair();
    const backup = await wrapPrivateKeyWithPin(pair.privateKeyJwk, "424242", 100_000, "a".repeat(64));
    await expect(unwrapPrivateKeyWithPin(backup, "424242", "b".repeat(64))).rejects.toThrow("INVALID_PIN");
    await expect(unwrapPrivateKeyWithPin(backup, "000000", "a".repeat(64))).rejects.toThrow("INVALID_PIN");
    // No pepper at all means the v1 input, which can never match a v2 wrap.
    await expect(unwrapPrivateKeyWithPin(backup, "424242")).rejects.toThrow("INVALID_PIN");
  });

  it("v1 backups keep unwrapping bare, exactly as older clients wrote them", async () => {
    const pair = await generateIdentityKeyPair();
    const backup = await wrapPrivateKeyWithPin(pair.privateKeyJwk, "424242", 100_000);
    expect(backup.kdfVersion).toBe(1);
    const unwrapped = await unwrapPrivateKeyWithPin(backup, "424242");
    expect(unwrapped.d).toBe(pair.privateKeyJwk.d);
    // A stray pepper must not change the v1 path.
    const again = await unwrapPrivateKeyWithPin({ ...backup, kdfVersion: undefined }, "424242", "a".repeat(64));
    expect(again.d).toBe(pair.privateKeyJwk.d);
  });
});

describe("backup-pepper endpoint", () => {
  afterEach(() => {
    vi.doUnmock("next/server");
    vi.doUnmock("@/lib/session");
    vi.doUnmock("@/lib/rate-limit");
    vi.resetModules();
    delete process.env.CHAT_BACKUP_PEPPER;
  });

  async function loadRoute() {
    vi.resetModules();
    vi.doMock("next/server", () => ({ connection: async () => {} }));
    vi.doMock("@/lib/session", () => ({ requireUser: async () => ({ id: "user-abc" }) }));
    vi.doMock("@/lib/rate-limit", () => ({ limitRequest: async () => null }));
    return await import("../app/api/chat/keys/backup-pepper/route");
  }

  it("returns a per-user HMAC, never the raw secret", async () => {
    process.env.CHAT_BACKUP_PEPPER = "test-secret-test-secret-test-secret-32";
    const { POST } = await loadRoute();
    const res = await POST();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pepper: string };
    expect(body.pepper).toMatch(/^[0-9a-f]{64}$/);
    expect(body.pepper).not.toBe(process.env.CHAT_BACKUP_PEPPER);
    // Deterministic per user: the same user always unwraps their backups.
    const again = await POST();
    expect(((await again.json()) as { pepper: string }).pepper).toBe(body.pepper);
  });

  it("different users get different peppers", async () => {
    process.env.CHAT_BACKUP_PEPPER = "test-secret-test-secret-test-secret-32";
    vi.resetModules();
    vi.doMock("next/server", () => ({ connection: async () => {} }));
    vi.doMock("@/lib/rate-limit", () => ({ limitRequest: async () => null }));
    vi.doMock("@/lib/session", () => ({ requireUser: async () => ({ id: "user-one" }) }));
    const one = await (await import("../app/api/chat/keys/backup-pepper/route")).POST();
    vi.resetModules();
    vi.doMock("next/server", () => ({ connection: async () => {} }));
    vi.doMock("@/lib/rate-limit", () => ({ limitRequest: async () => null }));
    vi.doMock("@/lib/session", () => ({ requireUser: async () => ({ id: "user-two" }) }));
    const two = await (await import("../app/api/chat/keys/backup-pepper/route")).POST();
    const a = (await one.json()) as { pepper: string };
    const b = (await two.json()) as { pepper: string };
    expect(a.pepper).not.toBe(b.pepper);
  });
});

describe("backup storage carries the KDF version end to end", () => {
  it("schema, routes and client all thread kdfVersion", () => {
    const schema = read("../db/schema.ts");
    expect(schema).toContain('kdfVersion: integer("kdf_version")');

    const keys = read("../app/api/chat/keys/route.ts");
    expect(keys).toContain("kdfVersion: z.union([z.literal(1), z.literal(2)]).optional()");
    expect(keys).toContain("kdfVersion: chatKeyBackups.kdfVersion");

    const reset = read("../app/api/chat/keys/reset/route.ts");
    expect(reset).toContain("kdfVersion");

    const client = read("../features/chat/chat-context.tsx");
    // New backups are always v2: every wrap site passes the pepper.
    const wraps = client.match(/wrapPrivateKeyWithPin\([^)]*pepper\)/g) ?? [];
    expect(wraps.length).toBeGreaterThanOrEqual(3);
    // v1 backups are re-wrapped after a successful unlock.
    expect(client).toContain("backup.kdfVersion !== 2");
  });
});
