import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), "src", rel), "utf8");

describe("Privacy and Chat Lock audit fixes (#146, #147, #152, #153)", () => {
  it("#152: Telegram /getuserid skips private profiles", () => {
    const bot = readSrc("lib/telegram-bot.ts");
    expect(bot).toContain("isPrivate: profiles.isPrivate");
    expect(bot).toContain("if (!profile || profile.isPrivate) return null;");
  });

  it("#147: hydrateChatPeers masks displayName, custom avatar, and bio for private profiles", () => {
    const chatServer = readSrc("lib/chat-server.ts");
    expect(chatServer).toContain("const isPrivateProfile = prof?.isPrivate === true;");
    expect(chatServer).toContain("bio: isPrivateProfile ? null : (prof?.bio ?? null)");
  });

  it("#153: blocked users cannot edit or pin messages and route enforces App Lock", () => {
    const msgRoute = readSrc("app/api/chat/conversations/[id]/messages/[messageId]/route.ts");
    expect(msgRoute).toContain("requireAppLockReadAccess(database, request, user.id)");
    expect(msgRoute).toContain("You cannot edit messages in a blocked conversation");
    expect(msgRoute).toContain("You cannot pin messages in a blocked conversation");
  });

  it("#146: chat/keys/reset enforces App Lock, checks Chat Lock PIN, and never wipes chatLockPinHash", () => {
    const resetRoute = readSrc("app/api/chat/keys/reset/route.ts");
    expect(resetRoute).toContain("requireAppLockReadAccess(database, request, user.id)");
    expect(resetRoute).toContain("CHAT_LOCK_PIN_REQUIRED");
    expect(resetRoute).not.toContain("chatLockPinHash: null");

    expect(readSrc("app/api/chat/keys/route.ts")).toContain("requireAppLockReadAccess(database, request, user.id)");
    expect(readSrc("app/api/chat/keys/backup-pepper/route.ts")).toContain(
      "requireAppLockReadAccess(db(), request, user.id)",
    );
  });
});
