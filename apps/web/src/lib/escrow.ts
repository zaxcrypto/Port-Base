import { createHmac } from "node:crypto";
import { encodePacked, keccak256, parseAbi, type Address, type Hex, type LocalAccount } from "viem";
import { arcTestnet } from "viem/chains";
import { chain } from "./chain";
import { ACCOUNT_ID, type Platform } from "./platforms";
import { MAX_REFUND_DAYS, MIN_REFUND_DAYS } from "./refund-days";

/** Mirrors contracts/src/FazerMultiEscrow.sol (and DotsPayEscrow.sol: same selectors/events). */
export const escrowAbi = parseAbi([
  "function pay(address token, address to, uint256 total, uint256 fee) payable",
  "function deposit(address token, uint256 total, uint256 fee, bytes32 recipient, uint256 refundDelay) payable returns (uint256 depositId)",
  "function payWithAuthorization(address from, address token, address to, uint256 total, uint256 fee, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes authSignature)",
  "function depositWithAuthorization(address from, address token, uint256 total, uint256 fee, bytes32 recipient, uint256 refundDelay, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes authSignature) returns (uint256 depositId)",
  "function claim(uint256 depositId, bytes32 recipient, address to, uint256 deadline, bytes signature)",
  "function refund(uint256 depositId)",
  "function getDeposit(uint256 depositId) view returns ((address sender, uint64 createdAt, uint8 status, address token, uint64 refundAt, uint256 amount, uint256 fee, bytes32 recipient))",
  "function claimDigest(uint256 depositId, bytes32 recipient, address to, uint256 deadline) view returns (bytes32)",
  "function heldTotal(address token) view returns (uint256)",
  "event Deposited(uint256 indexed depositId, address indexed sender, address indexed token, uint256 amount, uint256 fee, bytes32 recipient, uint256 refundAt)",
  "event Paid(address indexed sender, address indexed to, address indexed token, uint256 amount, uint256 fee)",
  "event Claimed(uint256 indexed depositId, address indexed to)",
  "event Refunded(uint256 indexed depositId, address indexed sender)",
]);

const DAY_SECONDS = 24 * 60 * 60;

/** The `refundDelay` argument of deposit, in seconds. */
export function refundDelaySeconds(days: number): bigint {
  if (!Number.isInteger(days) || days < MIN_REFUND_DAYS || days > MAX_REFUND_DAYS) {
    throw new Error(`Refund time must be ${MIN_REFUND_DAYS} to ${MAX_REFUND_DAYS} days`);
  }
  return BigInt(days * DAY_SECONDS);
}

/** How long a signed claim stays valid. */
export const CLAIM_TTL_SECONDS = 15 * 60;

/**
 * Escrow key for an account: keccak256(platform ‖ uint64 account ID ‖ 32-byte salt), with the platform
 * as "x" or "farcaster". X keys are exactly what they were before Farcaster, so every deposit made then
 * can still be claimed, and the different prefixes keep an X user ID and an equal FID apart.
 * Keyed by the numeric ID, never the handle, so renames change nothing.
 * A fresh salt per deposit keeps payments to the same person unlinkable on-chain.
 */
export function recipientKey(platform: Platform, accountId: string, salt: Hex): Hex {
  if (!ACCOUNT_ID.test(accountId)) throw new Error("Account ID must be 1-19 digits");
  return keccak256(encodePacked(["string", "uint64", "bytes32"], [platform, BigInt(accountId), salt]));
}

/** The claim-link token: derived from the payment ID and a server secret, so it can be shown again. */
export function claimToken(paymentId: string, secret: string): string {
  return createHmac("sha256", secret).update(`dots-pay:claim-link:v1:${paymentId}`).digest("base64url");
}

export const claimTypes = {
  Claim: [
    { name: "depositId", type: "uint256" },
    { name: "recipient", type: "bytes32" },
    { name: "to", type: "address" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

/**
 * The active Arc Testnet escrow is a FazerMultiEscrow deployment even though it was never wired
 * through ESCROW_V2_* env vars, so its EIP-712 domain is pinned here to keep claim signatures
 * matching the contract instead of reverting under the legacy DotsPayEscrow domain.
 */
export const ARC_TESTNET_MULTI_ESCROW_ADDRESS = "0x0C22a556d502c53a83D87557Ed5c379c70E13c7b" as const;
const ARC_TESTNET_CHAIN_ID = arcTestnet.id; // 5042002

/**
 * The multi-asset successor escrow (contracts/src/FazerMultiEscrow.sol) signs claims under its own
 * EIP-712 domain name, so a claim for one contract can never be replayed on the other. Every other
 * address keeps the original DotsPayEscrow domain. The pinned testnet address only promotes on
 * Arc Testnet itself, so it can never relabel a claim on any other chain.
 */
export function isMultiEscrow(
  escrow: Address,
  env: Record<string, string | undefined> = process.env,
  chainId?: number,
): boolean {
  const matches = (candidate: string | undefined): boolean =>
    /^0x[0-9a-fA-F]{40}$/.test(candidate?.trim() ?? "") && candidate!.trim().toLowerCase() === escrow.toLowerCase();
  return (
    matches(env.ESCROW_V2_LIVE_ADDRESS) ||
    ((chainId === undefined || chainId === ARC_TESTNET_CHAIN_ID) && matches(env.ESCROW_V2_TESTNET_ADDRESS)) ||
    (chainId === ARC_TESTNET_CHAIN_ID && matches(ARC_TESTNET_MULTI_ESCROW_ADDRESS))
  );
}

export function claimDomain(escrow: Address, chainId: number = chain.id) {
  return { name: isMultiEscrow(escrow, process.env, chainId) ? "FazerMultiEscrow" : "DotsPayEscrow", version: "1", chainId, verifyingContract: escrow } as const;
}

export interface ClaimMessage {
  depositId: bigint;
  recipient: Hex;
  to: Address;
  deadline: bigint;
}

/**
 * Sign a claim for the escrow to release a deposit to `to`.
 * Call this only after proving that the claimer owns the X account behind `recipient`.
 */
export function signClaim(signer: LocalAccount, escrow: Address, message: ClaimMessage, chainId?: number): Promise<Hex> {
  return signer.signTypedData({
    domain: claimDomain(escrow, chainId),
    types: claimTypes,
    primaryType: "Claim",
    message,
  });
}

const verifiedDomains = new Set<string>();

/**
 * Verifies once per process that the expected EIP-712 domain name matches the on-chain contract's
 * `eip712Domain().name` so a misconfigured `ESCROW_V2_LIVE_ADDRESS` surfaces immediately.
 */
export async function verifyEscrowEip712Domain(
  readDomainName: () => Promise<string>,
  escrow: Address,
  chainId: number = chain.id,
): Promise<boolean> {
  const key = `${chainId}:${escrow.toLowerCase()}`;
  if (verifiedDomains.has(key)) return true;
  try {
    const onChainName = await readDomainName();
    const expected = claimDomain(escrow, chainId).name;
    if (onChainName !== expected) return false;
    verifiedDomains.add(key);
    return true;
  } catch {
    return false;
  }
}
