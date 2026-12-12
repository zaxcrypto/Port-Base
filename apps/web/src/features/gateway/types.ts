export type GatewayChainId =
  | "arc"
  | "base"
  | "arbitrum"
  | "avalanche"
  | "optimism"
  | "polygon"
  | "unichain"
  | "solana";

export interface GatewayChain {
  id: GatewayChainId;
  name: string;
  shortName: string;
  icon: string;
  domainId: number;
  speed: "Speed" | "Standard";
  gasSymbol: string;
  supportsDirectMint: boolean;
  supportsForwarding: boolean;
}

export type DepositStep = 1 | 2 | 3 | 4 | 5 | 6;

export interface DepositTxState {
  id: string;
  isActive: boolean;
  isCompleted: boolean;
  isFailed?: boolean;
  errorMessage?: string;
  currentStep: DepositStep;
  sourceChain: GatewayChain;
  amount: string;
  token?: "USDC" | "EURC";
  approvalTxHash?: string;
  txHash: string;
  startTime: number;
}

export type ClaimStep = 1 | 2 | 3 | 4 | 5;

export interface ClaimTxState {
  id: string;
  isActive: boolean;
  isCompleted: boolean;
  isFailed?: boolean;
  errorMessage?: string;
  currentStep: ClaimStep;
  destChain: GatewayChain;
  amount: string;
  token?: "USDC" | "EURC";
  receiveAmount: string;
  recipientAddress: string;
  isExternalWallet: boolean;
  useForwarding: boolean;
  delegateTxHash?: string;
  transferId: string;
  txHash: string;
  startTime: number;
}

export interface IndexingDeposit {
  id: string;
  amount: number;
  sourceChain: GatewayChain;
  txHash: string;
  startedAt: number;
}

export type GatewayHistoryType = "deposit" | "claim";
export type GatewayHistoryStatus = "indexing" | "available" | "completed" | "processing" | "failed";

export interface GatewayHistoryItem {
  id: string;
  type: GatewayHistoryType;
  amount: number;
  sourceChain?: string;
  destChain?: string;
  chainId?: string;
  recipientAddress?: string;
  txHash: string;
  transferId?: string;
  status: GatewayHistoryStatus;
  timestamp: number;
  executionMode?: "Direct Mint" | "Forwarding Service";
}

