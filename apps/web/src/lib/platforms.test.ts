import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cleanUsername,
  isPlatformSunset,
  isPlatformTemporarilyDisabled,
  linkRecipient,
  notFoundText,
  PLATFORMS,
  PLATFORM_INFO,
  SUNSET_PLATFORMS,
  atHandle,
  typedRecipient,
  type Platform,
} from "./platforms";

describe("linkRecipient", () => {
  it("reads a link without a platform as X, as links from before other platforms are", () => {
    expect(linkRecipient(null, "@jack")).toEqual({ platform: "x", handle: "jack" });
    expect(linkRecipient(null, null)).toEqual({ platform: "x", handle: "" });
  });

  it("cleans the name the way that platform writes it", () => {
    expect(linkRecipient("farcaster", "@Alice")).toEqual({ platform: "farcaster", handle: "alice" });
    expect(linkRecipient("github", "octocat")).toEqual({ platform: "github", handle: "octocat" });
    expect(linkRecipient("discord", "<@80351110224678912>")).toEqual({ platform: "discord", handle: "80351110224678912" });
  });

  it("names nobody for a platform this site doesn't know, rather than the same name on X", () => {
    for (const platform of ["myspace", "", "X", "toString"]) {
      expect(linkRecipient(platform, "jack")).toEqual({ platform: "x", handle: "" });
    }
  });
});

describe("sunset platforms", () => {
  it("sunsets Farcaster: out of pickers and send/claim/resolve, but still a valid platform for history rows", () => {
    expect(SUNSET_PLATFORMS.has("farcaster")).toBe(true);
    expect(isPlatformSunset("farcaster")).toBe(true);
    expect(isPlatformTemporarilyDisabled("farcaster")).toBe(true);
    // Legacy rows keep typechecking and rendering.
    expect(PLATFORMS).toContain("farcaster");
    expect(PLATFORM_INFO.farcaster.name).toBe("Farcaster");
    expect(PLATFORM_INFO.farcaster.signIn).toBe("farcaster");
  });

  it("leaves the five live platforms untouched", () => {
    for (const platform of ["x", "telegram", "discord", "github", "google"] as const) {
      expect(isPlatformSunset(platform)).toBe(false);
      expect(isPlatformTemporarilyDisabled(platform)).toBe(false);
    }
  });

  it("has the send and resolve routes reject it like a disabled platform", () => {
    const sendSrc = readFileSync(resolve(process.cwd(), "src/app/api/send/route.ts"), "utf8");
    expect(sendSrc).toContain("isPlatformTemporarilyDisabled(parsed.data.platform)");
    const resolveSrc = readFileSync(resolve(process.cwd(), "src/app/api/resolve/[platform]/route.ts"), "utf8");
    expect(resolveSrc).toContain("isPlatformTemporarilyDisabled(platform)");
  });

  it("offers only X, Telegram, Discord, GitHub and Google in the send wizard's platform picker", () => {
    const src = readFileSync(resolve(process.cwd(), "src/app/(app)/send/send-wizard.tsx"), "utf8");
    expect(src).not.toMatch(/id:\s*"farcaster"/);
    const claimSrc = readFileSync(resolve(process.cwd(), "src/app/claim/claim-flow.tsx"), "utf8");
    expect(claimSrc).not.toMatch(/id:\s*"farcaster"/);
  });
});

describe("notFoundText", () => {
  it("says no account has it, on platforms that look anyone up", () => {
    expect(notFoundText("x")).toBe("No X account has this handle.");
    expect(notFoundText("discord", { bot: "FazerBot", amount: "50" })).toBe("No Discord account has this user ID.");
  });

  it("on Telegram, says the bot hasn't met them, with the bot to start and the amount being sent", () => {
    expect(notFoundText("telegram", { bot: "fazerpro_bot", amount: "50" })).toBe(
      "Fazer's bot hasn't met them yet. Ask them to open t.me/fazerpro_bot and tap Start, or in a group with the bot, reply to their message with /pay 50.",
    );
    expect(notFoundText("telegram")).toBe(
      "Fazer's bot hasn't met them yet. Ask them to open a chat with the Fazer bot and tap Start, or in a group with the bot, reply to their message with /pay and the amount.",
    );
  });

  it("gives the field under it a shorter error, not the same sentence again", () => {
    const field = PLATFORM_INFO.telegram.unseen?.field;
    expect(field).toBe("Fazer can't pay this Telegram account until its bot has met them.");
    expect(notFoundText("telegram")).not.toContain(field);
  });
});

describe("cleanUsername (one normalization for every surface)", () => {
  const table: [Platform, string, string][] = [
    ["google", "alex@gmail.com", "alex@gmail.com"],
    ["google", "@alex@gmail.com", "alex@gmail.com"],
    ["google", "  @Alex.Smith@Gmail.COM ", "alex.smith@gmail.com"],
    ["telegram", "@Alice_Bob", "Alice_Bob"],
    ["telegram", "5513112588", "5513112588"],
    ["x", "@Jack", "Jack"],
    ["github", "@Octo-Cat", "Octo-Cat"],
    ["discord", "<@80351110224678912>", "80351110224678912"],
    ["discord", "@someone", "someone"],
    ["farcaster", "@Dwr", "dwr"],
  ];
  it.each(table)("%s %j -> %j", (platform, raw, expected) => {
    const clean = cleanUsername(platform, raw);
    expect(clean).toBe(expected);
    expect(cleanUsername(platform, clean)).toBe(clean);
  });
  it("strips only one leading @ and never prefixes an email on display", () => {
    expect(cleanUsername("google", "@@a@gmail.com")).toBe("@a@gmail.com");
    expect(typedRecipient("google", "alex@gmail.com")).toBe("alex@gmail.com");
    expect(atHandle("google", "alex@gmail.com")).toBe("alex@gmail.com");
  });
});
