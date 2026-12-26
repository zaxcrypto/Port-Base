"use client";

import { useEffect, useState } from "react";
import { extensionFetch } from "@/lib/extension-bridge";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";

export type GasRouteValue = "PAYMASTER_TOKEN_DEDUCT" | "USER_NATIVE_ETH" | "INSUFFICIENT_GAS";

export interface GasPreflightSnapshot {
  key: string;
  route: GasRouteValue;
  canExecute: boolean;
  message: string | null;
  displayFee: string | null;
}

/**
 * Shared deterministic gas pre-flight hook: posts to /api/gas/preflight while `active` and keys
 * the result by actionType:token:amount so a stale answer can never flash into a changed review
 * (the React Compiler safe keyed pattern). Returns null until the live answer for the exact
 * current key arrives - callers must treat null as "still checking" and keep confirm disabled.
 */
export function useGasPreflight(
  actionType: "swap" | "send" | "vault",
  spentToken: string,
  amount: string,
  active: boolean,
  refreshKey: number | string = 0,
): GasPreflightSnapshot | null {
  const [networkMode] = useNetworkMode();
  const key = active && amount && Number(amount) > 0 ? `${networkMode}:${refreshKey}:${actionType}:${spentToken}:${amount}` : null;
  const [state, setState] = useState<GasPreflightSnapshot | null>(null);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void extensionFetch("/api/gas/preflight", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
      headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
      body: JSON.stringify({ actionType, spentToken, amount }),
    })
      .then(async (res) => {
        if (controller.signal.aborted) return;
        const body = (await res.json().catch(() => null)) as {
          route?: GasRouteValue;
          canExecute?: boolean;
          message?: string | null;
          displayFee?: string | null;
          error?: { message?: string };
        } | null;
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setState({
            key,
            route: "INSUFFICIENT_GAS",
            canExecute: false,
            message: body?.error?.message ?? "Could not check gas right now. Please retry.",
            displayFee: "Unavailable",
          });
          return;
        }
        if (!body || !body.route || !["USER_NATIVE_ETH", "PAYMASTER_TOKEN_DEDUCT", "INSUFFICIENT_GAS"].includes(body.route) ||
            typeof body.canExecute !== "boolean") throw new Error("Invalid preflight response");
        setState({
          key,
          route: body.route ?? "INSUFFICIENT_GAS",
          canExecute: body.canExecute && body.route !== "INSUFFICIENT_GAS",
          message: body.message ?? null,
          displayFee: body.displayFee ?? null,
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({
          key,
          route: "INSUFFICIENT_GAS",
          canExecute: false,
          message: "Could not check gas right now. Please retry.",
          displayFee: "Unavailable",
        });
      });
    return () => controller.abort();
  }, [key, networkMode, actionType, spentToken, amount, refreshKey]);
  return key && state?.key === key ? state : null;
}
