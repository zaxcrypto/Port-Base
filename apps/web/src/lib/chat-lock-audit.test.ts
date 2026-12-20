import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const lockPinRoute = readFileSync(join(__dirname, "..", "app", "api", "chat", "settings", "lock-pin", "route.ts"), "utf8");
const logoutRoute = readFileSync(join(__dirname, "..", "app", "api", "auth", "logout", "route.ts"), "utf8");
const appLockLockRoute = readFileSync(join(__dirname, "..", "app", "api", "security", "app-lock", "lock", "route.ts"), "utf8");
const stateRoute = readFileSync(join(__dirname, "..", "app", "api", "chat", "conversations", "[id]", "state", "route.ts"), "utf8");
const messagesRoute = readFileSync(join(__dirname, "..", "app", "api", "chat", "conversations", "[id]", "messages", "route.ts"), "utf8");
const convsRoute = readFileSync(join(__dirname, "..", "app", "api", "chat", "conversations", "route.ts"), "utf8");
const profileRoute = readFileSync(join(__dirname, "..", "app", "api", "profile", "route.ts"), "utf8");
const chatContext = readFileSync(join(__dirname, "..", "features", "chat", "chat-context.tsx"), "utf8");
const pageView = readFileSync(join(__dirname, "..", "features", "chat", "chat-page-view.tsx"), "utf8");
const wizard = readFileSync(join(__dirname, "..", "features", "chat", "chat-settings-wizard.tsx"), "utf8");
const callsLib = readFileSync(join(__dirname, "chat-calls.ts"), "utf8");
const cronRoute = readFileSync(join(__dirname, "..", "app", "api", "cron", "payments", "route.ts"), "utf8");

describe("chat lock pin route hardening", () => {
  it("supports a lock action, mints the unlock cookie on verify, and unlocks chats on remove", () => {
    expect(lockPinRoute).toContain('z.object({ action: z.literal("lock") }).strict()');
    expect(lockPinRoute).toContain("buildChatLockSetCookieHeader(user.id)");
    expect(lockPinRoute).toContain("buildChatLockClearCookieHeader()");
    expect(lockPinRoute).toContain("set({ isLocked: false, updatedAt: new Date() })");
    expect(lockPinRoute).toContain("eq(chatParticipants.isLocked, true)");
  });

  it("handles action lock before the brute-force limiter and clears the cookie on set", () => {
    const lockAt = lockPinRoute.indexOf('parsed.data.action === "lock"');
    const limitAt = lockPinRoute.indexOf("limitRequest(`chat-lock-pin");
    expect(lockAt).toBeGreaterThan(-1);
    expect(limitAt).toBeGreaterThan(lockAt);
    // Every non-verify mutation path that returns settings clears the cookie.
    expect(lockPinRoute.match(/buildChatLockClearCookieHeader\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("clears fazer_chat_lock on sign-out and on App Lock", () => {
    expect(logoutRoute).toContain("buildChatLockClearCookieHeader()");
    expect(appLockLockRoute).toContain("buildChatLockClearCookieHeader()");
    expect(logoutRoute).toContain("clearAppLockCookieHeader()");
  });

  it("counts only failed PIN attempts against the strict 5-guess window", () => {
    expect(lockPinRoute).toContain("peekRateLimit(`chat-lock-pin-fail:${user.id}`, 5, 15 * 60_000)");
    expect(lockPinRoute).toContain("limitRequest(`chat-lock-pin-req:${user.id}`, 60, 15 * 60_000)");
    expect(lockPinRoute).not.toContain("chat-lock-pin:${user.id}`");
    // The fail counter is only incremented inside wrong-PIN branches.
    const increments = lockPinRoute.match(/countFailedAttempt\(\)/g) ?? [];
    expect(increments.length).toBe(4); // verify, remove, set(missing currentPin), set(wrong currentPin)
  });
});

describe("conversation state route chat lock pin gate", () => {
  it("rejects locking when the account has no Chat Lock PIN", () => {
    expect(stateRoute).toContain("data.isLocked === true && !selfRow.isLocked");
    expect(stateRoute).toContain('apiError(400, "CHAT_LOCK_PIN_REQUIRED"');
  });
});

describe("messages route chat lock enforcement", () => {
  it("gates GET behind app lock and the chat-lock cookie for locked conversations", () => {
    expect(messagesRoute).toContain("requireAppLockReadAccess(db(), request, user.id)");
    expect(messagesRoute).toContain("participant.isLocked && mySettings.hasLockPin");
    expect(messagesRoute).toContain('apiError(423, "CHAT_LOCKED"');
  });

  it("suppresses muted peer notifications and redacts locked ones", () => {
    expect(messagesRoute).toContain("!peerRow?.isMuted");
    expect(messagesRoute).toContain('"New locked message"');
    expect(messagesRoute).toContain('lockedForPeer ? "Fazer" : senderName');
    expect(messagesRoute).toContain('parsed.data.kind === "payment"');
    expect(messagesRoute).toContain("peerSettings.paymentNotifications !== false");
    expect(messagesRoute).toContain('sender: { id: user.id, name: senderName, avatar: senderProfile?.avatarUrl ?? null }');
  });
});

describe("conversations route locked previews", () => {
  it("redacts latestMessage for locked chats without the unlock cookie", () => {
    expect(convsRoute).toContain("verifyChatLockCookie(readChatLockCookie(request), user.id)");
    expect(convsRoute).toContain("part.isLocked && !chatLockUnlocked");
  });

  it("labels mainnet payment previews as Base", () => {
    expect(convsRoute).toContain('tr.networkMode === "testnet" ? "Arc Testnet" : "Base"');
    expect(convsRoute).not.toContain('"Arc Testnet" : "Arc"');
  });
});

describe("profile and chat live propagation", () => {
  it("publishes profile:updated to all chat peers after PUT /api/profile", () => {
    expect(profileRoute).toContain('"profile:updated"');
    expect(profileRoute).toContain("publishChatEvent(database, [user.id, ...peerIds]");
  });

  it("updates friend name/avatar/bio on profile:updated and sender meta on message:new", () => {
    expect(chatContext).toContain('payload.type === "profile:updated" && payload.userId');
    expect(chatContext).toContain("const liveSender = payload.data?.sender");
    expect(chatContext).toContain("friend: row.friend");
  });

  it("coalesces read/delivered receipts into a 400ms trailing flush", () => {
    expect(chatContext).toContain("receiptFlushTimersRef");
    expect(chatContext).toContain('pending?.action === "read" || action === "read" ? "read" : "delivered"');
    expect(chatContext).toContain("}, 400);");
  });
});

describe("chat page view lock gating", () => {
  it("routes PIN-less lock attempts to Chat Lock settings instead of locking", () => {
    expect(pageView).toContain('toast.info("Set up a Chat Lock PIN first")');
    expect(pageView).toContain('toast.info("Set up a Chat Lock PIN to use Locked Chats")');
    expect(pageView).toContain("openChatLockSettings");
    expect(pageView).toContain('setChatSettingsInitialView("chat-lock")');
  });

  it("seals the locked folder on visibility loss or folder switch and refreshes after unlock", () => {
    expect(pageView).toContain('document.addEventListener("visibilitychange", onVisibility)');
    expect(pageView).toContain("void lockChatFolder()");
    expect(pageView).toContain("void refreshConversations()");
    expect(pageView).toContain("initialView={chatSettingsInitialView}");
  });

  it("routes row-menu unlocks through the PIN gate with an inline lockPin", () => {
    expect(pageView).toContain("pendingUnlockConvId");
    expect(pageView).toContain("{ isLocked: false, lockPin: lockGatePin }");
    expect(pageView).toContain('setLockGateError(res.status === 403 ? "Incorrect Chat Lock PIN."');
  });
});

describe("chat settings wizard", () => {
  it("supports initialView, currentPin, remove PIN, numeric PIN inputs, and token colors", () => {
    expect(wizard).toContain('initialView?: "root" | "chat-lock"');
    expect(wizard).toContain("removeChatLockPin");
    expect(wizard).toContain("Current PIN");
    expect(wizard).toContain("Remove Chat Lock PIN");
    expect(wizard).toContain('"4 to 8 digit PIN"');
    expect(wizard).toContain('inputMode="numeric"');
    expect(wizard).not.toContain("#0066ff");
    expect(wizard).not.toContain("#0055d4");
    expect(wizard).not.toContain("Under Construction");
    expect(wizard).toContain("separate from your 6-digit Encrypted Backup PIN");
    expect(wizard).toContain("bg-theme-btn");
    expect(wizard).not.toContain("In-Chat Payments");
    expect(wizard).not.toContain('currentView === "payments"');
  });
});

describe("calls and cron", () => {
  it("skips the incoming-call OS push when call notifications are off", () => {
    expect(callsLib).toContain("calleeSettings.callNotifications !== false");
  });

  it("matches allowedCallerHandles case-insensitively", () => {
    expect(callsLib).toContain("`@${callerProfile.username.toLowerCase()}`");
  });

  it("purges expired chat messages in the cron pass", () => {
    expect(cronRoute).toContain("expiredChatMessagesDeleted");
    expect(cronRoute).toContain("lt(chatMessages.expiresAt, new Date())");
  });
});
