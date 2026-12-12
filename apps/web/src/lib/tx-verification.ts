/**
 * Transaction hash truthfulness (#audit): a hash is only ever a real on-chain identifier.
 * These validators are the single gate every UI render and DB write of a transaction hash
 * passes through, so a null, empty, truncated or synthetic value can never masquerade as one.
 */

/** EVM transaction hash: exactly 32 bytes, hex-encoded with 0x prefix. */
export function isEvmTxHash(value: string | null | undefined): value is `0x${string}` {
  return typeof value === "string" && /^0x[a-fA-F0-9]{64}$/.test(value);
}

/** Solana transaction signature: 64 bytes, base58 (no 0, O, I or l), typically 87-88 chars. */
export function isSolanaTxSignature(value: string | null | undefined): value is string {
  return typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(value);
}

/** Any valid on-chain transaction identifier across Fazer's chains. */
export function isValidTxHash(value: string | null | undefined, opts?: { solana?: boolean }): boolean {
  return opts?.solana ? isSolanaTxSignature(value) : isEvmTxHash(value) || isSolanaTxSignature(value);
}

/**
 * Truncates a validated hash for display (`0x1234abcd…wxyz`). Returns null for anything that
 * is not a real hash - callers render the honest pending state instead, never "..." alone.
 */
export function truncateTxHash(value: string | null | undefined): string | null {
  if (isEvmTxHash(value)) return `${value.slice(0, 8)}...${value.slice(-6)}`;
  if (isSolanaTxSignature(value)) return `${value.slice(0, 6)}...${value.slice(-5)}`;
  return null;
}
