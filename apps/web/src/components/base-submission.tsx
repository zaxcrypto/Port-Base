"use client";

import { useState, useSyncExternalStore } from "react";
import { FazerReceiptCard, FazerReceiptSheet } from "@/components/fazer-receipt";
import { toast } from "@/components/dynamic-island-toast";
import { getActiveUserId, onActiveUserChange, readUserScopedJson, removeUserScopedKey, writeUserScopedJson } from "@/lib/client-state-reset";
import { networkModeHeaders, readNetworkMode, useNetworkMode } from "@/lib/network-mode-client";
import { notifyAssetActivityChanged } from "@/lib/asset-activity-refresh";

type Kind = "vault" | "swap";
type Submission = { idempotencyKey: string; userOpHash?: string; stage?: string };
const suffix = (kind: Kind) => `confirm:mainnet:${kind}`;
const changed = "fazer:base-submission";
const memory = new Map<Kind, Submission>();
onActiveUserChange(() => memory.clear());

function subscribe(listener: () => void) {
  const unsubscribe = onActiveUserChange(listener);
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    unsubscribe();
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

export function pendingBase(kind: Kind) {
  const user = getActiveUserId();
  if (!user) return null;
  const data = readUserScopedJson<Submission>(user, suffix(kind)) ?? memory.get(kind);
  if (!data) return null;
  if (typeof data.idempotencyKey !== "string" || !/^[a-f0-9-]{36}$/i.test(data.idempotencyKey)) {
    removeUserScopedKey(user, suffix(kind));
    return null;
  }
  return data;
}

export function rememberBase(kind: Kind, owner: string | null, data: Submission) {
  if (!owner || owner !== getActiveUserId()) return;
  writeUserScopedJson(owner, suffix(kind), data);
  if (readUserScopedJson<Submission>(owner, suffix(kind))?.idempotencyKey === data.idempotencyKey) memory.delete(kind);
  else memory.set(kind, data);
  window.dispatchEvent(new Event(changed));
}

export function useBaseSubmission(kind: Kind) {
  const [mode] = useNetworkMode();
  return useSyncExternalStore(subscribe, () => mode === "mainnet" ? pendingBase(kind)?.idempotencyKey ?? null : null, () => null);
}

export function BaseSubmission({ kind, idempotencyKey, onClose }: {
  kind: Kind; idempotencyKey: string; onClose: () => void;
}) {
  const [mode] = useNetworkMode();
  const [checking, setChecking] = useState(false);
  const check = async () => {
    if (checking || mode !== "mainnet") return;
    const owner = getActiveUserId();
    setChecking(true);
    try {
      const response = await fetch("/api/mainnet/confirmation", {
        method: "POST", headers: networkModeHeaders({ "content-type": "application/json" }, "mainnet"),
        body: JSON.stringify({ kind, idempotencyKey }),
      });
      const { status } = await response.json();
      if (readNetworkMode() !== "mainnet" || owner !== getActiveUserId() || pendingBase(kind)?.idempotencyKey !== idempotencyKey) return;
      if (response.status === 202) return toast.info("Still confirming on Base");
      if (!response.ok || !["confirmed", "partial", "approval_only", "failed"].includes(status)) throw new Error();
      memory.delete(kind);
      removeUserScopedKey(owner, suffix(kind));
      onClose();
      window.dispatchEvent(new Event(changed));
      notifyAssetActivityChanged();
      if (status === "confirmed") toast.success(kind === "vault" ? "Vault action confirmed" : "Swap confirmed");
      else if (status === "partial") toast.info("Step 1 completed. Check your USDC balance.");
      else if (status === "approval_only") toast.info("Only the token approval completed. Review the vault action again.");
      else toast.error("Base operation failed");
    } catch {
      if (readNetworkMode() !== "mainnet" || owner !== getActiveUserId()) return;
      toast.error("Could not verify confirmation. Check again later.");
    } finally {
      setChecking(false);
    }
  };
  const props = {
    title: "Submitted - Confirming",
    subtitle: pendingBase(kind)?.stage === "leg2" ? "Step 1 completed. Confirming step 2." : "Waiting for Base confirmation.",
    status: "pending" as const, network: { name: "Base", icon: "/brand/base.svg" },
    networkFee: "Base network gas", fazerFee: "Pending",
    txHash: { pendingLabel: "Confirming on Base..." },
    secondaryAction: { label: checking ? "Checking..." : "Check status", onClick: check },
  };
  return kind === "vault"
    ? <FazerReceiptSheet {...props} isOpen onClose={onClose} zIndex="z-[110]" />
    : <FazerReceiptCard {...props} />;
}
