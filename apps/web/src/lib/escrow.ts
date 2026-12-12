import { createHmac } from "node:crypto";
import { encodePacked, keccak256, parseAbi, type Address, type Hex, type LocalAccount } from "viem";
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
 * The multi-asset successor escrow (contracts/src/FazerMultiEscrow.sol) signs claims under its own
 * EIP-712 domain name, so a claim for one contract can never be replayed on the other. Every other
 * address keeps the original DotsPayEscrow domain.
 */
export function isMultiEscrow(escrow: Address, env: Record<string, string | undefined> = process.env): boolean {
  const v2 = env.ESCROW_V2_LIVE_ADDRESS?.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(v2 ?? "") && v2!.toLowerCase() === escrow.toLowerCase();
}

export function claimDomain(escrow: Address, chainId: number = chain.id) {
  return { name: isMultiEscrow(escrow) ? "FazerMultiEscrow" : "DotsPayEscrow", version: "1", chainId, verifyingContract: escrow } as const;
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
