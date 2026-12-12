"use client";

import { useEffect, useState } from "react";
import { isAddress } from "viem";
import { networkModeHeaders } from "@/lib/network-mode-client";

export type EvmStatus =
  | { status: "idle" }
  | { status: "loading" }
  | {
    status: "valid";
    address: string;
    isContract: boolean;
    txCount: number;
    balanceUsdc: string;
    hasActivity: boolean;
    network: string;
    ensName?: string | null;
    ensAvatar?: string | null;
  }
  | { status: "invalid"; error: string };

function validateSync(address: string, enabled: boolean, chainId?: string): EvmStatus | null {
  if (!enabled || !address) return { status: "idle" };
  const trimmed = address.trim();
  if (chainId === "solana") {
    if (trimmed.length < 32) return { status: "idle" };
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed)) {
      return { status: "invalid", error: "Invalid Solana base58 address" };
    }
    return null;
  }
  if (/^[a-zA-Z0-9-]{2,}\.eth$/i.test(trimmed)) {
    return null;
  }
  if (!isAddress(trimmed)) {
    if (trimmed.length > 2 && !/^0x/i.test(trimmed)) {
      return { status: "invalid", error: "EVM address must start with 0x" };
    }
    if (trimmed.length > 2 && /[^0-9a-fA-F]/.test(trimmed.slice(2))) {
      return { status: "invalid", error: "Invalid EVM address: contains non-hex characters" };
    }
    if (trimmed.length >= 42) {
      return { status: "invalid", error: "Invalid EVM checksum or address format" };
    }
    return { status: "idle" };
  }
  return null;
}

export function useEvmAddressValidate(address: string, enabled: boolean, chainId?: string): EvmStatus {
  const trimmed = address.trim();
  const syncStatus = validateSync(address, enabled, chainId);
  const requestKey = `${trimmed}:${chainId ?? ""}`;
  const [asyncResult, setAsyncResult] = useState<{ key: string; status: EvmStatus } | null>(null);

  useEffect(() => {
    if (syncStatus !== null) return;

    let active = true;
    void (async () => {
      try {
        const chainQuery = chainId ? `&chain=${encodeURIComponent(chainId)}` : "";
        const res = await fetch(`/api/evm/validate?address=${encodeURIComponent(trimmed)}${chainQuery}`, { headers: networkModeHeaders() });
        const data = await res.json();
        if (!active) return;

        if (data.isValid) {
          setAsyncResult({
            key: requestKey,
            status: {
              status: "valid",
              address: data.address || trimmed,
              isContract: data.isContract,
              txCount: data.txCount,
              balanceUsdc: data.balanceUsdc,
              hasActivity: data.hasActivity,
              network: data.network || "Arc Testnet",
              ensName: data.ensName ?? null,
              ensAvatar: data.ensAvatar ?? null,
            },
          });
        } else {
          setAsyncResult({
            key: requestKey,
            status: {
              status: "invalid",
              error: data.error || "Address check failed on Arc network",
            },
          });
        }
      } catch {
        if (!active) return;
        setAsyncResult({
          key: requestKey,
          status: {
            status: "valid",
            address: trimmed,
            isContract: false,
            txCount: 0,
            balanceUsdc: "0.00",
            hasActivity: false,
            network: "Arc Testnet",
            ensName: null,
            ensAvatar: null,
          },
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [syncStatus, trimmed, chainId, requestKey]);

  if (syncStatus !== null) return syncStatus;
  if (asyncResult?.key === requestKey) return asyncResult.status;
  return { status: "loading" };
}
