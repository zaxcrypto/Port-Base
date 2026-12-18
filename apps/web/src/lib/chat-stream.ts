export const CHAT_STREAM_MAX_DURATION_SEC = 200;
export const CHAT_STREAM_LIFETIME_MS = 180_000;
/** Zero-RPC keepalive comment interval; cheap, so it stays frequent enough to hold NATs open. */
export const CHAT_STREAM_HEARTBEAT_MS = 10_000;

export interface ChatStreamGateInput {
  isMinimalExtension: boolean;
  userId: string | null;
  isAppLocked: boolean;
  isVisible: boolean;
  isChatSurfaceOpen: boolean;
}

/**
 * Connects /api/chat/stream only when the user is signed in, unlocked, viewing a visible tab,
 * and actually on /chat or holding the Chat drawer open (never in background non-chat pages).
 */
export function shouldConnectChatStream(input: ChatStreamGateInput): boolean {
  return (
    !input.isMinimalExtension &&
    Boolean(input.userId) &&
    !input.isAppLocked &&
    input.isVisible &&
    input.isChatSurfaceOpen
  );
}

/**
 * Builds a bounded Server-Sent Events stream that closes gracefully before Vercel's hard timeout,
 * sends periodic keepalive comments, and tears down cleanly when the client aborts or cancels.
 */
export function createBoundedSseStream(opts: {
  signal: AbortSignal;
  lifetimeMs?: number;
  heartbeatMs?: number;
  onStart: (enqueue: (chunk: string) => void) => () => void;
}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const lifetimeMs = opts.lifetimeMs ?? CHAT_STREAM_LIFETIME_MS;
  const heartbeatMs = opts.heartbeatMs ?? CHAT_STREAM_HEARTBEAT_MS;

  let cleanupFn: (() => void) | null = null;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (opts.signal.aborted) {
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
        return;
      }

      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
      let unsubscribe: (() => void) | null = null;

      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat !== null) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (lifetimeTimer !== null) {
          clearTimeout(lifetimeTimer);
          lifetimeTimer = null;
        }
        opts.signal.removeEventListener("abort", cleanup);
        if (unsubscribe) {
          const fn = unsubscribe;
          unsubscribe = null;
          try {
            fn();
          } catch {
            // Non-fatal cleanup failure
          }
        }
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };

      cleanupFn = cleanup;
      opts.signal.addEventListener("abort", cleanup, { once: true });

      unsubscribe = opts.onStart(safeEnqueue);

      heartbeat = setInterval(() => {
        safeEnqueue(`: keepalive ${Date.now()}\n\n`);
      }, heartbeatMs);

      lifetimeTimer = setTimeout(() => {
        safeEnqueue(`event: close\ndata: {"reason":"reconnect"}\n\n`);
        cleanup();
      }, lifetimeMs);
    },
    cancel() {
      cleanupFn?.();
    },
  });
}
