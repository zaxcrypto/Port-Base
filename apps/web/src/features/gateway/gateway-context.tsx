"use client";

import { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from "react";
import { usePathname } from "next/navigation";
import { toast } from "@/components/dynamic-island-toast";
import { FloatingApprovalSheet } from "@/components/floating-approval-sheet";
import { ApiError } from "@/lib/api/client";
import { onClientStateReset } from "@/lib/client-state-reset";
import { fetchWithMfaStepUp, MFA_STEP_UP_HEADER, requestMfaStepUp } from "@/lib/mfa-step-up-bus";
import { networkModeHeaders, useNetworkMode } from "@/lib/network-mode-client";
import { isMinimalExtensionWindow } from "@/lib/focused-pay";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { type Approval, ApprovalStopped, asksForApproval, useApproval } from "@/lib/use-approval";
import { appLockBlocksLiveReads, useLiveWallet } from "@/lib/use-live-wallet";
import { startVisibilityGatedInterval } from "@/lib/visibility-poll";
import type {
  GatewayChain,
  DepositStep,
  DepositTxState,
  ClaimStep,
  ClaimTxState,
  IndexingDeposit,
  GatewayHistoryItem,
} from "./types";
import { GATEWAY_CHAINS } from "./chains";

interface GatewayContextType {
  depositorAddress: string | null;
  availableBalance: number;
  maxMintableBalance: number;
  totalIndexingAmount: number;
  indexingDeposits: IndexingDeposit[];
  sourceBalances: Record<string, number>;
  activeDeposit: DepositTxState | null;
  activeClaim: ClaimTxState | null;
  history: GatewayHistoryItem[];
  isInitialLoading: boolean;
  isRefreshing: boolean;
  isGatewayDrawerOpen: boolean;
  setIsGatewayDrawerOpen: (open: boolean) => void;
  refreshGateway: () => Promise<void>;
  startDeposit: (params: { sourceChain: GatewayChain; amount: string; token?: "USDC" | "EURC" }) => void;
  resetDeposit: () => void;
  startClaim: (params: {
    destChain: GatewayChain;
    amount: string;
    token?: "USDC" | "EURC";
    receiveAmount: string;
    recipientAddress: string;
    isExternalWallet: boolean;
    useForwarding: boolean;
  }) => void;
  resetClaim: () => void;
  updateSourceBalance: (chainId: string, delta: number) => void;
}

const GatewayContext = createContext<GatewayContextType | null>(null);

async function readNdjsonStream<T extends Record<string, unknown>>(
  res: Response,
  onEvent: (event: T) => void,
): Promise<T> {
  if (!res.ok) {
    const errJson = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(errJson?.error?.message || `Request failed (${res.status})`);
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/x-ndjson") || !res.body) {
    const data = (await res.json().catch(() => null)) as T | null;
    if (!data) throw new Error("Empty server response");
    onEvent(data);
    return data;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastEvent: T | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIdx: number;
    while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (!line) continue;
      const evt = JSON.parse(line) as T;
      lastEvent = evt;
      onEvent(evt);
    }
  }

  const tail = buffer.trim();
  if (tail) {
    const evt = JSON.parse(tail) as T;
    lastEvent = evt;
    onEvent(evt);
  }

  if (!lastEvent) throw new Error("Stream ended without a response");
  return lastEvent;
}

export function GatewayProvider({ children }: { children: React.ReactNode }) {
  const minimal = isMinimalExtensionWindow();
  const pathname = usePathname();
  const onAnotherSite = useOnAnotherSite();
  const [networkMode] = useNetworkMode();
  const gatewayApprover = useApproval({ passkeyOnly: onAnotherSite });
  const [isGatewayDrawerOpen, setIsGatewayDrawerOpen] = useState(false);
  const isGatewaySurfaceOpen = Boolean(pathname?.startsWith("/gateway") || isGatewayDrawerOpen);
  const { remote, multiChainBalances, reload: reloadWallet } = useLiveWallet({
    enabled: !minimal && isGatewaySurfaceOpen,
    includeNotifications: false,
  });
  const [depositorAddress, setDepositorAddress] = useState<string | null>(null);
  const [availableBalance, setAvailableBalance] = useState<number>(0);
  const [maxMintableBalance, setMaxMintableBalance] = useState<number>(0);
  const [indexingDeposits, setIndexingDeposits] = useState<IndexingDeposit[]>([]);
  const [balanceDeltas, setBalanceDeltas] = useState<Record<string, number>>({});
  const [activeDeposit, setActiveDeposit] = useState<DepositTxState | null>(null);
  const [activeClaim, setActiveClaim] = useState<ClaimTxState | null>(null);
  const [history, setHistory] = useState<GatewayHistoryItem[]>([]);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshSeqRef = useRef(0);
  const previousNetworkModeRef = useRef(networkMode);

  // Derive live on-chain source balances directly from Fazer's multi-chain wallet state
  const sourceBalances = useMemo(() => {
    const next: Record<string, number> = {};
    for (const c of GATEWAY_CHAINS) {
      const base =
        c.id === "arc" && remote.status === "ready" && remote.data.wallet
          ? Number(remote.data.wallet.balance) || 0
          : multiChainBalances[c.id]?.usdc ?? 0;
      next[c.id] = Math.max(0, +(base + (balanceDeltas[c.id] ?? 0)).toFixed(4));
    }
    return next;
  }, [remote, multiChainBalances, balanceDeltas]);

  const effectiveDepositorAddress =
    depositorAddress ?? (remote.status === "ready" ? remote.data.wallet?.address ?? null : null);

  const refreshGateway = useCallback(async () => {
    if (appLockBlocksLiveReads()) return;
    const seq = ++refreshSeqRef.current;
    setIsRefreshing(true);
    try {
      const [balRes, histRes] = await Promise.all([
        fetch("/api/gateway/balance", { cache: "no-store", headers: networkModeHeaders(undefined, networkMode) }),
        fetch("/api/gateway/history", { cache: "no-store", headers: networkModeHeaders(undefined, networkMode) }),
      ]);
      if (seq !== refreshSeqRef.current) return;
      if (balRes.ok) {
        const balData = (await balRes.json()) as {
          depositor?: string;
          availableUsdc?: number;
          maxMintableUsdc?: number;
          indexingDeposits?: Array<{
            id: string;
            sourceChain: string;
            amountUsdc: number;
            txHash: string | null;
            createdAt: string;
          }>;
        };
        if (balData.depositor) {
          setDepositorAddress(balData.depositor);
        }
        if (typeof balData.availableUsdc === "number") {
          setAvailableBalance(balData.availableUsdc);
        }
        if (typeof balData.maxMintableUsdc === "number") {
          setMaxMintableBalance(balData.maxMintableUsdc);
        } else if (typeof balData.availableUsdc === "number") {
          setMaxMintableBalance(balData.availableUsdc);
        }
        if (Array.isArray(balData.indexingDeposits)) {
          setIndexingDeposits(
            balData.indexingDeposits.map((d) => {
              const chain = GATEWAY_CHAINS.find((c) => c.id === d.sourceChain) ?? GATEWAY_CHAINS[0];
              return {
                id: d.id,
                amount: d.amountUsdc,
                sourceChain: chain,
                txHash: d.txHash || "",
                startedAt: new Date(d.createdAt).getTime(),
              };
            })
          );
          if (balData.indexingDeposits.length === 0) {
            setActiveDeposit((prev) =>
              prev && prev.currentStep === 5 && !prev.isCompleted && !prev.isFailed
                ? { ...prev, currentStep: 6, isActive: false, isCompleted: true }
                : prev
            );
          }
        }
      }

      if (histRes.ok) {
        const histData = (await histRes.json()) as {
          deposits?: Array<{
            id: string;
            sourceChain: string;
            token: "USDC" | "EURC";
            amountUsdc: string;
            txHash: string | null;
            status: string;
            createdAt: string;
          }>;
          mints?: Array<{
            id: string;
            destChain: string;
            recipient: string;
            token: "USDC" | "EURC";
            amountUsdc: string;
            mintTxHash: string | null;
            status: string;
            createdAt: string;
          }>;
        };

        const mappedDeposits: GatewayHistoryItem[] = (histData.deposits ?? []).map((d) => {
          const chain = GATEWAY_CHAINS.find((c) => c.id === d.sourceChain) ?? GATEWAY_CHAINS[0];
          return {
            id: d.id,
            type: "deposit",
            amount: Number(d.amountUsdc) || 0,
            sourceChain: chain.name,
            chainId: chain.id,
            status: d.status === "finalized" ? "available" : d.status === "failed" ? "failed" : "indexing",
            txHash: d.txHash || "",
            timestamp: new Date(d.createdAt).getTime(),
          };
        });

        const mappedMints: GatewayHistoryItem[] = (histData.mints ?? []).map((m) => {
          const chain = GATEWAY_CHAINS.find((c) => c.id === m.destChain) ?? GATEWAY_CHAINS[0];
          return {
            id: m.id,
            type: "claim",
            amount: Number(m.amountUsdc) || 0,
            destChain: chain.name,
            chainId: chain.id,
            status: m.status === "finalized" ? "completed" : m.status === "failed" ? "failed" : "processing",
            txHash: m.mintTxHash || "",
            recipientAddress: m.recipient,
            timestamp: new Date(m.createdAt).getTime(),
          };
        });

        setHistory([...mappedDeposits, ...mappedMints].sort((a, b) => b.timestamp - a.timestamp));
      }
    } catch {
      // ignore transient network errors
    } finally {
      setIsInitialLoading(false);
      setIsRefreshing(false);
    }
  }, [networkMode]);

  useEffect(() => {
    return onClientStateReset(() => {
      refreshSeqRef.current += 1;
      setDepositorAddress(null);
      setAvailableBalance(0);
      setMaxMintableBalance(0);
      setIndexingDeposits([]);
      setBalanceDeltas({});
      setActiveDeposit(null);
      setActiveClaim(null);
      setHistory([]);
      setIsGatewayDrawerOpen(false);
    });
  }, []);

  useEffect(() => {
    if (previousNetworkModeRef.current === networkMode) return;
    previousNetworkModeRef.current = networkMode;
    refreshSeqRef.current += 1;
    setAvailableBalance(0);
    setMaxMintableBalance(0);
    setIndexingDeposits([]);
    setHistory([]);
    setBalanceDeltas({});
    setActiveDeposit(null);
    setActiveClaim(null);
  }, [networkMode]);

  useEffect(() => {
    if (isMinimalExtensionWindow() || !isGatewaySurfaceOpen) return;
    const timer = setTimeout(() => {
      void refreshGateway();
    }, 0);
    return () => clearTimeout(timer);
  }, [isGatewaySurfaceOpen, refreshGateway]);

  // Poll Gateway live balance every 10s while deposits are indexing
  useEffect(() => {
    if (indexingDeposits.length === 0) return;
    return startVisibilityGatedInterval(() => void refreshGateway(), 10_000);
  }, [indexingDeposits.length, refreshGateway]);

  // Poll every 8s while any mint is still processing: each refresh re-reads history, which
  // triggers the server-side sweep, so a mint never sits visually stuck awaiting its hash.
  const hasProcessingMint = history.some((item) => item.type === "claim" && item.status === "processing");
  useEffect(() => {
    if (!hasProcessingMint) return;
    return startVisibilityGatedInterval(() => void refreshGateway(), 8_000);
  }, [hasProcessingMint, refreshGateway]);

  const startDeposit = useCallback(
    ({ sourceChain, amount, token }: { sourceChain: GatewayChain; amount: string; token?: "USDC" | "EURC" }) => {
      const id = `dep-${Date.now()}`;
      const selectedToken = token || "USDC";

      setActiveDeposit({
        id,
        isActive: true,
        isCompleted: false,
        isFailed: false,
        currentStep: 1,
        sourceChain,
        amount,
        token: selectedToken,
        txHash: "",
        startTime: Date.now(),
      });

      void (async () => {
        try {
          const idempotencyKey = crypto.randomUUID();
          // Tier 1 Self-Move: Vault/Gateway deposit moves USDC from user's own wallet to their own
          // Gateway balance - direct execution with zero auth friction (framed cross-site still uses passkeyOnly).
          const postDeposit = async (approval: Approval | null) => {
            const response = await fetch("/api/gateway/deposit", {
              method: "POST",
              headers: networkModeHeaders({ "content-type": "application/json", accept: "application/x-ndjson" }, networkMode),
              body: JSON.stringify({
                sourceChain: sourceChain.id,
                amount,
                token: selectedToken,
                idempotencyKey,
                ...(onAnotherSite ? { onAnotherSite: true } : {}),
                ...(approval ?? {}),
              }),
            });
            if (!response.ok) {
              const errData = (await response.json().catch(() => null)) as {
                error?: { code?: string; message?: string };
              } | null;
              throw new ApiError(
                response.status,
                (errData?.error?.code ?? "INTERNAL") as ApiError["code"],
                errData?.error?.message || "Gateway deposit failed",
              );
            }
            return response;
          };
          const res = onAnotherSite
            ? await gatewayApprover.run(
                {
                  type: "transfer",
                  kind: "gateway_deposit",
                  chain: sourceChain.id,
                  recipient: depositorAddress || "self",
                  amount,
                  idempotencyKey,
                },
                (approval) => postDeposit(approval),
              )
            : await postDeposit(null);

          const finalEvt = await readNdjsonStream<{
            step?: number;
            done?: boolean;
            id?: string | null;
            depositId?: string | null;
            indexingUsdc?: number;
            availableUsdc?: number;
            status?: "finalized" | "indexing";
            approvalTxHash?: string | null;
            txHash?: string;
            error?: { message?: string };
          }>(res, (evt) => {
            if (typeof evt.step === "number" && !evt.done && !evt.error) {
              const step = Math.min(6, Math.max(1, evt.step)) as DepositStep;
              setActiveDeposit((prev) =>
                prev && prev.id === id
                  ? {
                    ...prev,
                    currentStep: step,
                    ...(evt.approvalTxHash ? { approvalTxHash: evt.approvalTxHash } : {}),
                    ...(evt.txHash ? { txHash: evt.txHash } : {}),
                  }
                  : prev
              );
              if (step === 5) {
                const depId = evt.depositId || id;
                const depAmt = typeof evt.indexingUsdc === "number" ? evt.indexingUsdc : Number(amount) || 0;
                setIndexingDeposits((prev) => {
                  if (prev.some((d) => d.id === depId)) return prev;
                  return [
                    {
                      id: depId,
                      amount: depAmt,
                      sourceChain,
                      txHash: evt.txHash || "",
                      startedAt: Date.now(),
                    },
                    ...prev,
                  ];
                });
              }
            }
          });

          if (finalEvt.error?.message || !finalEvt.txHash) {
            throw new Error(finalEvt.error?.message || "Gateway deposit failed");
          }

          if (finalEvt.status === "finalized") {
            const finalizedId = finalEvt.id || id;
            setIndexingDeposits((prev) => prev.filter((d) => d.id !== finalizedId && d.id !== id));
            if (typeof finalEvt.availableUsdc === "number") {
              setAvailableBalance(finalEvt.availableUsdc);
            }
            toast.success(`${amount} ${selectedToken} Deposited!`, {
              description: `Confirmed & indexed to your Unified Gateway balance.`,
            });
            setActiveDeposit((prev) =>
              prev && prev.id === id
                ? { ...prev, currentStep: 6, isActive: false, isCompleted: true, txHash: finalEvt.txHash! }
                : prev
            );
          } else {
            toast.info(`${amount} ${selectedToken} Confirmed on ${sourceChain.name}`, {
              description: `Waiting for Circle Gateway indexing to finish...`,
            });
            setActiveDeposit((prev) =>
              prev && prev.id === id
                ? { ...prev, currentStep: 5, isActive: true, isCompleted: false, txHash: finalEvt.txHash! }
                : prev
            );
          }
          void refreshGateway();
          reloadWallet();
        } catch (err) {
          if (err instanceof ApprovalStopped && err.reason === "cancelled") {
            setActiveDeposit(null);
            return;
          }
          const msg = err instanceof Error ? err.message : "Gateway deposit failed";
          toast.error(msg);
          setActiveDeposit((prev) =>
            prev && prev.id === id
              ? { ...prev, isActive: false, isFailed: true, errorMessage: msg }
              : prev
          );
        }
      })();
    },
    [refreshGateway, reloadWallet, networkMode]
  );

  const resetDeposit = useCallback(() => {
    setActiveDeposit(null);
  }, []);

  const startClaim = useCallback(
    ({
      destChain,
      amount,
      token,
      receiveAmount,
      recipientAddress,
      isExternalWallet,
      useForwarding,
    }: {
      destChain: GatewayChain;
      amount: string;
      token?: "USDC" | "EURC";
      receiveAmount: string;
      recipientAddress: string;
      isExternalWallet: boolean;
      useForwarding: boolean;
    }) => {
      const id = `clm-${Date.now()}`;
      const selectedToken = token || "USDC";

      setActiveClaim({
        id,
        isActive: true,
        isCompleted: false,
        isFailed: false,
        currentStep: 1,
        destChain,
        amount,
        token: selectedToken,
        receiveAmount,
        recipientAddress,
        isExternalWallet,
        useForwarding,
        transferId: "",
        txHash: "",
        startTime: Date.now(),
      });

      void (async () => {
        try {
          const idempotencyKey = crypto.randomUUID();
          const postMint = async (approval: Approval | null, stepUpToken: string | null) => {
            const headers = networkModeHeaders({ "content-type": "application/json", accept: "application/x-ndjson" }, networkMode);
            if (stepUpToken) headers.set(MFA_STEP_UP_HEADER, stepUpToken);
            const response = await fetchWithMfaStepUp(
              "/api/gateway/mint",
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  destChain: destChain.id,
                  amount,
                  token: selectedToken,
                  recipient: isExternalWallet ? recipientAddress : undefined,
                  useForwarder: useForwarding,
                  idempotencyKey,
                  ...(onAnotherSite ? { onAnotherSite: true } : {}),
                  ...(approval ?? {}),
                }),
              },
              "gateway",
              "Confirm Gateway Withdraw",
            );
            if (!response.ok) {
              const errData = (await response.json().catch(() => null)) as {
                error?: { code?: string; message?: string };
              } | null;
              throw new ApiError(
                response.status,
                (errData?.error?.code ?? "INTERNAL") as ApiError["code"],
                errData?.error?.message || "Gateway mint failed",
              );
            }
            return response;
          };

          let res: Response;
          if (onAnotherSite) {
            res = await gatewayApprover.run(
              {
                type: "transfer",
                kind: "gateway_mint",
                chain: destChain.id,
                recipient: isExternalWallet ? recipientAddress : depositorAddress || "self",
                amount,
                idempotencyKey,
              },
              (approval) => postMint(approval, null),
            );
          } else if (!isExternalWallet) {
            // Tier 1 Self-Move: own-wallet Gateway withdrawal executes directly with zero auth friction.
            res = await postMint(null, null);
          } else {
            // Tier 2 External Withdraw: canonical Smart-Default sheet (Passkey -> 6-Digit PIN only).
            let stepUpToken: string | null = null;
            let result: Response | null = null;
            for (let round = 1; round <= 3; round++) {
              try {
                result = await postMint(null, stepUpToken);
                break;
              } catch (err) {
                if (!asksForApproval(err) || round === 3) throw err;
                stepUpToken = await requestMfaStepUp("gateway", "Confirm Gateway Withdraw");
                if (!stepUpToken) throw new ApprovalStopped("cancelled", "Nothing was approved.");
              }
            }
            res = result!;
          }

          const data = await readNdjsonStream<{
            step?: number;
            done?: boolean;
            recipient?: string | null;
            delegateTxHash?: string | null;
            transferId?: string | null;
            mintTxHash?: string | null;
            status?: string;
            error?: { message?: string };
          }>(res, (evt) => {
            if (typeof evt.step === "number" && !evt.done && !evt.error) {
              const step = Math.min(5, Math.max(1, evt.step)) as ClaimStep;
              setActiveClaim((prev) =>
                prev && prev.id === id
                  ? {
                    ...prev,
                    currentStep: step,
                    ...(evt.recipient ? { recipientAddress: evt.recipient } : {}),
                    ...(evt.delegateTxHash ? { delegateTxHash: evt.delegateTxHash } : {}),
                    ...(evt.transferId ? { transferId: evt.transferId } : {}),
                    ...(evt.mintTxHash ? { txHash: evt.mintTxHash } : {}),
                  }
                  : prev
              );
            }
          });

          if (data.error?.message) {
            throw new Error(data.error.message);
          }

          const isFinalized = data?.status === "finalized" && Boolean(data?.mintTxHash);
          if (isFinalized) {
            toast.success(`${receiveAmount} ${selectedToken} Minted!`, {
              description: `Minted on ${destChain.name} to ${recipientAddress.slice(0, 6)}...${recipientAddress.slice(-4)}.`,
            });
          } else {
            toast.info("Gateway transfer processing", {
              description: "Destination mint is settling via relayer/forwarder.",
            });
          }

          setActiveClaim((prev) =>
            prev && prev.id === id
              ? {
                ...prev,
                currentStep: isFinalized ? 5 : 4,
                isActive: !isFinalized,
                isCompleted: isFinalized,
                transferId: data?.transferId || prev.transferId,
                txHash: data?.mintTxHash || prev.txHash,
              }
              : prev
          );
          void refreshGateway();
          reloadWallet();
        } catch (err) {
          if (err instanceof ApprovalStopped && err.reason === "cancelled") {
            setActiveClaim(null);
            return;
          }
          const msg = err instanceof Error ? err.message : "Gateway mint failed";
          toast.error(msg);
          setActiveClaim((prev) =>
            prev && prev.id === id
              ? { ...prev, isActive: false, isFailed: true, errorMessage: msg }
              : prev
          );
        }
      })();
    },
    [refreshGateway, reloadWallet, networkMode]
  );

  const resetClaim = useCallback(() => {
    setActiveClaim(null);
  }, []);

  const updateSourceBalance = useCallback((chainId: string, delta: number) => {
    setBalanceDeltas((d) => ({
      ...d,
      [chainId]: (d[chainId] ?? 0) + delta,
    }));
  }, []);

  const totalIndexingAmount = indexingDeposits.reduce((sum, item) => sum + item.amount, 0);

  return (
    <GatewayContext.Provider
      value={{
        depositorAddress: effectiveDepositorAddress,
        availableBalance,
        maxMintableBalance,
        totalIndexingAmount,
        indexingDeposits,
        sourceBalances,
        activeDeposit,
        activeClaim,
        history,
        isInitialLoading,
        isRefreshing,
        isGatewayDrawerOpen,
        setIsGatewayDrawerOpen,
        refreshGateway,
        startDeposit,
        resetDeposit,
        startClaim,
        resetClaim,
        updateSourceBalance,
      }}
    >
      {children}
      <FloatingApprovalSheet approver={gatewayApprover} />
    </GatewayContext.Provider>
  );
}

export function useGateway() {
  const ctx = useContext(GatewayContext);
  if (!ctx) throw new Error("useGateway must be used inside GatewayProvider");
  return ctx;
}
