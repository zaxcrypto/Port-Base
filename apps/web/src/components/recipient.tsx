"use client";

import { useEffect, useRef, useState } from "react";
import { extensionFetch } from "@/lib/extension-bridge";
import { networkModeHeaders } from "@/lib/network-mode-client";
import { HANDLE_PATTERNS, type Platform } from "@/lib/platforms";
import { isMissingHandle, toXProfile, unseenBot, type XProfile } from "@/lib/x-profile";

export type XLookup =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "found"; profile: XProfile }
  /**
   * The platform has no account with this handle, so a payment to it would be refused. On Telegram it
   * means the bot hasn't met them, and `bot` is its username, to tell them where to start it.
   */
  | { status: "missing"; bot: string | null }
  /** The lookup isn't available yet or found nothing; Fazer checks the handle again when you send. */
  | { status: "unknown" };

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(!signal?.aborted);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Fetches `/api/resolve/[platform]` and retries once on transient auth/network/5xx
 * races (such as an extension modal resolving before session/storage hydration settles).
 */
export async function fetchSocialLookup(
  platform: Platform,
  handle: string,
  options?: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    retryDelayMs?: number;
  },
): Promise<XLookup> {
  const fetchImpl = options?.fetchImpl ?? extensionFetch;
  const signal = options?.signal;
  const retryDelayMs = options?.retryDelayMs ?? 350;
  const url = `/api/resolve/${platform}?handle=${encodeURIComponent(handle)}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) return { status: "unknown" };
    try {
      const res = await fetchImpl(url, { signal, cache: "no-store", headers: networkModeHeaders() });
      const body: unknown = await res.json().catch(() => null);
      const profile = toXProfile(res.status, body);
      if (profile) return { status: "found", profile };
      if (isMissingHandle(res.status, body)) return { status: "missing", bot: unseenBot(body) };
      const transient = res.status === 401 || res.status === 429 || res.status >= 500;
      if (!transient || attempt === 1) return { status: "unknown" };
    } catch {
      if (attempt === 1 || signal?.aborted) return { status: "unknown" };
    }
    const ok = await waitWithAbort(retryDelayMs, signal);
    if (!ok) return { status: "unknown" };
  }

  return { status: "unknown" };
}

/**
 * Looks a handle up through Fazer (`GET /api/resolve/[platform]`) once typing pauses. Idle until the
 * handle is valid on its platform.
 */
export function useXProfile(
  handle: string,
  platform: Platform = "x",
  options?: { deferUntilPaint?: boolean; enabled?: boolean; retryNonce?: number },
): XLookup {
  const valid = HANDLE_PATTERNS[platform].test(handle);
  const enabled = options?.enabled !== false;
  const deferUntilPaint = options?.deferUntilPaint ?? false;
  const retryNonce = options?.retryNonce ?? 0;
  const [authEpoch, setAuthEpoch] = useState(0);
  const key = `${platform}:${handle}:${retryNonce}:${authEpoch}`;
  const [result, setResult] = useState<{ key: string; lookup: XLookup } | null>(null);
  const currentLookup = result?.key === key ? result.lookup : null;
  const lookupStatusRef = useRef<XLookup["status"]>(!valid ? "idle" : !enabled ? "loading" : (currentLookup?.status ?? "loading"));

  useEffect(() => {
    lookupStatusRef.current = !valid ? "idle" : !enabled ? "loading" : (currentLookup?.status ?? "loading");
  }, [valid, enabled, currentLookup]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onSignedIn = () => {
      if (lookupStatusRef.current === "unknown") {
        setAuthEpoch((n) => n + 1);
      }
    };
    window.addEventListener("fazer:session-signed-in", onSignedIn);
    return () => window.removeEventListener("fazer:session-signed-in", onSignedIn);
  }, []);

  useEffect(() => {
    if (!valid || !enabled) return;
    const controller = new AbortController();
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;

    const run = async () => {
      const lookup = await fetchSocialLookup(platform, handle, { signal: controller.signal });
      if (!cancelled && !controller.signal.aborted) {
        setResult({ key, lookup });
      }
    };

    if (deferUntilPaint && typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (!cancelled) void run();
        });
      });
    } else {
      void run();
    }

    return () => {
      cancelled = true;
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      controller.abort();
    };
  }, [handle, platform, key, valid, enabled, deferUntilPaint]);

  if (!valid) return { status: "idle" };
  if (!enabled) return { status: "loading" };
  return currentLookup ?? { status: "loading" };
}

