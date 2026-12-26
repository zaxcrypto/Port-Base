"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { FloatingApprovalSheet } from "@/components/floating-approval-sheet";
import { ApiError } from "@/lib/api/client";
import { emitBridgeHistoryRefresh } from "@/lib/bridge-history";
import {
  getActiveUserId,
  onActiveUserChange,
  onClientStateReset,
  purgeLegacyUnscopedKeys,
  readUserScopedJson,
  removeUserScopedKey,
  writeUserScopedJson,
} from "@/lib/client-state-reset";
import { isLandingDemoPath } from "@/features/landing-demo/paths";
import { isTransientHttpStatus, withSilentRetry } from "@/lib/fetch-retry";
import { createVisibilitySseController } from "@/lib/sse-visibility";
import { startVisibilityGatedInterval } from "@/lib/visibility-poll";
import { fetchWithMfaStepUp, MFA_STEP_UP_HEADER, requestMfaStepUp } from "@/lib/mfa-step-up-bus";
import { useOnAnotherSite } from "@/lib/on-another-site";
import { type Approval, ApprovalStopped, asksForApproval, useApproval } from "@/lib/use-approval";
import type { Address, Hex } from "viem";
import {
  cctpChainsForMode,
  type CctpChainId,
} from "@/lib/cctp-chains";
import { parseNetworkMode, type NetworkMode } from "@/lib/network-mode";
import { networkModeHeaders, readNetworkMode, useNetworkMode } from "@/lib/network-mode-client";

export type BridgeStep = 1 | 2 | 3 | 4 | 5;

/** The burn stream carried an explicit error line: the server confirmed nothing executed.
 *  Transport drops never use this type, so they can never be mistaken for a failed burn. */
export class BridgeServerError extends Error {}

export type BridgeStartErrorOutcome = "failure" | "reconnect" | "reset";

/**
 * Classifies an error escaping the burn-start flow. The deciding question is never "did something
 * throw" but "is it certain no burn executed":
 * - an explicit server error line or a definite pre-execution rejection (400) is a real failure;
 * - a cancelled approval is a clean reset;
 * - everything else - transport drops, 409 in-progress conflicts, 5xx, unknowns - is ambiguous,
 *   because the burn may be executing or mined already, so the only honest answer is reconnecting
 *   and letting the idempotency-key recovery poll find the truth.
 */
export function classifyBridgeStartError(err: unknown): BridgeStartErrorOutcome {
  if (err instanceof ApprovalStopped) return "reset";
  if (err instanceof BridgeServerError) return "failure";
  if (err instanceof ApiError && err.status === 400) return "failure";
  return "reconnect";
}

export interface BridgeClaimPayload {
  message: Hex;
  attestation: Hex;
  messageTransmitter: Address;
  destChainId: number;
}

export interface BridgeTxState {
  isActive: boolean;
  isCompleted: boolean;
  isFailed?: boolean;
  // Transport dropped before the burn hash arrived: recovering, never a failure.
  isReconnecting?: boolean;
  // Client-generated key of the burn attempt, persisted so a drop or reload can always
  // find the transfer again through /api/bridge/burn/status.
  idempotencyKey?: string;
  errorMessage?: string;
  currentStep: BridgeStep;
  sourceChainId: CctpChainId;
  destChainId: CctpChainId;
  sourceChain: string;
  destChain: string;
  amount: string;
  receiveAmount: string;
  isManualClaim: boolean;
  networkMode?: NetworkMode;
  startTime: number;
  approvalTxHash?: string;
  approvalExplorerUrl?: string;
  burnTxHash?: string;
  burnExplorerUrl?: string;
  mintTxHash?: string;
  mintExplorerUrl?: string;
  claimPayload?: BridgeClaimPayload;
}

interface StartBridgeParams {
  sourceChainId: CctpChainId;
  destChainId: CctpChainId;
  sourceChain: string;
  destChain: string;
  amount: string;
  receiveAmount: string;
  isManualClaim: boolean;
  fastTransfer?: boolean;
  recipientAddress?: string | null;
  quoteToken?: string;
}

export type StartBridgeInput = StartBridgeParams;

export interface BridgeContextType {
  txState: BridgeTxState | null;
  startBridge: (params: StartBridgeParams) => Promise<void>;
  executeManualClaim: () => Promise<void>;
  isClaimingManual: boolean;
  retryBridge: () => void;
  resetBridge: () => void;
  isBridgeDrawerOpen: boolean;
  setIsBridgeDrawerOpen: (open: boolean) => void;
}

/** User-scoped localStorage suffix -> `fazer:u:<userId>:cctp_bridge_state`. */
export const BRIDGE_STORAGE_SUFFIX = "cctp_bridge_state";

function bridgeStorageSuffix(mode: NetworkMode): string {
  return mode === "mainnet" ? BRIDGE_STORAGE_SUFFIX : `${BRIDGE_STORAGE_SUFFIX}:${mode}`;
}

function bridgeStateMode(state: Pick<BridgeTxState, "networkMode"> | null | undefined): NetworkMode {
  return parseNetworkMode(state?.networkMode);
}

/**
 * Loads persisted CCTP bridge state for `userId` only, purging legacy unscoped keys and
 * discarding stale already-completed receipts so they never stick across sessions/reopens.
 */
export function loadScopedBridgeState(userId: string | null, inputMode: unknown = "mainnet"): BridgeTxState | null {
  purgeLegacyUnscopedKeys();
  if (!userId) return null;
  const mode = parseNetworkMode(inputMode);
  const suffix = bridgeStorageSuffix(mode);
  const restored = normalizeBridgeTxState(
    readUserScopedJson<BridgeTxState>(userId, suffix),
  );
  if (!restored) return null;
  if (restored.isCompleted) {
    removeUserScopedKey(userId, suffix);
    return null;
  }
  // A reload always loses the burn POST stream. If the hash never arrived, the idempotency-key
  // recovery poll is the only way forward, so the restored state resumes in reconnecting.
  if (restored.isActive && !restored.isFailed && !restored.burnTxHash && !restored.claimPayload) {
    return { ...restored, isReconnecting: true };
  }
  return restored;
}

/**
 * Persists only in-flight / actionable CCTP bridge state under `fazer:u:<userId>:cctp_bridge_state`.
 * Completed receipts are kept in memory until Done/close and never written to storage.
 */
export function persistScopedBridgeState(userId: string | null, state: BridgeTxState | null, inputMode: unknown = "mainnet"): void {
  if (!userId) return;
  const mode = parseNetworkMode(inputMode);
  const suffix = bridgeStorageSuffix(mode);
  if (!state || state.isCompleted) {
    removeUserScopedKey(userId, suffix);
    return;
  }
  // Never write a still-open in-memory transfer into the opposite mode during a mode transition.
  if (bridgeStateMode(state) !== mode) return;
  writeUserScopedJson(userId, suffix, state);
}

const BridgeContext = createContext<BridgeContextType | null>(null);

/**
 * Supplies a ready-made bridge state to `CctpBridgeView` instead of the live provider. The landing
 * page's demo uses it to play a transfer from local state; it reads and writes nothing.
 */
export function BridgeStateProvider({ value, children }: { value: BridgeContextType; children: React.ReactNode }) {
  return <BridgeContext.Provider value={value}>{children}</BridgeContext.Provider>;
}
/**
 * Enforces strict mutual exclusion on `BridgeTxState` so `isCompleted` and `isFailed` can NEVER
 * be true simultaneously (eliminating the split Retry + Done UI bug and healing stale localStorage).
 */
function normalizeBridgeTxState(state: BridgeTxState | null): BridgeTxState | null {
  if (!state) return null;
  if (state.isCompleted || Boolean(state.mintTxHash)) {
    return {
      ...state,
      isActive: false,
      isCompleted: true,
      isFailed: false,
      errorMessage: undefined,
      currentStep: (state.isManualClaim ? 5 : 4) as BridgeStep,
    };
  }
  if (state.isFailed) {
    return {
      ...state,
      isActive: false,
      isCompleted: false,
      isFailed: true,
    };
  }
  return state;
}

export function BridgeProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const landingDemo = isLandingDemoPath(pathname ?? "");
  const [networkMode] = useNetworkMode();
  const onAnotherSite = useOnAnotherSite();
  const bridgeApprover = useApproval({ passkeyOnly: onAnotherSite });
  const [txState, setTxStateRaw] = useState<BridgeTxState | null>(null);
  const [activeUserId, setActiveUserId] = useState<string | null>(() => getActiveUserId());
  const [isBridgeDrawerOpen, setIsBridgeDrawerOpen] = useState(false);
  const [isClaimingManual, setIsClaimingManual] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const activeRunIdRef = useRef<number>(0);
  const activeStreamParamsRef = useRef<{
    burnTxHash: string;
    sourceChainId: CctpChainId;
    destChainId: CctpChainId;
    isManualClaim: boolean;
    runId: number;
  } | null>(null);
  const isStartingRef = useRef<boolean>(false);
  const completionRefreshKeyRef = useRef<string | null>(null);

  const setTxState = (
    updater: BridgeTxState | null | ((prev: BridgeTxState | null) => BridgeTxState | null),
  ) => {
    setTxStateRaw((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      return normalizeBridgeTxState(next);
    });
  };

  const stopStream = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  // Purge any legacy unscoped bridge keys immediately on mount & stay synced with session user.
  useEffect(() => {
    purgeLegacyUnscopedKeys();
    const unsubUser = onActiveUserChange((uid) => {
      setActiveUserId(uid);
    });
    const unsubReset = onClientStateReset(() => {
      activeRunIdRef.current += 1;
      isStartingRef.current = false;
      activeStreamParamsRef.current = null;
      stopStream();
      setTxStateRaw(null);
      setIsClaimingManual(false);
      setIsBridgeDrawerOpen(false);
    });
    return () => {
      unsubUser();
      unsubReset();
    };
  }, [stopStream]);

  // Hydrate strictly from the active user's scoped key whenever activeUserId changes. Landing demo
  // documents never hydrate or persist bridge state: even a browser with a transfer in flight must
  // render them without touching the account's live recovery stream.
  useEffect(() => {
    activeStreamParamsRef.current = null;
    stopStream();
    setTxStateRaw(landingDemo ? null : loadScopedBridgeState(activeUserId, networkMode));
  }, [activeUserId, networkMode, stopStream, landingDemo]);

  useEffect(() => {
    if (landingDemo) return;
    persistScopedBridgeState(activeUserId, txState, networkMode);
  }, [activeUserId, txState, networkMode, landingDemo]);

  // Bridge completion is the invalidation signal for history. The drawer listens for this
  // event and refetches in the transfer's own network mode.
  useEffect(() => {
    if (!txState?.isCompleted) {
      if (!txState) completionRefreshKeyRef.current = null;
      return;
    }
    const completionKey =
      txState.mintTxHash ?? txState.idempotencyKey ?? `${txState.sourceChainId}:${txState.destChainId}:${txState.startTime}`;
    if (completionRefreshKeyRef.current === completionKey) return;
    completionRefreshKeyRef.current = completionKey;
    emitBridgeHistoryRefresh(parseNetworkMode(txState.networkMode ?? networkMode));
  }, [networkMode, txState]);

  useEffect(() => () => stopStream(), [stopStream]);

  useEffect(() => {
    if (!txState || txState.isCompleted || txState.isFailed || !txState.isActive || txState.claimPayload) {
      activeStreamParamsRef.current = null;
    }
  }, [txState]);

  const attachStream = (
    burnTxHash: string,
    sourceChainId: CctpChainId,
    destChainId: CctpChainId,
    isManualClaim: boolean,
    expectedRunId?: number,
  ) => {
    stopStream();
    const runId = expectedRunId ?? activeRunIdRef.current;
    const streamMode = parseNetworkMode(txState?.networkMode ?? readNetworkMode());
    const url = `/api/bridge/stream?txHash=${encodeURIComponent(burnTxHash)}&sourceChain=${sourceChainId}&destChain=${destChainId}&autoMint=${isManualClaim ? "false" : "true"}&networkMode=${streamMode}`;
    const es = new EventSource(url);
    eventSourceRef.current = es;
    activeStreamParamsRef.current = { burnTxHash, sourceChainId, destChainId, isManualClaim, runId };

    es.addEventListener("status", (event: MessageEvent<string>) => {
      if (runId !== activeRunIdRef.current) return;
      try {
        const data = JSON.parse(event.data) as {
          step?: BridgeStep;
          phase?: string;
          burnTxHash?: string;
          burnExplorerUrl?: string;
          mintTxHash?: string;
          mintExplorerUrl?: string;
          message?: Hex;
          attestation?: Hex;
          messageTransmitter?: Address;
          destChainId?: number;
          errorMessage?: string;
        };

        setTxState((prev) => {
          if (!prev || prev.isCompleted) return prev;
          if (prev.burnTxHash && prev.burnTxHash.toLowerCase() !== burnTxHash.toLowerCase()) {
            return prev;
          }
          if (data.phase === "completed") {
            stopStream();
            return {
              ...prev,
              isActive: false,
              isCompleted: true,
              isFailed: false,
              errorMessage: undefined,
              currentStep: (prev.isManualClaim ? 5 : 4) as BridgeStep,
              mintTxHash: data.mintTxHash,
              mintExplorerUrl: data.mintExplorerUrl,
            };
          }
          if (
            data.phase === "ready_to_claim" &&
            data.message &&
            data.attestation &&
            data.messageTransmitter &&
            data.destChainId !== undefined
          ) {
            stopStream();
            return {
              ...prev,
              currentStep: 4,
              claimPayload: {
                message: data.message,
                attestation: data.attestation,
                messageTransmitter: data.messageTransmitter,
                destChainId: data.destChainId,
              },
            };
          }
          if (data.phase === "error") {
            stopStream();
            return {
              ...prev,
              isActive: false,
              isCompleted: false,
              isFailed: true,
              errorMessage: data.errorMessage || "CCTP transfer failed",
            };
          }
          return {
            ...prev,
            currentStep: data.step ?? prev.currentStep,
            burnTxHash: data.burnTxHash ?? prev.burnTxHash,
            burnExplorerUrl: data.burnExplorerUrl ?? prev.burnExplorerUrl,
          };
        });
      } catch {
        // ignore malformed event
      }
    });

    es.onerror = () => {
      // Browser EventSource auto-reconnects unless closed
    };
  };

  const attachStreamRef = useRef(attachStream);
  useEffect(() => {
    attachStreamRef.current = attachStream;
  });

  useEffect(() => {
    if (typeof document === "undefined") return;
    const controller = createVisibilitySseController({
      onPause: () => {
        eventSourceRef.current?.close();
        eventSourceRef.current = null;
      },
      onResume: (wasPaused) => {
        if (!wasPaused) return;
        const params = activeStreamParamsRef.current;
        if (!params || params.runId !== activeRunIdRef.current) return;
        attachStreamRef.current(
          params.burnTxHash,
          params.sourceChainId,
          params.destChainId,
          params.isManualClaim,
          params.runId,
        );
      },
    });
    const onVisibilityChange = () => controller.handleVisibilityChange();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controller.dispose();
    };
  }, []);

  // Re-attach SSE if user reloaded mid-flight
  useEffect(() => {
    if (
      !landingDemo &&
      txState &&
      txState.isActive &&
      !txState.isCompleted &&
      !txState.isFailed &&
      txState.burnTxHash &&
      !txState.claimPayload &&
      !eventSourceRef.current
    ) {
      attachStream(txState.burnTxHash, txState.sourceChainId, txState.destChainId, txState.isManualClaim);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txState?.burnTxHash, landingDemo]);

  // Fallback recovery poll in case SSE drops or backend sweeper completes the mint
  useEffect(() => {
    if (landingDemo || !txState?.isActive || txState.isCompleted || txState.isFailed || !txState.burnTxHash) {
      return;
    }
    const burnHash = txState.burnTxHash;
    const srcId = txState.sourceChainId;
    const isManual = txState.isManualClaim;
    const runId = activeRunIdRef.current;

    const checkRecovery = async () => {
      if (runId !== activeRunIdRef.current) return;
      try {
        const params = new URLSearchParams({ sourceChain: srcId, burnTxHash: burnHash });
        const res = await fetch(`/api/bridge/history/check?${params.toString()}`, {
          cache: "no-store",
          credentials: "include",
          headers: networkModeHeaders(undefined, parseNetworkMode(txState.networkMode)),
        });
        if (!res.ok || runId !== activeRunIdRef.current) return;
        const json = (await res.json()) as {
          dbStatus?: string | null;
          mintTxHash?: string | null;
          mintExplorerUrl?: string | null;
          canMint?: boolean;
        };
        if (json.dbStatus === "minted" && json.mintTxHash) {
          stopStream();
          setTxState((prev) => {
            if (!prev || prev.burnTxHash?.toLowerCase() !== burnHash.toLowerCase()) return prev;
            return {
              ...prev,
              isActive: false,
              isCompleted: true,
              isFailed: false,
              errorMessage: undefined,
              currentStep: 4,
              mintTxHash: json.mintTxHash ?? undefined,
              mintExplorerUrl: json.mintExplorerUrl ?? undefined,
            };
          });
          return;
        }
        if (json.canMint && !isManual) {
          await fetch("/api/bridge/history/mint", {
            method: "POST",
            credentials: "include",
            headers: networkModeHeaders({ "Content-Type": "application/json" }, parseNetworkMode(txState.networkMode)),
            body: JSON.stringify({ burnTxHash: burnHash, sourceChain: srcId }),
          }).catch(() => {});
        }
      } catch {
        // ignore transient errors
      }
    };

    return startVisibilityGatedInterval(() => void checkRecovery(), 12_000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txState?.isActive, txState?.isCompleted, txState?.isFailed, txState?.burnTxHash, landingDemo]);

  // Recovery poll for a reconnecting bridge: the burn POST stream is gone, so the truth comes
  // from the idempotency-key status endpoint until the transfer resurfaces or is proven absent.
  useEffect(() => {
    if (landingDemo || !txState?.isReconnecting || txState.isCompleted || txState.isFailed) return;
    const key = txState.idempotencyKey;
    if (!key) return;
    const startTime = txState.startTime;
    const srcId = txState.sourceChainId;
    const dstId = txState.destChainId;
    const isManual = txState.isManualClaim;
    const runId = activeRunIdRef.current;

    const poll = async () => {
      if (runId !== activeRunIdRef.current) return;
      try {
        const res = await fetch(`/api/bridge/burn/status?idempotencyKey=${encodeURIComponent(key)}`, {
          cache: "no-store",
          headers: networkModeHeaders(undefined, parseNetworkMode(txState.networkMode)),
        });
        if (!res.ok || runId !== activeRunIdRef.current) return;
        const json = (await res.json()) as {
          state?: "pending" | "burned" | "not_found";
          burnTxHash?: string;
          explorerUrl?: string;
        };
        if (json.state === "burned" && json.burnTxHash) {
          const hash = json.burnTxHash;
          setTxState((prev) =>
            prev && !prev.isCompleted
              ? {
                  ...prev,
                  isReconnecting: false,
                  currentStep: 3,
                  burnTxHash: hash,
                  burnExplorerUrl: json.explorerUrl ?? prev.burnExplorerUrl,
                }
              : prev,
          );
          attachStream(hash, srcId, dstId, isManual, runId);
          return;
        }
        if (json.state === "not_found" && Date.now() - startTime > 30_000) {
          // The server never held a row for this key even well past setup time, which means the
          // burn never executed (failed burns delete their row before broadcast). Only now is a
          // failure certain enough to show - and retrying is safe because nothing ever moved.
          setTxState((prev) =>
            prev && !prev.isCompleted
              ? {
                  ...prev,
                  isActive: false,
                  isReconnecting: false,
                  isFailed: true,
                  errorMessage: "The bridge never executed. No funds moved - you can safely try again.",
                }
              : prev,
          );
        }
      } catch {
        // Transient network errors are the exact condition being recovered from; keep polling.
      }
    };

    void poll();
    return startVisibilityGatedInterval(() => void poll(), 4_000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txState?.isReconnecting, txState?.idempotencyKey, txState?.isCompleted, txState?.isFailed, landingDemo]);

  const startBridge = async (params: StartBridgeParams) => {
    // Hard guard against rapid double-clicks firing two concurrent burns
    if (isStartingRef.current || (txState?.isActive && !txState.isFailed && !txState.isCompleted)) {
      return;
    }
    isStartingRef.current = true;
    const runId = ++activeRunIdRef.current;
    stopStream();

    const bridgeMode = networkMode;
    const initialState: BridgeTxState = {
      isActive: true,
      isCompleted: false,
      isFailed: false,
      errorMessage: undefined,
      currentStep: 1,
      sourceChainId: params.sourceChainId,
      destChainId: params.destChainId,
      sourceChain: params.sourceChain,
      destChain: params.destChain,
      amount: params.amount,
      receiveAmount: params.receiveAmount,
      isManualClaim: params.isManualClaim,
      networkMode: bridgeMode,
      startTime: Date.now(),
    };

    // 3-Tier Verification Policy:
    // - Tier 1 (own-wallet self-bridge): zero auth friction - Confirm Bridge executes directly with
    //   NO Passkey, NO 6-Digit PIN, and NO Google Authenticator prompt.
    // - Tier 2 (external destination address): verify FIRST via the canonical Smart-Default sheet
    //   (Passkey -> 6-Digit PIN ONLY, never Google Authenticator), then refresh quote so taking
    //   time on biometrics/PIN never expires the quote.
    let preVerifiedStepUpToken: string | null = null;
    let effectiveQuoteToken = params.quoteToken;
    const isInternalBridge = !params.recipientAddress?.trim();
    if (!isInternalBridge && !onAnotherSite) {
      preVerifiedStepUpToken = await requestMfaStepUp("bridge", "Confirm Bridge");
      if (!preVerifiedStepUpToken) {
        isStartingRef.current = false;
        return;
      }
      // Immediately fetch a brand-new quote after verification succeeds
      try {
        const qs = new URLSearchParams({
          source: params.sourceChainId,
          dest: params.destChainId,
          amount: params.amount,
          isManualClaim: String(params.isManualClaim),
          fastTransfer: String(params.fastTransfer ?? true),
          ...(params.recipientAddress ? { destWalletAddress: params.recipientAddress } : {}),
        });
        const qRes = await fetch(`/api/bridge/quote?${qs.toString()}`, {
          cache: "no-store",
          credentials: "include",
          headers: networkModeHeaders(undefined, bridgeMode),
        });
        if (qRes.ok) {
          const qBody = (await qRes.json().catch(() => null)) as {
            quote?: { quoteToken?: string } | null;
          } | null;
          if (qBody?.quote?.quoteToken) effectiveQuoteToken = qBody.quote.quoteToken;
        }
      } catch {
        // Server auto-requotes within tolerance if the older token aged
      }
    }

    const idempotencyKey = crypto.randomUUID();
    initialState.idempotencyKey = idempotencyKey;
    // Transition into Step 1 immediately (<16ms) so the user gets instant feedback and the Start button locks
    setTxState(initialState);

    try {
      const postBurn = async (approval: Approval | null, stepUpToken: string | null): Promise<Response | null> => {
        const headers = networkModeHeaders({ "Content-Type": "application/json" }, bridgeMode);
        if (stepUpToken) headers.set(MFA_STEP_UP_HEADER, stepUpToken);
        // One silent retry on a dropped connection or 502/503/504 before the stream opens,
        // the same idempotencyKey makes it safe, and the loading state never flickers.
        const response = await withSilentRetry(
          () =>
            fetchWithMfaStepUp(
              "/api/bridge/burn",
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  sourceChain: params.sourceChainId,
                  destChain: params.destChainId,
                  amount: params.amount,
                  recipientAddress: params.recipientAddress ?? undefined,
                  isManualClaim: params.isManualClaim,
                  fastTransfer: params.fastTransfer ?? true,
                  quoteToken: effectiveQuoteToken,
                  idempotencyKey,
                  ...(approval ?? {}),
                }),
              },
              "bridge",
              "Confirm Bridge",
            ),
          { isRetryableValue: (r) => isTransientHttpStatus(r.status) },
        );
        if (!response.ok) {
          const errData = (await response.json().catch(() => null)) as {
            error?: { code?: string; message?: string };
            updatedQuote?: { totalFeeUsdc?: string; estimatedReceiveUsdc?: string; quoteToken?: string };
          } | null;
          if (response.status === 409 && errData?.error?.code === "QUOTE_UPDATED") {
            // Do NOT enter Bridge Status: Failed, return cleanly to Step 2 Review with updated fee notice
            setTxState(null);
            toast.info(
              errData.updatedQuote?.totalFeeUsdc
                ? `Network fee updated to $${errData.updatedQuote.totalFeeUsdc} USDC. Tap Start Bridge to confirm.`
                : "Network fee updated. Tap Start Bridge to confirm.",
            );
            return null;
          }
          throw new ApiError(
            response.status,
            (errData?.error?.code ?? "INTERNAL") as ApiError["code"],
            errData?.error?.message || `Failed to execute ${params.sourceChain} CCTP burn`,
          );
        }
        return response;
      };

      let res: Response | null;
      if (onAnotherSite) {
        // Inside another site's frame only a passkey assertion bound to this exact action approves
        // (a consumed stepUpToken never counts under passkeyOnly), so the assertion flow stays.
        res = await bridgeApprover.run(
          {
            type: "transfer",
            kind: "bridge",
            chain: `${params.sourceChainId}->${params.destChainId}`,
            recipient: params.recipientAddress || "self",
            amount: params.amount,
            idempotencyKey,
          },
          (approval) => postBurn(approval, preVerifiedStepUpToken),
        );
      } else {
        // Canonical Smart-Default verification sheet - the same one Confirm Transfer uses: one
        // focused view at a time. A consumed stepUpToken's method satisfies the spend approval
        // server-side (verifiedMfaMethod), so the cramped passkey + PIN combo sheet never renders.
        res = null;
        let stepUpToken = preVerifiedStepUpToken;
        for (let round = 1; round <= 3; round++) {
          try {
            res = await postBurn(null, stepUpToken);
            break;
          } catch (err) {
            if (!asksForApproval(err) || round === 3) throw err;
            stepUpToken = await requestMfaStepUp("bridge", "Confirm Bridge");
            if (!stepUpToken) throw new ApprovalStopped("cancelled", "Nothing was approved.");
          }
        }
      }

      if (!res || runId !== activeRunIdRef.current) return;

      const reader = res.body?.getReader();
      if (!reader) {
        throw new Error(`Failed to read ${params.sourceChain} CCTP burn stream`);
      }

      const decoder = new TextDecoder();
      let buffer = "";
      let burnTxHash: string | undefined;
      let burnExplorerUrl: string | undefined;

      const handleLine = (line: string) => {
        if (runId !== activeRunIdRef.current) return;
        const trimmed = line.trim();
        if (!trimmed) return;
        // The stream carries keepalive lines to survive mobile idle timeouts; they and any
        // malformed line are skipped, never mistaken for a transfer failure.
        let ev: {
          type?: "approved" | "broadcast" | "burned" | "keepalive" | "error";
          approvalTxHash?: string;
          approvalExplorerUrl?: string;
          txHash?: string;
          explorerUrl?: string;
          message?: string;
        };
        try {
          ev = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (!ev || typeof ev !== "object") return;
        if (ev.type === "keepalive") return;
        if (ev.type === "broadcast") {
          // The burn hash at broadcast time, before receipt confirmation: storing it here means
          // a drop in the receipt-wait window already leaves every recovery path available.
          if (ev.txHash) {
            burnTxHash = ev.txHash;
            burnExplorerUrl = ev.explorerUrl;
            setTxState((prev) =>
              prev && !prev.isCompleted
                ? { ...prev, burnTxHash: ev.txHash, burnExplorerUrl: ev.explorerUrl }
                : prev,
            );
          }
          return;
        }
        if (ev.type === "approved") {
          setTxState((prev) =>
            prev && !prev.isCompleted
              ? {
                  ...prev,
                  currentStep: 2,
                  approvalTxHash: ev.approvalTxHash,
                  approvalExplorerUrl: ev.approvalExplorerUrl,
                }
              : prev,
          );
        } else if (ev.type === "burned") {
          burnTxHash = ev.txHash;
          burnExplorerUrl = ev.explorerUrl;
          setTxState((prev) =>
            prev && !prev.isCompleted
              ? {
                  ...prev,
                  currentStep: 3,
                  approvalTxHash: ev.approvalTxHash ?? prev.approvalTxHash,
                  approvalExplorerUrl: ev.approvalExplorerUrl ?? prev.approvalExplorerUrl,
                  burnTxHash: ev.txHash,
                  burnExplorerUrl: ev.explorerUrl,
                }
              : prev,
          );
        } else if (ev.type === "error") {
          throw new BridgeServerError(ev.message || `Failed to execute ${params.sourceChain} CCTP burn`);
        }
      };

      // Transport drops inside the read loop are classified apart from explicit server error
      // lines: a dropped connection never means the burn failed.
      let streamServerError: BridgeServerError | null = null;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) handleLine(line);
        }
        if (buffer.trim()) handleLine(buffer);
      } catch (err) {
        if (err instanceof BridgeServerError) streamServerError = err;
      }

      if (runId !== activeRunIdRef.current) return;
      if (streamServerError) throw streamServerError;

      if (burnTxHash) {
        // The hash is known, so every recovery path exists regardless of how the stream ended:
        // clean burned line, drop in the receipt-wait window, or premature EOF.
        setTxState((prev) =>
          prev && !prev.isCompleted
            ? {
                ...prev,
                currentStep: 3,
                isReconnecting: false,
                burnTxHash,
                burnExplorerUrl,
              }
            : prev,
        );
        attachStream(burnTxHash, params.sourceChainId, params.destChainId, params.isManualClaim, runId);
        return;
      }

      // The stream ended or dropped before the burn hash arrived. The burn may still be
      // executing server-side (or may already be mined), so this is never a failure: enter
      // reconnecting and let the idempotency-key recovery poll find the truth.
      setTxState((prev) =>
        prev && !prev.isCompleted
          ? { ...prev, isReconnecting: true, errorMessage: undefined }
          : prev,
      );
    } catch (err) {
      if (runId !== activeRunIdRef.current) return;
      if (err instanceof ApprovalStopped && err.reason === "cancelled") {
        setTxState(null);
        return;
      }
      const outcome = classifyBridgeStartError(err);
      if (outcome === "reset") {
        setTxState(null);
        return;
      }
      const raw = err instanceof Error ? err.message : "Bridge transaction failed";

      setTxState((prev) => {
        // Never overwrite an already-completed bridge with a late or duplicate error
        if (prev?.isCompleted || prev?.mintTxHash) return prev;
        if (outcome === "reconnect") {
          // The burn may be executing or mined already: never a failure, recover by idempotency key.
          return {
            ...(prev ?? initialState),
            isReconnecting: true,
            errorMessage: undefined,
          };
        }
        return {
          ...(prev ?? initialState),
          isActive: false,
          isCompleted: false,
          isFailed: true,
          errorMessage: raw,
        };
      });
    } finally {
      if (runId === activeRunIdRef.current) {
        isStartingRef.current = false;
      }
    }
  };

  const executeManualClaim = async () => {
    if (!txState?.claimPayload || isClaimingManual) return;
    const runId = activeRunIdRef.current;
    setIsClaimingManual(true);
    try {
      const claimMode = parseNetworkMode(txState.networkMode);
      const destCfg = cctpChainsForMode(claimMode)[txState.destChainId];
      setTxState((prev) => (prev ? { ...prev, currentStep: 5 } : prev));
      const res = await fetch("/api/bridge/claim", {
        method: "POST",
        headers: networkModeHeaders({ "Content-Type": "application/json" }, claimMode),
        body: JSON.stringify({
          destChain: txState.destChainId,
          message: txState.claimPayload.message,
          attestation: txState.claimPayload.attestation,
        }),
      });
      const data = (await res.json()) as {
        txHash?: string | null;
        alreadyMinted?: boolean;
        explorerUrl?: string;
        error?: { message?: string };
      };
      const resolvedTxHash =
        typeof data.txHash === "string" && data.txHash !== "already-minted" && data.txHash.length > 0
          ? data.txHash
          : undefined;
      if (!res.ok || (!resolvedTxHash && !data.alreadyMinted)) {
        throw new Error(data.error?.message || "Manual claim failed");
      }

      if (runId !== activeRunIdRef.current) return;
      setTxState((prev) =>
        prev
          ? {
              ...prev,
              isActive: false,
              currentStep: 5,
              isCompleted: true,
              isFailed: false,
              errorMessage: undefined,
              mintTxHash: resolvedTxHash,
              mintExplorerUrl: resolvedTxHash ? (data.explorerUrl ?? `${destCfg.explorerTxPrefix}${resolvedTxHash}`) : undefined,
            }
          : prev,
      );
    } catch (err) {
      if (runId !== activeRunIdRef.current) return;
      if (err instanceof ApprovalStopped && err.reason === "cancelled") {
        setTxState(null);
        return;
      }
      setTxState((prev) => {
        if (!prev || prev.isCompleted) return prev;
        return {
          ...prev,
          isActive: false,
          isCompleted: false,
          isFailed: true,
          errorMessage: err instanceof Error ? err.message : "Manual claim failed",
        };
      });
    } finally {
      setIsClaimingManual(false);
    }
  };

  const retryBridge = () => {
    if (!txState) return;
    if (txState.burnTxHash) {
      const runId = ++activeRunIdRef.current;
      setTxState((prev) =>
        prev
          ? {
              ...prev,
              isActive: true,
              isCompleted: false,
              isFailed: false,
              errorMessage: undefined,
              currentStep: 3,
            }
          : prev,
      );
      attachStream(
        txState.burnTxHash,
        txState.sourceChainId,
        txState.destChainId,
        txState.isManualClaim,
        runId,
      );
    } else {
      resetBridge();
    }
  };

  const resetBridge = () => {
    activeRunIdRef.current += 1;
    isStartingRef.current = false;
    activeStreamParamsRef.current = null;
    stopStream();
    setTxState(null);
    removeUserScopedKey(activeUserId, bridgeStorageSuffix(networkMode));
    purgeLegacyUnscopedKeys();
  };

  return (
    <BridgeContext.Provider
      value={{
        txState,
        startBridge,
        executeManualClaim,
        isClaimingManual,
        retryBridge,
        resetBridge,
        isBridgeDrawerOpen,
        setIsBridgeDrawerOpen,
      }}
    >
      {children}
      <FloatingApprovalSheet approver={bridgeApprover} />
    </BridgeContext.Provider>
  );
}

export function useBridge() {
  const ctx = useContext(BridgeContext);
  if (!ctx) {
    throw new Error("useBridge must be used inside BridgeProvider");
  }
  return ctx;
}
