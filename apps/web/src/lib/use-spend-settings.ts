"use client";

import { useEffect, useMemo } from "react";
import { settingsResponse } from "@/lib/api/contract";
import { useApi } from "@/lib/api/use-api";
import { formatUsdcFloor, parseUsdc } from "@/lib/chain";
import { DEFAULT_POLICY } from "@/lib/policy";
import { remainingAllowance } from "@/lib/spend-limit";

export function useSpendSettings(options?: { enabled?: boolean }) {
  const enabled = options?.enabled !== false;
  const { remote, reload } = useApi("/api/settings", settingsResponse, { enabled, modeIsolated: true });

  useEffect(() => {
    if (!enabled) return;
    function handleSettingsUpdated() {
      reload();
    }
    function handleVisibility() {
      if (document.visibilityState === "visible") {
        reload();
      }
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
