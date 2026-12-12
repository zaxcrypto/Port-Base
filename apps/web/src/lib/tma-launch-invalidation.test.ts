import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { verifyTmaLaunchMs } from "@/lib/telegram";

const BOT_TOKEN = "123456789:AABBCCDDEEFFaabbccddeeff00112233zz";

function makeInitData(authDateS: number, botToken = BOT_TOKEN): string {
  const fields: Record<string, string> = {
    auth_date: String(authDateS),
    user: JSON.stringify({ id: 777000111, first_name: "Tma" }),
  };
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe("verifyTmaLaunchMs", () => {
  it("returns the HMAC-verified launch timestamp in milliseconds", () => {
    const nowS = Math.floor(Date.now() / 1000);
    expect(verifyTmaLaunchMs(makeInitData(nowS), { botToken: BOT_TOKEN })).toBe(nowS * 1000);
  });

  it("still verifies launches older than the 10-minute auth replay window", () => {
    // Launch timestamps are not authentication: proof of a 45-minute-old launch is exactly what
    // App Lock launch-invalidation needs mid-session, long after miniAppTelegramUserId rejects it.
    const staleS = Math.floor(Date.now() / 1000) - 45 * 60;
    expect(verifyTmaLaunchMs(makeInitData(staleS), { botToken: BOT_TOKEN })).toBe(staleS * 1000);
  });

  it("rejects forged signatures, tampered timestamps and future dates", () => {
    const nowS = Math.floor(Date.now() / 1000);
    expect(verifyTmaLaunchMs(makeInitData(nowS, "987654321:AAOtherBotTokenForTests1234"), { botToken: BOT_TOKEN })).toBeNull();
    expect(verifyTmaLaunchMs(makeInitData(nowS + 3600), { botToken: BOT_TOKEN })).toBeNull();
    expect(verifyTmaLaunchMs("garbage", { botToken: BOT_TOKEN })).toBeNull();
    expect(verifyTmaLaunchMs(null, { botToken: BOT_TOKEN })).toBeNull();
  });
});

describe("TMA launch invalidation wiring", () => {
  it("the status route voids unlock cookies minted before the verified launch", () => {
    const src = readFileSync(join(process.cwd(), "src", "app", "api", "security", "app-lock", "status", "route.ts"), "utf8");
    expect(src).toContain("verifyTmaLaunchMs");
    expect(src).toContain("x-fazer-tma-init-data");
    expect(src).toContain("proof.issuedAt <= tmaLaunchMs");
  });

  it("the gate sends the launch proof on both the initial check and rechecks", () => {
    const src = readFileSync(join(process.cwd(), "src", "components", "app-lock-gate.tsx"), "utf8");
    const statusFetches = src.split("/api/security/app-lock/status").length - 1;
    const launchHeaders = src.split("headers: tmaLaunchProofHeaders()").length - 1;
    expect(statusFetches).toBeGreaterThanOrEqual(2);
    expect(launchHeaders).toBeGreaterThanOrEqual(2);
  });

  it("the launch proof header helper caps size and stays empty outside Telegram", () => {
    const src = readFileSync(join(process.cwd(), "src", "lib", "telegram-web-app.ts"), "utf8");
    expect(src).toContain("export function tmaLaunchProofHeaders");
    expect(src).toContain("initData.length > 8192");
  });
});
