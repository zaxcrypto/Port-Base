"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, Loader2, X } from "lucide-react";
import { FazerReceiptActions, FazerReceiptCard, FazerReceiptHeader } from "@/components/fazer-receipt";
import { WizardFooter } from "@/components/wizard-footer";
import { DrawerPortal } from "@/components/drawer-shell";
import { SpendLimitAlert } from "@/components/spend-limit-alert";
import { Skeleton } from "@/components/ui/skeleton";
import { AssetTokenIcon } from "@/components/asset-token-icon";
import { VerifyPaymentSheet } from "@/components/verify-payment-sheet";
import { ApiError } from "@/lib/api/client";
import { apiErrorCode } from "@/lib/api/contract";
import { parseUsdc, primaryChainIdForMode } from "@/lib/chain";
import { formatStockAmount } from "@/lib/tokenized-stocks";
import { useTokenizedStocks } from "@/lib/use-tokenized-stocks";
import { txUrl } from "@/lib/explorer";
import { fazerFeeDisplay } from "@/lib/fee-display";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import type { SendQuoteResult } from "@/lib/send-quote";
import { checkSpendLimit } from "@/lib/spend-limit";
import { ApprovalStopped, useApproval } from "@/lib/use-approval";
import { PasskeyApprovalSheet } from "@/components/approval-prompt";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { useSpendSettings } from "@/lib/use-spend-settings";
import type { ChatConversation } from "./types";
import { useChat } from "./chat-context";

export interface ChatPayWizardProps {
  isOpen: boolean;
  onClose: () => void;
  conversation: ChatConversation | null;
}

export function ChatPayWizard({ isOpen, onClose, conversation }: ChatPayWizardProps) {
  const { sendPaymentMessage } = useChat();
  const approver = useApproval();
  const [networkMode] = useNetworkMode();
  const { remote } = useLiveWallet();
  const spendSettings = useSpendSettings();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ amount: string; txHash: string; token: string; networkFee: string; fazerFee: string } | null>(null);
  const [quoteState, setQuoteState] = useState<
    { key: string; status: "loading" } | { key: string; status: "ready"; quote: SendQuoteResult } | { key: string; status: "error" } | null
  >(null);

  const recipientUsername = conversation?.friend.handle.replace(/^@/, "") ?? "";
  const normalizedAmount = amount.trim();
  const amountNumber = Number(normalizedAmount);
  // Base Mainnet chat pays any held Base asset (USDC + live B20 stocks); testnet stays USDC.
  const isMainnet = networkMode === "mainnet";
  const [chosenToken, setSelectedToken] = useState("USDC");
  const selectedToken = isMainnet ? chosenToken : "USDC";
  const { stocks } = useTokenizedStocks(isOpen && isMainnet);
  const usdcBalance = remote.status === "ready" && remote.data.wallet ? Number(remote.data.wallet.balance) : null;
  const selectedStock = selectedToken === "USDC" ? null : stocks.find((stock) => stock.symbol === selectedToken) ?? null;
  const balance = selectedToken === "USDC" ? usdcBalance : (selectedStock?.balance ?? null);
  const balanceLabel = balance === null
    ? null
    : selectedToken === "USDC"
      ? balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : formatStockAmount(balance);
  const hasValidAmount = Number.isFinite(amountNumber) && amountNumber > 0;
  const localAmountError = !normalizedAmount
    ? null
    : !hasValidAmount
      ? `Enter a valid ${selectedToken} amount.`
      : balance !== null && amountNumber > balance
        ? `Insufficient ${selectedToken} balance (${balanceLabel} ${selectedToken} available).`
        : null;
  // Chat pay to another user is `scope: "external"` server-side (/api/send/fazer),
  // the daily limit always applies. Cached settings make this a 0ms check per keystroke.
  const parsedAmountUnits = (() => {
    if (!hasValidAmount) return 0n;
    try {
      return parseUsdc(normalizedAmount);
    } catch {
      return 0n;
    }
  })();
  const isOverDailyLimit = checkSpendLimit({
    amountUnits: parsedAmountUnits,
    remainingUnits: spendSettings.remainingUnits,
    limitsReady: spendSettings.loaded,
  });
  const quoteKey = isOpen && conversation && hasValidAmount && !localAmountError && !isOverDailyLimit
    ? `${networkMode}:${recipientUsername}:${normalizedAmount}:${selectedToken}`
    : null;
  const activeQuoteState = quoteKey && quoteState?.key === quoteKey ? quoteState : null;
  const quote = activeQuoteState?.status === "ready" ? activeQuoteState.quote : null;
  const quoteStatus = activeQuoteState?.status ?? (quoteKey ? "loading" : "idle");
  const displayError = error ?? localAmountError ?? (quoteStatus === "error" ? "Couldn't check this payment. Try again." : null);

  useEffect(() => {
    if (!quoteKey) return;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      setQuoteState({ key: quoteKey, status: "loading" });
      void fetch(`/api/send/quote?${new URLSearchParams({
        mode: "fazer",
        chain: primaryChainIdForMode(networkMode),
        amount: normalizedAmount,
        recipientUsername,
        ...(selectedToken !== "USDC" ? { token: selectedToken } : {}),
      })}`, { signal: controller.signal, cache: "no-store", headers: networkModeHeaders(undefined, networkMode) })
        .then(async (res) => {
          if (!res.ok) throw new Error(`quote ${res.status}`);
          setQuoteState({ key: quoteKey, status: "ready", quote: (await res.json()) as SendQuoteResult });
        })
        .catch((err: unknown) => {
          if ((err as { name?: string }).name !== "AbortError") {
            setQuoteState({ key: quoteKey, status: "error" });
          }
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [quoteKey, normalizedAmount, recipientUsername, networkMode, selectedToken]);

  if (!conversation) return null;

  const executeTransfer = async () => {
    setBusy(true);
    setError(null);
    const idempotencyKey = crypto.randomUUID();
    const normalizedAmount = amount.trim();
    try {
      const result = await approver.run(
        {
          type: "transfer",
          kind: "fazer_send",
          chain: primaryChainIdForMode(networkMode),
          recipient: recipientUsername,
          amount: normalizedAmount,
          // A non-USDC asset send binds its symbol too, matching the server's actionToken binding.
          ...(selectedToken !== "USDC" ? { token: selectedToken } : {}),
          idempotencyKey,
        },
        async (approval) => {
          const res = await fetchWithMfaStepUp(
            "/api/send/fazer",
            {
              method: "POST",
              headers: networkModeHeaders({ "content-type": "application/json" }, networkMode),
              body: JSON.stringify({
                recipientUsername,
                chain: primaryChainIdForMode(networkMode),
                amount: normalizedAmount,
                token: selectedToken,
                quoteToken: quote?.quoteToken,
                idempotencyKey,
                ...(approval ?? {}),
              }),
            },
            "send",
            "Confirm Transfer",
          );
          const json = (await res.json().catch(() => null)) as {
            error?: { code?: string; message?: string };
            transfer?: { id: string; txHash?: string | null; status?: string };
            txHash?: string;
            transferId?: string;
          } | null;

          if (!res.ok) {
            const parsedCode = apiErrorCode.safeParse(json?.error?.code);
            throw new ApiError(
              res.status,
              parsedCode.success ? parsedCode.data : "INTERNAL",
              json?.error?.message ?? "Payment failed.",
            );
          }
          return json;
        },
      );

      const txHash = result?.transfer?.txHash ?? result?.txHash ?? "";
      const transferId = result?.transfer?.id ?? result?.transferId;
      // Flip to the success view right away, the money moved. Posting the encrypted
      // payment bubble into the chat is best-effort background work: the wizard never
      // sits on a spinner while that round-trip finishes.
      setReceipt({
        amount: Number(normalizedAmount).toFixed(selectedToken === "USDC" ? 2 : 4),
        txHash,
        token: selectedToken,
        networkFee: isMainnet ? "Base network gas" : "Free · Sponsored",
        fazerFee: isMainnet ? (quote ? fazerFeeDisplay(quote, selectedToken).text : "0.05%") : "Free · Sponsored",
      });
      setAmount("");
      setError(null);
      // Resync the cached remaining limit once, the server just reserved this spend.
      void spendSettings.reload();
      void sendPaymentMessage(conversation.id, {
        amount: Number(normalizedAmount).toFixed(2),
        token: selectedToken,
        network: networkMode === "testnet" ? "Arc Testnet" : "Base",
        networkMode,
        status: "completed",
        txRef: txHash,
        transferId,
      }).catch(() => {
        // The payment already settled on Arc, only the chat receipt bubble failed to post.
      });
    } catch (err) {
      if (err instanceof ApprovalStopped && err.reason === "cancelled") {
        setError(null);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("Could not complete payment. Try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    setReceipt(null);
    setAmount("");
    setError(null);
    onClose();
  };

  const handleSendAnother = () => {
    setReceipt(null);
    setAmount("");
    setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasValidAmount) {
      setError(`Enter a valid ${selectedToken} amount.`);
      return;
    }
    if (localAmountError) {
      setError(localAmountError);
      return;
    }
    if (isOverDailyLimit) return;
    if (quote && !quote.canExecute) {
      setError(quote.blockMessage ?? "This payment can't be sent right now.");
      return;
    }
    void executeTransfer();
  };

  const verifying = !receipt && Boolean(approver.ask);

  return (
    <DrawerPortal isOpen={isOpen} onClose={verifying ? approver.cancel : handleClose} zIndex="z-[100]">
      <motion.div
        layout
        role="dialog"
        aria-modal="true"
        aria-label={verifying ? "Verify Payment" : `Pay ${conversation.friend.name}`}
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{
          y: { duration: 0.24, ease: [0.16, 1, 0.3, 1] },
          layout: { duration: 0.24, ease: [0.16, 1, 0.3, 1] },
        }}
        className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] transform-gpu"
      >
        <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

        {!verifying ? (
          <div className={receipt ? "relative flex items-center justify-between px-5 sm:px-6 pt-3 pb-1 shrink-0" : "relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0"}>
            {receipt ? (
              <FazerReceiptHeader onClose={handleClose} />
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleClose}
                  className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                  aria-label="Back"
                >
                  <ArrowLeft className="size-4 stroke-[2.2]" />
                </button>

                <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center truncate px-2">
                  {`Pay ${conversation.friend.name}`}
                </h2>

                <button
                  type="button"
                  onClick={handleClose}
                  className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                  aria-label="Close"
                >
                  <X className="size-4" />
                </button>
              </>
            )}
          </div>
        ) : null}

        <AnimatePresence mode="wait" initial={false}>
        {receipt ? (
          <motion.div
            key="receipt"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.18 }}
            className="flex-1 min-h-0 flex flex-col"
          >
            <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 pt-2 sm:px-6">
              <FazerReceiptCard
                showHeader={false}
                title="Successfully Sent"
                subtitle={<>{receipt.amount} {receipt.token} sent to @{conversation.friend.handle.replace(/^@/, "")}</>}
                network={{ name: networkMode === "testnet" ? "Arc Testnet" : "Base", icon: networkMode === "testnet" ? "/brand/arc.svg" : "/brand/base.svg" }}
                networkFee={receipt.networkFee}
                fazerFee={receipt.fazerFee}
                txHash={{ hash: receipt.txHash, explorerUrl: receipt.txHash ? txUrl(receipt.txHash, primaryChainIdForMode(networkMode), networkMode) : null }}
                expandedRows={[
                  { label: "Recipient Received", value: <>{receipt.amount} {receipt.token}</> },
                  { label: "Sent to", value: <>@{conversation.friend.handle.replace(/^@/, "")}</> },
                  { label: "Timestamp", value: new Date().toLocaleString() },
                ]}
                onDone={handleClose}
                hideActions
              />
            </div>
            <WizardFooter>
              <FazerReceiptActions
                onDone={handleClose}
                secondaryAction={{ label: "Send another", onClick: handleSendAnother }}
              />
            </WizardFooter>
          </motion.div>
        ) : verifying ? (
          <motion.div
            key="verify"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.18 }}
            className="flex-1 overflow-y-auto no-scrollbar pt-2"
          >
            <VerifyPaymentSheet approver={approver} />
          </motion.div>
        ) : (
          <motion.form
            key="compose"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.18 }}
            onSubmit={handleSubmit}
            className="p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-muted/40 border border-border/60">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="relative size-7 shrink-0">
                  <AssetTokenIcon symbol={selectedToken} size={28} className="size-7 shrink-0" />
                  <span className="absolute -right-0.5 -bottom-0.5 size-3.5 rounded-full border border-card bg-card overflow-hidden grid place-items-center">
                    <Image src={isMainnet ? "/brand/base.svg" : "/brand/arc.svg"} alt="" width={14} height={14} className="size-full object-contain" />
                  </span>
                </span>
                <div className="min-w-0">
                  <div className="text-[14.5px] font-semibold text-foreground leading-tight">{selectedToken} on {isMainnet ? "Base" : "Arc"}</div>
                  <div className="text-[11.5px] text-muted-foreground leading-tight">{networkMode === "testnet" ? "Arc Testnet" : "Base"}</div>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[11px] text-muted-foreground leading-tight">Balance</div>
                {balanceLabel === null ? (
                  <Skeleton className="ml-auto mt-0.5 h-4 w-16 rounded-full" />
                ) : (
                  <div className="text-[13px] font-semibold fazer-num text-foreground leading-tight">{balanceLabel}</div>
                )}
              </div>
            </div>

            {isMainnet ? (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1 py-0.5">
                {["USDC", ...stocks.filter((stock) => stock.balance > 0 && stock.contractAddress !== null).map((stock) => stock.symbol)].map((symbol) => (
                  <button
                    key={symbol}
                    type="button"
                    onClick={() => {
                      setSelectedToken(symbol);
                      setError(null);
                    }}
                    className={selectedToken === symbol
                      ? "shrink-0 px-3 py-1.5 rounded-full bg-theme-btn text-white text-[12.5px] font-semibold transition-all cursor-pointer"
                      : "shrink-0 px-3 py-1.5 rounded-full bg-muted/60 hover:bg-muted text-[12.5px] font-semibold text-foreground transition-colors cursor-pointer"}
                  >
                    {symbol}
                  </button>
                ))}
              </div>
            ) : null}

            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9.]/g, "");
                setAmount(v);
                setError(null);
              }}
              placeholder="0.00"
              disabled={busy}
              className="w-full h-14 px-4 rounded-2xl bg-muted/40 border border-border text-center text-[28px] font-bold fazer-num text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-foreground/40 transition-colors"
            />

            <div className="flex items-center justify-center gap-2">
              {["5", "10", "25", "100"].map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => {
                    setAmount(chip);
                    setError(null);
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-muted/60 hover:bg-muted text-[13px] font-semibold text-foreground transition-colors cursor-pointer"
                >
                  ${chip}
                </button>
              ))}
            </div>

            <SpendLimitAlert
              open={isOverDailyLimit}
              action="send"
              dailyLimit={spendSettings.dailyLimitStr}
              remaining={spendSettings.remainingStr}
              amount={normalizedAmount}
              onCancel={() => setAmount("")}
            />

            {quoteStatus === "loading" ? (
              <p className="text-[12.5px] text-muted-foreground text-center">Checking balance, fees and limits…</p>
            ) : null}
            {quote?.canExecute ? (
              <p className="text-[12.5px] text-muted-foreground text-center">
                {quote.feeMode === "sponsored"
                  ? `Free sponsored gas${quote.arcQuota ? ` - ${quote.arcQuota.remaining}/${quote.arcQuota.limit} left today` : ""}`
                  : `Fee ${quote.totalFeeUsdc} USDC - sends ${quote.recipientReceiveUsdc} USDC`}
              </p>
            ) : null}
            {displayError ? (
              <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                {displayError}
              </p>
            ) : quote && !quote.canExecute ? (
              <p role="alert" className="text-[13px] font-medium text-destructive text-center">
                {quote.blockMessage ?? "This payment can't be sent right now."}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={
                busy ||
                !normalizedAmount ||
                Boolean(localAmountError) ||
                isOverDailyLimit ||
                quoteStatus === "loading" ||
                quoteStatus === "error" ||
                !quote?.canExecute
              }
              className="w-full h-12 rounded-full bg-theme-btn text-white font-semibold text-[15px] flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-40 transition-all active:scale-[0.98] cursor-pointer shadow-none! [box-shadow:none]!"
            >
              {busy || quoteStatus === "loading" ? <Loader2 className="size-4 animate-spin" /> : null}
              Send {selectedToken}
            </button>
          </motion.form>
        )}
        </AnimatePresence>
      </motion.div>
      <PasskeyApprovalSheet approver={approver} />
    </DrawerPortal>
  );
}
