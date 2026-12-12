"use client";

import { useEffect, useState } from "react";
import { getActiveUserId } from "@/lib/active-user";
import { scopedUserKey } from "@/lib/user-scoped-key";

/** localStorage keys for in-progress flow drafts (swap, send, vault, claim). */
export const FLOW_KEYS = {
  swap: "fazer_flow_swap",
  send: "fazer_flow_send",
  vault: "fazer_flow_vault",
  claim: "fazer_flow_claim",
} as const;

/**
 * Per-user draft key (`fazer:u:<userId>:<flowKey>`): one account's in-flight draft can never
 * hydrate another account, and logout/account switch wipes it with the rest of user-scoped state.
 */
export function scopedFlowKey(key: string): string {
  return scopedUserKey(getActiveUserId() ?? "guest", key);
}

export interface InFlightTxState {
  status: "pending" | "confirmed" | "failed";
  txHash?: string;
  userOpHash?: string;
  actionType: "swap" | "send" | "vault" | "claim";
  summary: string;
  startedAt: number;
}

function storageOrNull(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Reads a persisted flow draft, expiring anything older than `maxAgeMs` (default 24h). SSR-safe. */
export function readFlowState<T>(key: string, maxAgeMs = 24 * 60 * 60 * 1000): T | null {
  const ls = storageOrNull();
  if (!ls) return null;
  try {
    const raw = ls.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; data?: unknown };
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > maxAgeMs) {
      ls.removeItem(key);
      return null;
    }
    return (parsed.data ?? null) as T | null;
  } catch {
    return null;
  }
}

export function writeFlowState<T>(key: string, value: T): void {
  const ls = storageOrNull();
  if (!ls) return;
  try {
    ls.setItem(key, JSON.stringify({ savedAt: Date.now(), data: value }));
  } catch {
    // storage full or blocked: drafts are best-effort
  }
}

export function clearFlowState(key: string): void {
  const ls = storageOrNull();
  if (!ls) return;
  try {
    ls.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * Polls GET /api/tx/status every 2.5s while `active` and a txHash is present,
 * aborting in-flight requests on cleanup. Stops polling once confirmed/failed.
 */
export function useTxReceiptPoller(
  txHash: string | undefined,
  active: boolean,
): { status: "pending" | "confirmed" | "failed"; explorerUrl?: string } {
  const [state, setState] = useState<{ status: "pending" | "confirmed" | "failed"; explorerUrl?: string }>({ status: "pending" });
  useEffect(() => {
    if (!active || !txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) return;
    const controller = new AbortController();
    let stopped = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/tx/status?txHash=${encodeURIComponent(txHash)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = (await res.json().catch(() => null)) as { status?: "pending" | "confirmed" | "failed"; explorerUrl?: string } | null;
        if (stopped || !body?.status) return;
        setState({ status: body.status, explorerUrl: body.explorerUrl });
        if (body.status !== "pending") stopped = true;
      } catch {
        // network flake: the next interval retries
      }
    };
    void tick();
    const interval = window.setInterval(() => {
      if (stopped) {
        window.clearInterval(interval);
        return;
      }
      void tick();
    }, 2500);
    return () => {
      stopped = true;
      controller.abort();
      window.clearInterval(interval);
    };
  }, [txHash, active]);
  return state;
}
