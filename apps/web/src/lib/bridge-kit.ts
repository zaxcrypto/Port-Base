import { BridgeKit, type BridgeChainIdentifier } from "@circle-fin/bridge-kit";
import { createViemAdapterFromProvider } from "@circle-fin/adapter-viem-v2";
import type { Address, EIP1193Provider } from "viem";
import type { CctpChainId } from "@/lib/cctp";

const BRIDGE_KIT_CHAIN_MAP: Partial<Record<CctpChainId, string>> = {
  arc: "Arc_Testnet",
  base: "Base_Sepolia",
  arbitrum: "Arbitrum_Sepolia",
  optimism: "Optimism_Sepolia",
  avalanche: "Avalanche_Fuji",
  polygon: "Polygon_Amoy_Testnet",
  unichain: "Unichain_Sepolia",
  monad: "Monad_Testnet",
  solana: "Solana_Devnet",
};

const EXPLORER_TX_PREFIX: Record<CctpChainId, string> = {
  arc: "https://testnet.arcscan.app/tx/",
  base: "https://sepolia.basescan.org/tx/",
  arbitrum: "https://sepolia.arbiscan.io/tx/",
  optimism: "https://sepolia-optimism.etherscan.io/tx/",
  avalanche: "https://testnet.snowtrace.io/tx/",
  polygon: "https://amoy.polygonscan.com/tx/",
  unichain: "https://sepolia.uniscan.xyz/tx/",
  monad: "https://testnet.monadexplorer.com/tx/",
  solana: "https://explorer.solana.com/tx/",
};

let cachedKit: BridgeKit | null = null;
function getBridgeKit(): BridgeKit {
  if (!cachedKit) {
    cachedKit = new BridgeKit();
  }
  return cachedKit;
}

/**
 * Checks whether Circle Bridge Kit natively supports both source and destination chains.
 */
export function isBridgeKitSupportedRoute(sourceChainId: CctpChainId, destChainId: CctpChainId): boolean {
  const fromChain = BRIDGE_KIT_CHAIN_MAP[sourceChainId];
  const toChain = BRIDGE_KIT_CHAIN_MAP[destChainId];
  if (!fromChain || !toChain) return false;
  try {
    const supported = new Set<string>(getBridgeKit().getSupportedChains().map((c) => c.chain));
    return supported.has(fromChain) && supported.has(toChain);
  } catch {
    return false;
  }
}

export interface BridgeKitCallbacks {
  onStep: (step: 1 | 2 | 3 | 4 | 5) => void;
  onBurnTx: (txHash: string, explorerUrl: string) => void;
  onMintTx: (txHash: string, explorerUrl: string) => void;
}

/**
 * Executes an EVM-to-EVM user-wallet bridge using Circle's official Bridge Kit (`@circle-fin/bridge-kit`)
 * with real-time step/tx callbacks. Used for self-mint routes on Bridge Kit supported chains;
 * Sponsored auto-mint routes and unsupported chains use Fazer's CCTP V2 engine.
 */
export async function executeBridgeKitTransfer(params: {
  provider: EIP1193Provider;
  sourceChainId: CctpChainId;
  destChainId: CctpChainId;
  amount: string;
  recipientAddress?: Address;
  callbacks: BridgeKitCallbacks;
}): Promise<{ burnTxHash?: string; mintTxHash?: string }> {
  const fromChain = BRIDGE_KIT_CHAIN_MAP[params.sourceChainId];
  const toChain = BRIDGE_KIT_CHAIN_MAP[params.destChainId];
  if (!fromChain || !toChain) {
    throw new Error(`Bridge Kit does not support route ${params.sourceChainId} -> ${params.destChainId}`);
  }

  const kit = new BridgeKit();
  const adapter = await createViemAdapterFromProvider({ provider: params.provider });

  let burnTxHash: string | undefined;
  let mintTxHash: string | undefined;

  const onAction = (payload: { method?: string; values?: { txHash?: string; state?: string } }) => {
    const method = payload.method;
    const txHash = payload.values?.txHash;
    const state = payload.values?.state;

    if (method === "approve") {
      params.callbacks.onStep(1);
    } else if (method === "burn") {
      params.callbacks.onStep(2);
      if (txHash) {
        burnTxHash = txHash;
        params.callbacks.onBurnTx(txHash, `${EXPLORER_TX_PREFIX[params.sourceChainId]}${txHash}`);
      }
      if (state === "success") {
        params.callbacks.onStep(3);
      }
    } else if (method === "fetchAttestation") {
      params.callbacks.onStep(state === "success" ? 4 : 3);
    } else if (method === "mint") {
      params.callbacks.onStep(5);
      if (txHash) {
        mintTxHash = txHash;
        params.callbacks.onMintTx(txHash, `${EXPLORER_TX_PREFIX[params.destChainId]}${txHash}`);
      }
    }
  };

  kit.on("*", onAction as never);
  try {
    const result = await kit.bridge({
      from: { adapter, chain: fromChain as BridgeChainIdentifier },
      to: params.recipientAddress
        ? { adapter, chain: toChain as BridgeChainIdentifier, recipientAddress: params.recipientAddress }
        : { adapter, chain: toChain as BridgeChainIdentifier },
      amount: params.amount,
      config: { transferSpeed: "FAST" },
    });

    if (result.state === "error") {
      const failedStep = result.steps.find((s) => s.state === "error");
      throw new Error(failedStep?.errorMessage || "Circle Bridge Kit transfer failed");
    }

    for (const step of result.steps) {
      if (step.name === "burn" && step.txHash && !burnTxHash) {
        burnTxHash = step.txHash;
        params.callbacks.onBurnTx(step.txHash, `${EXPLORER_TX_PREFIX[params.sourceChainId]}${step.txHash}`);
      }
      if (step.name === "mint" && step.txHash && !mintTxHash) {
        mintTxHash = step.txHash;
        params.callbacks.onMintTx(step.txHash, `${EXPLORER_TX_PREFIX[params.destChainId]}${step.txHash}`);
      }
    }

    return { burnTxHash, mintTxHash };
  } finally {
    kit.off("*", onAction as never);
  }
}
