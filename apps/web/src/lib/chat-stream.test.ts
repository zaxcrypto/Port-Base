import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CHAT_STREAM_HEARTBEAT_MS, CHAT_STREAM_LIFETIME_MS, createBoundedSseStream, shouldConnectChatStream } from "./chat-stream";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("chat-stream bounded lifecycle and mount gating", () => {
  it("connects only when authenticated, unlocked, visible, non-minimal, and viewing chat", () => {
    const base = {
      isMinimalExtension: false,
      userId: "user_1",
      isAppLocked: false,
      isVisible: true,
      isChatSurfaceOpen: true,
    };
    expect(shouldConnectChatStream(base)).toBe(true);
    expect(shouldConnectChatStream({ ...base, userId: null })).toBe(false);
    expect(shouldConnectChatStream({ ...base, isAppLocked: true })).toBe(false);
    expect(shouldConnectChatStream({ ...base, isVisible: false })).toBe(false);
    expect(shouldConnectChatStream({ ...base, isMinimalExtension: true })).toBe(false);
    expect(shouldConnectChatStream({ ...base, isChatSurfaceOpen: false })).toBe(false);
  });

  it("closes gracefully at lifetimeMs with event: close and invokes unsubscribe once", async () => {
    const controller = new AbortController();
    const unsubscribe = vi.fn();
    const stream = createBoundedSseStream({
      signal: controller.signal,
      lifetimeMs: 25,
      heartbeatMs: 100,
      onStart(enqueue) {
        enqueue("event: connected\ndata: {}\n\n");
        return unsubscribe;
      },
    });

    const reader = stream.getReader();
    const chunks: string[] = [];
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value));
    }

    const joined = chunks.join("");
    expect(joined).toContain("event: connected");
    expect(joined).toContain("event: close");
    expect(joined).toContain('"reason":"reconnect"');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("aborts immediately when signal aborts and cleans up once", async () => {
    const controller = new AbortController();
    const unsubscribe = vi.fn();
    const stream = createBoundedSseStream({
      signal: controller.signal,
      lifetimeMs: 5_000,
      heartbeatMs: 5_000,
      onStart(enqueue) {
        enqueue("event: connected\ndata: {}\n\n");
        return unsubscribe;
      },
    });

    const reader = stream.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    controller.abort();
    const second = await reader.read();
    expect(second.done).toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("handles an already-aborted signal without starting listeners or timers", async () => {
    const controller = new AbortController();
    controller.abort();
    const onStart = vi.fn(() => () => {});
    const stream = createBoundedSseStream({
      signal: controller.signal,
      onStart,
    });
    const reader = stream.getReader();
    const res = await reader.read();
    expect(res.done).toBe(true);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("bounds Fluid Compute routes with maxDuration = 10 and wires ETag/304 short-circuiting", () => {
    for (const rel of [
      "src/app/api/chat/calls/active/route.ts",
      "src/app/api/notifications/latest/route.ts",
      "src/app/api/extension/sync/route.ts",
      "src/app/api/wallet/route.ts",
      "src/app/api/me/route.ts",
    ]) {
      expect(read(rel), rel).toContain("export const maxDuration = 10");
    }
    expect(read("src/app/api/chat/calls/active/route.ts")).toContain("respondWithEtag");
    expect(read("src/features/chat/chat-context.tsx")).toContain("shouldConnectChatStream");
  });

  it("rotates the chat stream at 180s under a 200s duration budget", () => {
    expect(CHAT_STREAM_LIFETIME_MS).toBe(180_000);
    expect(CHAT_STREAM_HEARTBEAT_MS).toBe(10_000);
    const route = read("src/app/api/chat/stream/route.ts");
    expect(route).toContain("export const maxDuration = 200");
    expect(route).toContain("presenceConnect");
    expect(route).toContain("presenceDisconnect");
  });
});
