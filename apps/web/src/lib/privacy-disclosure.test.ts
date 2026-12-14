import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canExposeWalletAddress } from "./profiles";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");

describe("canExposeWalletAddress", () => {
  it("exposes the address only for public profiles with the wallet toggle on", () => {
    expect(canExposeWalletAddress({ isPrivate: false, walletPublic: true })).toBe(true);
    expect(canExposeWalletAddress({ isPrivate: false, walletPublic: false })).toBe(false);
    expect(canExposeWalletAddress({ isPrivate: false })).toBe(false);
    expect(canExposeWalletAddress({ isPrivate: true, walletPublic: true })).toBe(false);
    expect(canExposeWalletAddress({ isPrivate: true, walletPublic: false })).toBe(false);
    expect(canExposeWalletAddress(null)).toBe(false);
    expect(canExposeWalletAddress(undefined)).toBe(false);
  });
});

describe("send routes strip recipient wallet addresses for private recipients", () => {
  it("POST /api/send/fazer omits recipientAddress in both the live and idempotent-replay responses", () => {
    const route = read("../app/api/send/fazer/route.ts");
    expect(route).toContain("canExposeWalletAddress(recipient)");
    // Both response surfaces (live + idempotent replay) gate the address behind visibility,
    // while the DB insert and quote inputs legitimately keep using the raw address internally.
    expect((route.match(/recipientAddressVisible \? \{ recipientAddress:/g) ?? []).length).toBe(2);
  });

  it("base asset sends route the receipt through the same visibility gate", () => {
    const lib = read("base-asset-send.ts");
    expect(lib).toContain("canExposeWalletAddress(recipient)");
    expect(lib).not.toMatch(/recipientUsername: recipient\.username, recipientAddress: destAddress/);
  });
});

describe("block list minimizes private profile metadata", () => {
  it("the blocks endpoint strips name/avatar for private accounts and never returns bio", () => {
    const route = read("../app/api/chat/blocks/route.ts");
    expect(route).toContain("isPrivate: profiles.isPrivate");
    expect(route).toContain("name: null");
    expect(route).toContain("avatar: null");
    expect(route).not.toMatch(/bio:/);
  });

  it("the client falls back to the handle when a private row has no name", () => {
    const wizard = read("../features/chat/chat-settings-wizard.tsx");
    expect(wizard).toContain("item.name ?? item.handle");
  });
});
