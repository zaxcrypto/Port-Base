"use client";

import { useEffect, useMemo, useRef } from "react";
import { settingsResponse } from "@/lib/api/contract";
import { useApi } from "@/lib/api/use-api";
import { formatUsdcFloor, parseUsdc } from "@/lib/chain";
import { DEFAULT_POLICY } from "@/lib/policy";
import { remainingAllowance } from "@/lib/spend-limit";

/** Tab switches inside this window reuse the fetched settings instead of refetching. */
export const SPEND_SETTINGS_VISIBILITY_COOLDOWN_MS = 60_000;

export function useSpendSettings(options?: { enabled?: boolean }) {
  const enabled = options?.enabled !== false;
  const { remote, reload } = useApi("/api/settings", settingsResponse, { enabled, modeIsolated: true, ttlMs: 60_000 });
  const lastVisibilityReloadAtRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    // Visibility reloads inside the 60s cooldown drop; the clock starts at mount.
    lastVisibilityReloadAtRef.current = Date.now();
    function handleSettingsUpdated() {
      reload();
    }
    function handleVisibility() {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastVisibilityReloadAtRef.current < SPEND_SETTINGS_VISIBILITY_COOLDOWN_MS) return;
      lastVisibilityReloadAtRef.current = now;
      reload();
    }
    window.addEventListener("fazer:settings-updated", handleSettingsUpdated);
    document.addEventListener("visibilitychange", handleVisibility);

    // Daily spend resets at UTC midnight on the server (`dailySpend.dayUtc`),
    // one scheduled reload at the boundary, never a poll.
    const now = new Date();
    const midnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const rollover = setTimeout(reload, Math.max(1_000, midnightUtc - Date.now()));

    return () => {
      window.removeEventListener("fazer:settings-updated", handleSettingsUpdated);
      document.removeEventListener("visibilitychange", handleVisibility);
      clearTimeout(rollover);
    };
  }, [enabled, reload]);

  return useMemo(() => {
    const ready = remote.status === "ready" ? remote.data : null;
    const dailyLimitUnits = ready
      ? parseUsdc(ready.settings.dailyLimit)
      : DEFAULT_POLICY.dailyLimit;
    const { spentTodayUnits, remainingUnits } = remainingAllowance(dailyLimitUnits, ready?.spentToday);
    const applyLimitsInternal = Boolean(ready?.settings.applyLimitsInternal);

    return {
      loaded: Boolean(ready),
      dailyLimitUnits,
      spentTodayUnits,
      remainingUnits,
      applyLimitsInternal,
      dailyLimitStr: formatUsdcFloor(dailyLimitUnits),
      remainingStr: formatUsdcFloor(remainingUnits),
      reload,
    };
  }, [remote, reload]);
}
