"use client";

import { Check, ChevronLeft, ChevronRight, Copy } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { QrCode } from "@/components/qr-code";
import { copyTextReliable } from "@/components/receive-drawer";
import { UsdcCoin } from "@/components/usdc";
import { FazerMark } from "@/components/wordmark";
import { configuredWalletOrNull, walletResponse } from "@/lib/api/contract";
import { useApi } from "@/lib/api/use-api";
import { CCTP_CHAIN_LIST } from "@/lib/cctp-chains";

type ReceiveNetwork = "evm" | "solana";

const SUPPORTED_EVM_CHAINS = CCTP_CHAIN_LIST.filter((c) => !c.isSolana);

export default function ReceivePage() {
  const { remote } = useApi("/api/wallet", walletResponse, { ttlMs: 30_000, modeIsolated: true });
  const [selectedNetwork, setSelectedNetwork] = useState<ReceiveNetwork | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyPulseKey, setCopyPulseKey] = useState(0);

  const wallet = remote.status === "ready" ? configuredWalletOrNull(remote.data.wallet) : null;
  const activeAddress = selectedNetwork === "solana" ? wallet?.solanaAddress : wallet?.address;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    if (!activeAddress) return;
    const copyPromise = copyTextReliable(activeAddress);
    setCopied(true);
    setCopyPulseKey((k) => k + 1);
    await copyPromise;
  };

  return (
    <>
      <PageHeader title="Receive USDC">
      </PageHeader>

      <AnimatePresence>
        {copied ? (
          <motion.div
            initial={{ y: 60, opacity: 0, scale: 0.95 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 60, opacity: 0, scale: 0.95 }}
            transition={{ type: "spring", stiffness: 450, damping: 30 }}
            className="fixed bottom-24 inset-x-0 mx-auto z-50 flex justify-center pointer-events-none px-4 mb-[env(safe-area-inset-bottom)]"
          >
            <div className="flex items-center justify-center rounded-full bg-white/95 dark:bg-secondary/95 text-foreground dark:text-white backdrop-blur-2xl border border-black/10 dark:border-white/20 shadow-[0_16px_36px_rgba(0,0,0,0.12),0_4px_16px_rgba(0,0,0,0.06)] px-6 py-2.5 text-[14px] font-semibold">
              <span>
                {selectedNetwork === "solana" ? "Solana Address Copied" : "EVM Address Copied"}
              </span>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="mx-auto w-full max-w-lg px-4 pb-28 pt-2 sm:px-6">
        <div className="surface rounded-[32px] p-6 sm:p-8 shadow-sm border border-border">
          {selectedNetwork === null ? (
            <div className="space-y-3">
              <div className="text-center pb-2">
                <p className="text-xs sm:text-sm text-muted-foreground">
                  Choose EVM or Solana to view your wallet address
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedNetwork("evm")}
                className="w-full p-4 sm:p-4.5 rounded-[22px] sm:rounded-[24px] bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 border border-border/80 hover:border-border active:scale-[0.99] transition-all flex items-center justify-between group shadow-xs cursor-pointer select-none text-left"
              >
                <div className="min-w-0 pr-3">
                  <span className="text-[15px] sm:text-[16px] font-semibold text-foreground tracking-[-0.01em] block">
                    EVM Network
                  </span>
                  <span className="text-xs text-muted-foreground block mt-0.5 truncate">
                    Arc, Base, Arbitrum, Optimism, Polygon, Ethereum
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center -space-x-1.5">
                    {SUPPORTED_EVM_CHAINS.map((chain) => (
                      <Image
                        key={chain.id}
                        src={chain.icon}
                        alt={chain.shortName}
                        title={chain.shortName}
                        width={20}
                        height={20}
                        className="size-5 rounded-full ring-[1.5px] ring-card bg-background object-contain"
                      />
                    ))}
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSelectedNetwork("solana")}
                className="w-full p-4 sm:p-4.5 rounded-[22px] sm:rounded-[24px] bg-card hover:bg-slate-50 dark:hover:bg-slate-900/40 border border-border/80 hover:border-border active:scale-[0.99] transition-all flex items-center justify-between group shadow-xs cursor-pointer select-none text-left"
              >
                <div className="min-w-0 pr-3">
                  <span className="text-[15px] sm:text-[16px] font-semibold text-foreground tracking-[-0.01em] block">
                    Solana Network
                  </span>
                  <span className="text-xs text-muted-foreground block mt-0.5">
                    Solana Devnet
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Image
                    src="/brand/solana.svg"
                    alt="Solana"
                    width={24}
                    height={24}
                    className="size-6 rounded-full ring-2 ring-card bg-background object-contain"
                  />
                  <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
                </div>
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center text-center">
              <div className="w-full flex items-center justify-between mb-1">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNetwork(null);
                    setCopied(false);
                    setCopyPulseKey(0);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <ChevronLeft className="size-4" />
                  <span>Networks</span>
                </button>
              </div>

              <div className="mt-1 flex items-center justify-center">
                <UsdcCoin size={40} />
              </div>

              <div
                className="mt-2.5 inline-flex items-center justify-center gap-2 rounded-full bg-muted/60 border border-border/60 px-3 py-1 text-xs font-medium text-muted-foreground"
                aria-label={selectedNetwork === "solana" ? "Solana network" : "EVM networks"}
              >
                {selectedNetwork === "solana" ? (
                  <>
                    <Image
                      src="/brand/solana.svg"
                      alt="Solana Devnet"
                      title="Solana Devnet"
                      width={16}
                      height={16}
                      className="size-4 rounded-full object-contain shrink-0"
                    />
                    <span>Solana Devnet</span>
                  </>
                ) : (
                  <>
                    <span>EVM Networks</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {SUPPORTED_EVM_CHAINS.map((chain) => (
                        <Image
                          key={chain.id}
                          src={chain.icon}
                          alt={chain.shortName}
                          title={chain.shortName}
                          width={16}
                          height={16}
                          className="size-4 rounded-full bg-background object-contain"
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>

              <div className="relative mt-4 p-3.5 sm:p-4 rounded-[26px] bg-white shadow-sm border border-slate-200/80 dark:border-white/10">
                {activeAddress ? (
                  <div className="relative size-[164px] sm:size-[196px] flex items-center justify-center">
                    <QrCode value={activeAddress} label="Wallet QR Code" className="size-full rounded-xl" active={copied} pulseKey={copyPulseKey} />
                    <div className="absolute inset-0 m-auto size-10 sm:size-11 rounded-xl bg-theme-badge p-2 flex items-center justify-center shadow-lg border-2 border-white">
                      <FazerMark className="size-full text-white" />
                    </div>
                  </div>
                ) : (
                  <div className="size-[164px] sm:size-[196px] bg-slate-100 dark:bg-slate-800 rounded-xl animate-pulse" />
                )}
              </div>

              <div className="mt-4 w-full rounded-2xl bg-muted/50 px-3.5 py-3 border border-border/60 text-left">
                <span className="text-[11px] font-medium text-muted-foreground block mb-0.5">
                  Wallet Address
                </span>
                <span
                  className="fazer-mono text-xs sm:text-[13px] text-foreground font-medium truncate block select-all tracking-tight"
                  title={activeAddress ?? undefined}
                >
                  {activeAddress || "Provisioning address..."}
                </span>
              </div>

              <div className="mt-4 flex justify-center w-full">
                <button
                  type="button"
                  disabled={!activeAddress}
                  onClick={handleCopy}
                  className="px-8 h-10 min-w-[160px] rounded-full bg-theme-btn text-white font-semibold text-[14px] shadow-sm hover:opacity-90 active:scale-95 transition-all flex items-center justify-center gap-2 cursor-pointer select-none disabled:opacity-50"
                >
                  {copied ? <Check className="size-4 text-white stroke-[2.5]" /> : <Copy className="size-4 stroke-[2]" />}
                  <span>{copied ? "Copied" : "Copy Address"}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
