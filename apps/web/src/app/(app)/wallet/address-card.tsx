"use client";

import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { addressUrl } from "@/lib/explorer";
import { useNetworkMode } from "@/lib/network-mode-client";

/** Circle's public faucet for test USDC; Arc Testnet is one of its networks. */
export const FAUCET_URL = "https://faucet.circle.com";

/**
 * The wallet's Arc address, to copy, and how to add test USDC to it. `address` is null while the
 * wallet loads, and `unavailable` when it couldn't be loaded.
 */
export function AddressCard({
  address,
  unavailable = false,
  onCopied,
}: {
  address: string | null;
  unavailable?: boolean;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [networkMode] = useNetworkMode();
  const isMainnet = networkMode === "mainnet";

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      onCopied?.();
    } catch {
      toast.error("Couldn't copy. Select the address and copy it instead.");
    }
  }

  return (
    <section id="address" aria-labelledby="address-title" className="surface scroll-mt-20 rounded-[28px] p-6 sm:p-7">
      <div className="flex items-center justify-between gap-4">
        <h2 id="address-title" className="text-sm font-medium text-muted-foreground">
          {isMainnet ? "Your Base address" : "Your Arc address"}
        </h2>
        <Button variant="secondary" size="sm" onClick={copy} disabled={!address} aria-live="polite">
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <div className="mt-3 flex min-h-12 items-center rounded-2xl bg-muted px-4 py-3">
        {address ? (
          // On phones an address takes two lines: 21 characters each, half of its 42, so neither line is a stub.
          <p className="fazer-mono text-[13px] break-all max-sm:max-w-[21ch]">{address}</p>
        ) : unavailable ? (
          <p className="text-[13px] text-muted-foreground">Wallet unavailable</p>
        ) : (
          <Skeleton className="h-4 w-64 max-w-full rounded-full bg-border" />
        )}
      </div>
      {isMainnet ? (
        <p className="mt-3 text-[13px] text-pretty text-muted-foreground">
          Send USDC on Base to this address.
        </p>
      ) : (
        <p className="mt-3 text-[13px] text-pretty text-muted-foreground">
          To add test USDC, send it here on Arc testnet from{" "}
          <a
            href={FAUCET_URL}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-link underline-offset-4 hover:underline"
          >
            Circle&apos;s faucet
          </a>{" "}
          or any Arc wallet.
        </p>
      )}
      {address ? (
        <a
          href={addressUrl(address, networkMode)}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex items-center gap-1 rounded-full text-[13px] font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {isMainnet ? "View on BaseScan" : "View on ArcScan"}
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </a>
      ) : null}
    </section>
  );
}
