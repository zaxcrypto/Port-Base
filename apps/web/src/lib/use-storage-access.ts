"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const STORAGE_ACCESS_PROBE_TIMEOUT_MS = 300;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), timeoutMs)),
  ]);
}

const STORAGE_ACCESS_PROBE_CACHE_MS = 1_500;
let cachedProbeResult: { value: { hasAccess: boolean; autoUnlocked: boolean }; expiresAt: number } | null = null;
let inflightProbePromise: Promise<{ hasAccess: boolean; autoUnlocked: boolean }> | null = null;

export function resetStorageAccessProbeCacheForTests(): void {
  cachedProbeResult = null;
  inflightProbePromise = null;
}

/** Timeout-guarded, deduplicated Storage Access probe used before the first framed session fetch. */
export async function ensureStorageAccessBeforeBoot(
  timeoutMs: number = STORAGE_ACCESS_PROBE_TIMEOUT_MS,
): Promise<{ hasAccess: boolean; autoUnlocked: boolean }> {
  if (typeof document === "undefined" || typeof document.hasStorageAccess !== "function") {
    return { hasAccess: true, autoUnlocked: false };
  }
  const useSharedCache = timeoutMs === STORAGE_ACCESS_PROBE_TIMEOUT_MS;
  if (useSharedCache && cachedProbeResult && cachedProbeResult.expiresAt > Date.now()) {
    return cachedProbeResult.value;
  }
  if (useSharedCache && inflightProbePromise) {
    return inflightProbePromise;
  }

  const probe = withTimeout(
    (async () => {
      try {
        const already = await withTimeout(document.hasStorageAccess(), timeoutMs, false);
        if (already) return { hasAccess: true, autoUnlocked: false };
      } catch {
        return { hasAccess: false, autoUnlocked: false };
      }
      try {
        const permissionQuery = navigator.permissions?.query({ name: "storage-access" as PermissionName });
        const status = permissionQuery ? await withTimeout(permissionQuery, timeoutMs, undefined as PermissionStatus | undefined) : undefined;
        if (status?.state === "granted" && typeof document.requestStorageAccess === "function") {
          try {
            await withTimeout(document.requestStorageAccess(), timeoutMs, undefined);
          } catch {
            // The state re-check below is authoritative.
          }
          const nowHas = await withTimeout(document.hasStorageAccess(), timeoutMs, false);
          if (nowHas) return { hasAccess: true, autoUnlocked: true };
        }
      } catch {
        // Storage Access permission querying is unavailable in some browsers.
      }
      return { hasAccess: false, autoUnlocked: false };
    })(),
    timeoutMs,
    { hasAccess: false, autoUnlocked: false },
  );

  if (!useSharedCache) return probe;

  inflightProbePromise = probe;
  try {
    const result = await probe;
    cachedProbeResult = {
      value: result,
      expiresAt: Date.now() + STORAGE_ACCESS_PROBE_CACHE_MS,
    };
    return result;
  } finally {
    inflightProbePromise = null;
  }
}

/**
 * First-party cookies in a frame inside another site: browsers that block third-party cookies can still
 * allow them here through the Storage Access API. This hook probes on mount and when the frame returns
 * to view, silently using an already-granted browser permission when one exists.
 */
export function useStorageAccess(options?: { enabled?: boolean; onGranted?: () => void }): {
  checking: boolean;
  blocked: boolean | null;
  denied: boolean;
  request: () => Promise<boolean>;
} {
  const enabled = options?.enabled !== false;
  const [checking, setChecking] = useState(enabled);
  const [blocked, setBlocked] = useState<boolean | null>(null);
  const [denied, setDenied] = useState(false);
  const onGrantedRef = useRef(options?.onGranted);
  const blockedRef = useRef<boolean | null>(null);
  const inflightRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    onGrantedRef.current = options?.onGranted;
  }, [options?.onGranted]);

  useEffect(() => {
    blockedRef.current = blocked;
  }, [blocked]);

  const granted = useCallback((notify = false) => {
    const wasBlocked = notify || blockedRef.current === true;
    blockedRef.current = false;
    setBlocked(false);
    setDenied(false);
    setChecking(false);
    if (wasBlocked) onGrantedRef.current?.();
  }, []);

  const probeAndAutoUnlock = useCallback(async (): Promise<void> => {
    if (inflightRef.current) return inflightRef.current;
    const probe = (async () => {
      const result = await ensureStorageAccessBeforeBoot();
      if (result.hasAccess) {
        granted(result.autoUnlocked);
      } else {
        blockedRef.current = true;
        setBlocked(true);
        setChecking(false);
      }
    })().finally(() => {
      inflightRef.current = null;
    });
    inflightRef.current = probe;
    return probe;
  }, [granted]);

  useEffect(() => {
    if (!enabled) return;
    void probeAndAutoUnlock();
    const focus = () => {
      if (blockedRef.current === true) void probeAndAutoUnlock();
    };
    const visible = () => {
      if (document.visibilityState === "visible" && blockedRef.current === true) void probeAndAutoUnlock();
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [enabled, probeAndAutoUnlock]);

  const request = useCallback(async (): Promise<boolean> => {
    if (typeof document.requestStorageAccess !== "function") {
      setChecking(false);
      setDenied(true);
      return false;
    }
    try {
      await withTimeout(document.requestStorageAccess(), 2_000, undefined);
    } catch {
      // Denied or dismissed: hasStorageAccess below is the source of truth.
    }
    let has = true;
    if (typeof document.hasStorageAccess === "function") {
      try {
        has = await withTimeout(document.hasStorageAccess(), 1_000, false);
      } catch {
        has = false;
      }
    }
    blockedRef.current = !has;
    setBlocked(!has);
    setDenied(!has);
    setChecking(false);
    return has;
  }, []);

  return { checking, blocked, denied, request };
}
