import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { type Hex, bytesToHex, hexToBytes } from "viem";
import { circleClient as circleClientForMode } from "./circle";
import { log } from "./log";
import { solanaRpcEndpoints, solanaRpcFailover } from "./rpc";
import { parseNetworkMode, type NetworkMode } from "./network-mode";
import { withUpstreamRetry } from "./upstream";

export const SOLANA_DEVNET_RPC_URL =
  process.env.SOLANA_DEVNET_RPC_URL ?? "https://api.devnet.solana.com";

export const SOLANA_CCTP_DOMAIN = 5;

/** Minimum SOL (in lamports) required on the fee-payer before submitting a Solana tx. */
export const MIN_RELAYER_LAMPORTS_TRANSFER = 5_000_000n; // 0.005 SOL (tx fee + ATA rent)
export const MIN_RELAYER_LAMPORTS_CCTP_BURN = 10_000_000n; // 0.01 SOL (tx fee + messageSentEventData rent + optional treasury ATA)
const DEFAULT_PRIORITY_FEE_MICROLAMPORTS = 10_000;

export type SolanaErrorCode =
  | "InsufficientFunds"
  | "InsufficientSolForRent"
  | "AccountNotFound"
  | "BlockhashNotFound"
  | "UnsupportedRoute"
  | "RpcRateLimited"
  | "SimulationFailed";

export class SolanaTxError extends Error {
  readonly code: SolanaErrorCode;
  readonly userMessage: string;
  readonly logs?: string[];

  constructor(code: SolanaErrorCode, userMessage: string, detail?: string, logs?: string[]) {
    super(detail ? `${userMessage} (${detail})` : userMessage);
    this.name = "SolanaTxError";
    this.code = code;
    this.userMessage = userMessage;
    this.logs = logs;
  }
}

/**
 * Exact string -> micro-USDC (6 decimals) BigInt parser.
 * Never uses floating-point arithmetic, so "Max" or decimal amounts can never round up by 1 base unit.
 */
export function usdcStringToUnits(amount: string): bigint {
  const trimmed = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid USDC amount: "${amount}"`);
  }
  const [whole, frac = ""] = trimmed.split(".");
  const paddedFrac = frac.slice(0, 6).padEnd(6, "0");
  return BigInt(whole) * 1_000_000n + BigInt(paddedFrac);
}

/**
 * Exact micro-USDC (BigInt) -> clean decimal string without scientific notation or float rounding.
 */
export function formatUsdcUnits(units: bigint): string {
  if (units <= 0n) return "0";
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

/** Exact integer ceiling of `(amountUnits * bps) / 10_000` using BigInt (supports fractional bps like 0.25). */
export function computeBpsCeiling(amountUnits: bigint, bps: number): bigint {
  if (amountUnits <= 0n || !Number.isFinite(bps) || bps <= 0) return 0n;
  const [whole, frac = ""] = bps.toFixed(6).split(".");
  const scaledBps = BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
  if (scaledBps <= 0n) return 0n;
  const denom = 10_000n * 1_000_000n;
  return (amountUnits * scaledBps + denom - 1n) / denom;
}

/**
 * Classifies Solana RPC / SendTransactionError simulation failures into actionable codes
 * and user-facing messages instead of swallowing them into a bare "Simulation failed." line.
 */
export function parseSolanaSimulationError(
  err: unknown,
  explicitLogs?: string[] | null,
): SolanaTxError {
  if (err instanceof SolanaTxError) return err;

  const maybeSendErr = err as {
    message?: string;
    transactionMessage?: string;
    logs?: string[];
    transactionLogs?: string[];
  };
  const logs =
    explicitLogs ??
    maybeSendErr?.logs ??
    maybeSendErr?.transactionLogs ??
    undefined;
  const rawMessage = [
    maybeSendErr?.transactionMessage,
    err instanceof Error ? err.message : String(err ?? ""),
  ]
    .filter(Boolean)
    .join("\n");
  const combined = `${rawMessage}\n${(logs ?? []).join("\n")}`;

  if (/429|Too Many Requests|rate.?limit/i.test(combined)) {
    return new SolanaTxError(
      "RpcRateLimited",
      "Solana RPC is busy, please try again in a moment",
      rawMessage,
      logs,
    );
  }
  if (/Blockhash not found|BlockhashNotFound|block height exceeded|blockhash.*expired/i.test(combined)) {
    return new SolanaTxError(
      "BlockhashNotFound",
      "Solana network blockhash expired, please retry",
      rawMessage,
      logs,
    );
  }
  if (
    /InsufficientFundsForRent|insufficient lamports|Attempt to debit an account but found no record of a prior credit/i.test(
      combined,
    )
  ) {
    return new SolanaTxError(
      "InsufficientSolForRent",
      "Solana gas sponsor is temporarily low on SOL, please try again shortly",
      rawMessage,
      logs,
    );
  }
  if (
    /Error: insufficient funds|Transfer: insufficient|custom program error: 0x1\b|InsufficientFunds/i.test(
      combined,
    )
  ) {
    return new SolanaTxError(
      "InsufficientFunds",
      "Insufficient USDC balance on Solana",
      rawMessage,
      logs,
    );
  }
  if (
    /remote_token_messenger|InvalidDestinationDomain|UnsupportedRoute|AccountNotInitialized.*remote/i.test(
      combined,
    )
  ) {
    return new SolanaTxError(
      "UnsupportedRoute",
      "This Solana bridge route is temporarily unavailable",
      rawMessage,
      logs,
    );
  }
  if (/AccountNotFound|AccountNotInitialized|could not find account|InvalidAccountData/i.test(combined)) {
    return new SolanaTxError(
      "AccountNotFound",
      "Solana token account not found, please refresh balances and try again",
      rawMessage,
      logs,
    );
  }

  // Extract the concrete Solana error detail line (never just "Simulation failed.")
  const msgMatch = /Message:\s*(.+)/i.exec(rawMessage);
  const programLog = logs?.find((l) => /Error:|failed:|AnchorError/i.test(l));
  const detail = (programLog ?? msgMatch?.[1] ?? rawMessage.split("\n").find((l) => l.trim() && !/^Simulation failed\.?$/i.test(l.trim())) ?? "Solana transaction failed").trim();
  return new SolanaTxError(
    "SimulationFailed",
    detail.length <= 160 ? detail : `${detail.slice(0, 157)}...`,
    rawMessage,
    logs,
  );
}

export const SOLANA_DEVNET_USDC_MINT = new PublicKey(
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
);
export const SOLANA_MAINNET_USDC_MINT = new PublicKey(
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
);

/** Legacy testnet alias. Money paths must call solanaUsdcMintForMode with an explicit mode. */
export const SOLANA_USDC_MINT = SOLANA_DEVNET_USDC_MINT;

export function solanaUsdcMintForMode(input: unknown = "mainnet"): PublicKey {
  return parseNetworkMode(input) === "testnet" ? SOLANA_DEVNET_USDC_MINT : SOLANA_MAINNET_USDC_MINT;
}
export const SOLANA_MESSAGE_TRANSMITTER_V2 = new PublicKey(
  "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC",
);
export const SOLANA_TOKEN_MESSENGER_MINTER_V2 = new PublicKey(
  "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe",
);

const DEPOSIT_FOR_BURN_DISCRIMINATOR = Buffer.from([
  215, 60, 61, 46, 114, 55, 128, 176,
]);
const RECEIVE_MESSAGE_DISCRIMINATOR = Buffer.from([
  38, 144, 127, 225, 31, 225, 238, 25,
]);

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function decodeBase58(input: string): Uint8Array {
  const bytes: number[] = [0];
  for (const ch of input) {
    const val = BASE58_ALPHABET.indexOf(ch);
    if (val < 0) throw new Error("Invalid base58 character");
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const ch of input) {
    if (ch !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

export function getSolanaBridgeRelayerKeypair(input: unknown = "mainnet"): Keypair | null {
  const mode = parseNetworkMode(input);
  const raw = (mode === "testnet"
    ? process.env.SOLANA_BRIDGE_RELAYER_TESTNET_PRIVATE_KEY ?? process.env.SOLANA_BRIDGE_RELAYER_PRIVATE_KEY
    : process.env.SOLANA_BRIDGE_RELAYER_MAINNET_PRIVATE_KEY ?? process.env.SOLANA_BRIDGE_RELAYER_LIVE_PRIVATE_KEY)?.trim();
  if (!raw) return null;
  try {
    if (raw.startsWith("[")) {
      const arr = JSON.parse(raw) as number[];
      return Keypair.fromSecretKey(Uint8Array.from(arr));
    }
    const secretKey = decodeBase58(raw);
    if (secretKey.length !== 64) return null;
    return Keypair.fromSecretKey(secretKey);
  } catch {
    return null;
  }
}

const _connections = new Map<NetworkMode, Connection>();

export function solanaRpcUrlForMode(input: unknown = "mainnet"): string {
  return parseNetworkMode(input) === "testnet"
    ? process.env.SOLANA_DEVNET_RPC_URL ?? SOLANA_DEVNET_RPC_URL
    : process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
}

export function solanaConnection(input: unknown = "mainnet"): Connection {
  const mode = parseNetworkMode(input);
  let conn = _connections.get(mode);
  if (!conn) {
    // One Connection per network mode, with HTTP failover inside that mode only.
    const endpoints = solanaRpcEndpoints({
      primaryUrl: solanaRpcUrlForMode(mode),
      networkMode: mode,
    });
    conn = new Connection(endpoints[0].url, {
      commitment: "confirmed",
      fetch: solanaRpcFailover(endpoints),
    });
    _connections.set(mode, conn);
  }
  return conn;
}

export function isValidSolanaAddress(address: string): boolean {
  try {
    const trimmed = address.trim();
    if (!trimmed || trimmed.startsWith("0x")) return false;
    const pk = new PublicKey(trimmed);
    return pk.toBase58() === trimmed;
  } catch {
    return false;
  }
}

/**
 * On EVM -> Solana CCTP transfers, `mintRecipient` must be the 32-byte
 * SPL USDC Associated Token Account (ATA) of the recipient's Solana wallet.
 */
export function solanaAddressToUsdcAtaBytes32(ownerAddress: string, inputMode: unknown = "mainnet"): Hex {
  const owner = new PublicKey(ownerAddress.trim());
  const ata = getAssociatedTokenAddressSync(solanaUsdcMintForMode(inputMode), owner, true);
  return bytesToHex(ata.toBytes());
}

export function solanaUsdcAtaAddress(ownerAddress: string, inputMode: unknown = "mainnet"): PublicKey {
  return getAssociatedTokenAddressSync(
    solanaUsdcMintForMode(inputMode),
    new PublicKey(ownerAddress.trim()),
    true,
  );
}

export async function readSolanaBalances(ownerAddress: string, inputMode: unknown = "mainnet"): Promise<{
  usdc: number;
  usdcUnits: bigint;
  gas: number;
}> {
  const mode = parseNetworkMode(inputMode);
  const conn = solanaConnection(mode);
  const usdcMint = solanaUsdcMintForMode(mode);
  const owner = new PublicKey(ownerAddress);
  const ata = getAssociatedTokenAddressSync(usdcMint, owner, true);

  const [lamports, tokenAccountInfo] = await Promise.all([
    conn.getBalance(owner, "confirmed"),
    conn.getTokenAccountBalance(ata, "confirmed").catch(() => null),
  ]);

  const usdcUnits = tokenAccountInfo?.value?.amount
    ? BigInt(tokenAccountInfo.value.amount)
    : 0n;

  return {
    usdc: Number(usdcUnits) / 1_000_000,
    usdcUnits,
    gas: lamports / 1_000_000_000,
  };
}

function findPda(
  seeds: Array<Buffer | Uint8Array>,
  programId: PublicKey,
): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

const SOLANA_SIGNATURE_GRACE_MS = 180_000;
const SOLANA_SIGNATURE_POLL_MS = 2_000;

function isSolanaBlockhashExpiry(error: unknown): boolean {
  const message =
    error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /block height exceeded|blockhash.*expired|has expired/i.test(message);
}

async function waitForSolanaConfirmation(
  conn: Connection,
  signature: string,
  blockhash: string,
  lastValidBlockHeight: number,
): Promise<void> {
  try {
    const confirmation = await conn.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      "confirmed",
    );
    if (confirmation.value.err) {
      throw new Error(
        `Solana transaction failed: ${JSON.stringify(confirmation.value.err)}`,
      );
    }
    return;
  } catch (error) {
    if (!isSolanaBlockhashExpiry(error)) throw error;
    const deadline = Date.now() + SOLANA_SIGNATURE_GRACE_MS;
    let rpcError: unknown;
    while (Date.now() < deadline) {
      let statuses;
      try {
        statuses = await conn.getSignatureStatuses([signature], {
          searchTransactionHistory: true,
        });
      } catch (statusError) {
        rpcError = statusError;
        await new Promise((resolve) =>
          setTimeout(resolve, SOLANA_SIGNATURE_POLL_MS),
        );
        continue;
      }
      const value = statuses.value[0];
      if (value?.err) {
        throw new Error(
          `Solana transaction failed: ${JSON.stringify(value.err)}`,
        );
      }
      if (
        value?.confirmationStatus === "confirmed" ||
        value?.confirmationStatus === "finalized"
      ) {
        return;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, SOLANA_SIGNATURE_POLL_MS),
      );
    }
    if (rpcError) throw rpcError;
    throw error;
  }
}

async function assertSolanaFeePayerBalance(
  conn: Connection,
  feePayer: PublicKey,
  minLamports: bigint,
): Promise<void> {
  const lamports = BigInt(await conn.getBalance(feePayer, "confirmed"));
  if (lamports < minLamports) {
    log.error("solana fee payer low SOL balance", {
      feePayer: feePayer.toBase58(),
      lamports: lamports.toString(),
      minLamports: minLamports.toString(),
    });
    throw new SolanaTxError(
      "InsufficientSolForRent",
      "Solana gas sponsor is temporarily low on SOL, please try again shortly",
      `feePayer ${feePayer.toBase58()} has ${lamports} lamports, needs ${minLamports}`,
    );
  }
}

async function assertFreshSolanaUsdcBalance(
  conn: Connection,
  ata: PublicKey,
  requiredUnits: bigint,
): Promise<void> {
  const tokenAccountInfo = await conn
    .getTokenAccountBalance(ata, "confirmed")
    .catch(() => null);
  const availableUnits = tokenAccountInfo?.value?.amount
    ? BigInt(tokenAccountInfo.value.amount)
    : 0n;
  if (availableUnits < requiredUnits) {
    log.error("solana insufficient fresh SPL USDC balance", {
      ata: ata.toBase58(),
      availableUnits: availableUnits.toString(),
      requiredUnits: requiredUnits.toString(),
    });
    throw new SolanaTxError(
      "InsufficientFunds",
      "Insufficient USDC balance on Solana",
      `available=${availableUnits} required=${requiredUnits}`,
    );
  }
}

export async function signAndSendSolanaTxWithCircle(params: {
  walletId: string;
  feePayer: PublicKey;
  instructions: TransactionInstruction[];
  extraSigners?: Keypair[];
  computeUnitLimit?: number;
  onTxHash?: (signature: string) => Promise<void> | void;
  networkMode?: NetworkMode;
}): Promise<string> {
  const mode = parseNetworkMode(params.networkMode);
  const conn = solanaConnection(mode);
  const computeInstructions: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({
      units: params.computeUnitLimit ?? 250_000,
    }),
    ComputeBudgetProgram.setComputeUnitPrice({
      microLamports: DEFAULT_PRIORITY_FEE_MICROLAMPORTS,
    }),
  ];

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    // Use "confirmed" commitment so preflight simulation ("confirmed") always recognizes the blockhash.
    const { blockhash, lastValidBlockHeight } =
      await conn.getLatestBlockhash("confirmed");

    const tx = new Transaction({
      feePayer: params.feePayer,
      blockhash,
      lastValidBlockHeight,
    });
    for (const ix of computeInstructions) {
      tx.add(ix);
    }
    for (const ix of params.instructions) {
      tx.add(ix);
    }
    if (params.extraSigners?.length) {
      tx.partialSign(...params.extraSigners);
    }

    const rawTransaction = tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString("base64");

    const signed = await withUpstreamRetry("Circle wallet signing", () =>
      circleClientForMode(mode).signTransaction({
        walletId: params.walletId,
        rawTransaction,
      }),
    );

    const signedTxBase64 = signed.data?.signedTransaction;
    if (!signedTxBase64) {
      throw new Error("Circle failed to sign Solana transaction");
    }

    try {
      const signature = await conn.sendRawTransaction(
        Buffer.from(signedTxBase64, "base64"),
        { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 },
      );
      await waitForSolanaConfirmation(
        conn,
        signature,
        blockhash,
        lastValidBlockHeight,
      );
      if (params.onTxHash) {
        await params.onTxHash(signature);
      }
      return signature;
    } catch (err) {
      let logs: string[] | null = null;
      if (err instanceof SendTransactionError) {
        logs = err.logs ?? (await err.getLogs(conn).catch(() => null));
      }
      const parsed = parseSolanaSimulationError(err, logs);
      log.error("solana transaction send/simulation failed", {
        attempt,
        code: parsed.code,
        message: parsed.message,
        logs: parsed.logs,
      });
      lastError = parsed;
      // Retry once with a fresh confirmed blockhash if the blockhash expired or wasn't recognized.
      if (parsed.code === "BlockhashNotFound" && attempt === 0) {
        continue;
      }
      throw parsed;
    }
  }
  throw lastError;
}

/**
 * Transfers Devnet USDC (SPL) from a user's Circle-controlled Solana wallet to any
 * Solana recipient address, creating their USDC ATA idempotently if needed and
 * confirming the transaction on-chain.
 */
export async function transferUsdcOnSolanaFromCircleWallet(params: {
  walletId: string;
  ownerAddress: string;
  recipientAddress: string;
  amountUnits: bigint;
  feeParams?: { treasuryOwner: string; feeUnits: bigint };
  networkMode?: NetworkMode;
}): Promise<{ txHash: string }> {
  const mode = parseNetworkMode(params.networkMode);
  const conn = solanaConnection(mode);
  const usdcMint = solanaUsdcMintForMode(mode);
  const ownerPubkey = new PublicKey(params.ownerAddress);
  const recipientPubkey = new PublicKey(params.recipientAddress);
  const senderAta = getAssociatedTokenAddressSync(usdcMint, ownerPubkey, true);
  const recipientAta = getAssociatedTokenAddressSync(usdcMint, recipientPubkey, true);

  const relayer = getSolanaBridgeRelayerKeypair(mode);
  if (!relayer) {
    throw new Error("Solana relayer wallet (SOLANA_BRIDGE_RELAYER_PRIVATE_KEY) is not configured");
  }
  const feePayer = relayer.publicKey;
  const totalRequiredUsdc =
    params.amountUnits + (params.feeParams?.feeUnits ?? 0n);

  // Pre-flight checks: verify fee-payer SOL rent balance & fresh sender SPL USDC balance before signing.
  await Promise.all([
    assertSolanaFeePayerBalance(conn, feePayer, MIN_RELAYER_LAMPORTS_TRANSFER),
    assertFreshSolanaUsdcBalance(conn, senderAta, totalRequiredUsdc),
  ]);

  const instructions: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(
      feePayer,
      recipientAta,
      recipientPubkey,
      usdcMint,
    ),
    createTransferInstruction(
      senderAta,
      recipientAta,
      ownerPubkey,
      params.amountUnits,
    ),
  ];

  if (params.feeParams && params.feeParams.feeUnits > 0n) {
    const treasuryPubkey = new PublicKey(params.feeParams.treasuryOwner);
    const treasuryAta = getAssociatedTokenAddressSync(usdcMint, treasuryPubkey, true);
    const treasuryAtaInfo = await conn.getAccountInfo(treasuryAta, "confirmed");
    if (!treasuryAtaInfo) {
      instructions.push(
        createAssociatedTokenAccountIdempotentInstruction(
          feePayer,
          treasuryAta,
          treasuryPubkey,
          usdcMint,
        ),
      );
    }
    instructions.push(
      createTransferInstruction(
        senderAta,
        treasuryAta,
        ownerPubkey,
        params.feeParams.feeUnits,
      ),
    );
  }

  const signature = await signAndSendSolanaTxWithCircle({
    walletId: params.walletId,
    feePayer,
    instructions,
    extraSigners: [relayer],
    networkMode: mode,
  });

  return { txHash: signature };
}

export function deriveSolanaDepositForBurnAccounts(params: {
  ownerAddress: string;
  destinationDomain: number;
  networkMode?: NetworkMode;
}) {
  const mode = parseNetworkMode(params.networkMode);
  const usdcMint = solanaUsdcMintForMode(mode);
  const owner = new PublicKey(params.ownerAddress);
  const burnTokenAccount = getAssociatedTokenAddressSync(
    usdcMint,
    owner,
    true,
  );
  const senderAuthorityPda = findPda(
    [Buffer.from("sender_authority")],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const denylistAccount = findPda(
    [Buffer.from("denylist_account"), owner.toBuffer()],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const messageTransmitter = findPda(
    [Buffer.from("message_transmitter")],
    SOLANA_MESSAGE_TRANSMITTER_V2,
  );
  const tokenMessenger = findPda(
    [Buffer.from("token_messenger")],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const remoteTokenMessenger = findPda(
    [
      Buffer.from("remote_token_messenger"),
      Buffer.from(params.destinationDomain.toString()),
    ],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const tokenMinter = findPda(
    [Buffer.from("token_minter")],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const localToken = findPda(
    [Buffer.from("local_token"), usdcMint.toBuffer()],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const eventAuthority = findPda(
    [Buffer.from("__event_authority")],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );

  return {
    owner,
    burnTokenAccount,
    senderAuthorityPda,
    denylistAccount,
    messageTransmitter,
    tokenMessenger,
    remoteTokenMessenger,
    tokenMinter,
    localToken,
    eventAuthority,
  };
}

export async function burnCctpFromSolanaCircleWallet(params: {
  walletId: string;
  ownerAddress: string;
  amountUnits: bigint;
  destinationDomain: number;
  mintRecipientBytes32: Hex;
  maxFeeUnits: bigint;
  minFinalityThreshold: number;
  feeParams?: { treasuryOwner: string; feeUnits: bigint };
  onBurnHash?: (burnTxHash: string) => Promise<void> | void;
  networkMode?: NetworkMode;
}): Promise<{ burnTxHash: string }> {
  const mode = parseNetworkMode(params.networkMode);
  const conn = solanaConnection(mode);
  const usdcMint = solanaUsdcMintForMode(mode);
  const {
    owner,
    burnTokenAccount,
    senderAuthorityPda,
    denylistAccount,
    messageTransmitter,
    tokenMessenger,
    remoteTokenMessenger,
    tokenMinter,
    localToken,
    eventAuthority,
  } = deriveSolanaDepositForBurnAccounts({
    ownerAddress: params.ownerAddress,
    destinationDomain: params.destinationDomain,
    networkMode: mode,
  });

  const relayer = getSolanaBridgeRelayerKeypair(mode);
  const feePayer = relayer ? relayer.publicKey : owner;
  const totalRequiredUsdc =
    params.amountUnits + (params.feeParams?.feeUnits ?? 0n);

  // Pre-flight checks: fee-payer SOL for rent/fees, fresh on-chain USDC balance, and destination domain PDA.
  const [, , remoteTmInfo] = await Promise.all([
    assertSolanaFeePayerBalance(conn, feePayer, MIN_RELAYER_LAMPORTS_CCTP_BURN),
    assertFreshSolanaUsdcBalance(conn, burnTokenAccount, totalRequiredUsdc),
    conn.getAccountInfo(remoteTokenMessenger, "confirmed"),
  ]);
  if (!remoteTmInfo) {
    throw new SolanaTxError(
      "UnsupportedRoute",
      "This Solana bridge route is temporarily unavailable",
      `remote_token_messenger PDA missing for domain ${params.destinationDomain}`,
    );
  }

  const messageSentEventKeypair = Keypair.generate();
  const extraSigners = relayer
    ? [messageSentEventKeypair, relayer]
    : [messageSentEventKeypair];

  // DepositForBurnParams Borsh layout (96 bytes total)
  const data = Buffer.alloc(96);
  DEPOSIT_FOR_BURN_DISCRIMINATOR.copy(data, 0);
  data.writeBigUInt64LE(params.amountUnits, 8);
  data.writeUInt32LE(params.destinationDomain, 16);
  Buffer.from(hexToBytes(params.mintRecipientBytes32)).copy(data, 20);
  // destination_caller = 32 zero bytes (offset 52..84)
  data.writeBigUInt64LE(params.maxFeeUnits, 84);
  data.writeUInt32LE(params.minFinalityThreshold, 92);

  const ix = new TransactionInstruction({
    programId: SOLANA_TOKEN_MESSENGER_MINTER_V2,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: feePayer, isSigner: true, isWritable: true },
      { pubkey: senderAuthorityPda, isSigner: false, isWritable: false },
      { pubkey: burnTokenAccount, isSigner: false, isWritable: true },
      { pubkey: denylistAccount, isSigner: false, isWritable: false },
      { pubkey: messageTransmitter, isSigner: false, isWritable: true },
      { pubkey: tokenMessenger, isSigner: false, isWritable: false },
      { pubkey: remoteTokenMessenger, isSigner: false, isWritable: false },
      { pubkey: tokenMinter, isSigner: false, isWritable: false },
      { pubkey: localToken, isSigner: false, isWritable: true },
      { pubkey: usdcMint, isSigner: false, isWritable: true },
      {
        pubkey: messageSentEventKeypair.publicKey,
        isSigner: true,
        isWritable: true,
      },
      {
        pubkey: SOLANA_MESSAGE_TRANSMITTER_V2,
        isSigner: false,
        isWritable: false,
      },
      {
        pubkey: SOLANA_TOKEN_MESSENGER_MINTER_V2,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthority, isSigner: false, isWritable: false },
      {
        pubkey: SOLANA_TOKEN_MESSENGER_MINTER_V2,
        isSigner: false,
        isWritable: false,
      },
    ],
    data,
  });

  const preInstructions: TransactionInstruction[] = [];
  if (params.feeParams && params.feeParams.feeUnits > 0n) {
    const treasuryPubkey = new PublicKey(params.feeParams.treasuryOwner);
    const treasuryAta = getAssociatedTokenAddressSync(
      usdcMint,
      treasuryPubkey,
      true,
    );
    const treasuryAtaInfo = await conn.getAccountInfo(
      treasuryAta,
      "confirmed",
    );
    if (!treasuryAtaInfo) {
      preInstructions.push(
        createAssociatedTokenAccountIdempotentInstruction(
          feePayer,
          treasuryAta,
          treasuryPubkey,
          usdcMint,
        ),
      );
    }
    preInstructions.push(
      createTransferInstruction(
        burnTokenAccount,
        treasuryAta,
        owner,
        params.feeParams.feeUnits,
      ),
    );
  }

  const burnTxHash = await signAndSendSolanaTxWithCircle({
    walletId: params.walletId,
    feePayer,
    instructions: [...preInstructions, ix],
    extraSigners,
    computeUnitLimit: 300_000,
    onTxHash: params.onBurnHash,
    networkMode: mode,
  });

  return { burnTxHash };
}

async function buildReceiveCctpInstructions(params: {
  payerAddress: string;
  recipientSolanaAddress?: string;
  recipientAtaAddress?: string;
  sourceDomain: number;
  sourceUsdcAddressHex: Hex;
  messageHex: Hex;
  attestationHex: Hex;
  networkMode?: NetworkMode;
}): Promise<{
  ataInstruction: TransactionInstruction | null;
  receiveInstruction: TransactionInstruction;
}> {
  const mode = parseNetworkMode(params.networkMode);
  const conn = solanaConnection(mode);
  const usdcMint = solanaUsdcMintForMode(mode);
  const payer = new PublicKey(params.payerAddress);
  const recipientOwner = params.recipientSolanaAddress
    ? new PublicKey(params.recipientSolanaAddress)
    : null;
  const recipientAta = params.recipientAtaAddress
    ? new PublicKey(params.recipientAtaAddress)
    : recipientOwner
      ? getAssociatedTokenAddressSync(usdcMint, recipientOwner, true)
      : null;
  if (!recipientAta) {
    throw new Error("Missing Solana recipient address");
  }

  let ataInstruction: TransactionInstruction | null = null;
  if (recipientOwner) {
    const existingAta = await conn.getAccountInfo(recipientAta, "confirmed");
    if (!existingAta) {
      ataInstruction = createAssociatedTokenAccountIdempotentInstruction(
        payer,
        recipientAta,
        recipientOwner,
        usdcMint,
      );
    }
  }

  const messageBytes = Buffer.from(hexToBytes(params.messageHex));
  const attestationBytes = Buffer.from(hexToBytes(params.attestationHex));
  const eventNonce = messageBytes.subarray(12, 44);

  const tokenMessenger = findPda(
    [Buffer.from("token_messenger")],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const tokenMessengerInfo = await conn.getAccountInfo(
    tokenMessenger,
    "confirmed",
  );
  if (!tokenMessengerInfo || tokenMessengerInfo.data.length < 141) {
    throw new Error("Failed to load Solana TokenMessengerV2 account");
  }
  const feeRecipient = new PublicKey(
    tokenMessengerInfo.data.subarray(109, 141),
  );
  const feeRecipientAta = getAssociatedTokenAddressSync(
    usdcMint,
    feeRecipient,
    true,
  );

  const messageTransmitter = findPda(
    [Buffer.from("message_transmitter")],
    SOLANA_MESSAGE_TRANSMITTER_V2,
  );
  const authorityPda = findPda(
    [
      Buffer.from("message_transmitter_authority"),
      SOLANA_TOKEN_MESSENGER_MINTER_V2.toBuffer(),
    ],
    SOLANA_MESSAGE_TRANSMITTER_V2,
  );
  const usedNonce = findPda(
    [Buffer.from("used_nonce"), eventNonce],
    SOLANA_MESSAGE_TRANSMITTER_V2,
  );
  const mtEventAuthority = findPda(
    [Buffer.from("__event_authority")],
    SOLANA_MESSAGE_TRANSMITTER_V2,
  );

  const remoteTokenMessenger = findPda(
    [
      Buffer.from("remote_token_messenger"),
      Buffer.from(params.sourceDomain.toString()),
    ],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const tokenMinter = findPda(
    [Buffer.from("token_minter")],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const localToken = findPda(
    [Buffer.from("local_token"), usdcMint.toBuffer()],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const remoteTokenBytes = Buffer.alloc(32);
  const rawRemoteToken = Buffer.from(hexToBytes(params.sourceUsdcAddressHex));
  rawRemoteToken.copy(
    remoteTokenBytes,
    Math.max(0, 32 - rawRemoteToken.length),
  );
  const tokenPair = findPda(
    [
      Buffer.from("token_pair"),
      Buffer.from(params.sourceDomain.toString()),
      remoteTokenBytes,
    ],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const custodyTokenAccount = findPda(
    [Buffer.from("custody"), usdcMint.toBuffer()],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );
  const tmEventAuthority = findPda(
    [Buffer.from("__event_authority")],
    SOLANA_TOKEN_MESSENGER_MINTER_V2,
  );

  const data = Buffer.alloc(
    8 + 4 + messageBytes.length + 4 + attestationBytes.length,
  );
  let offset = 0;
  RECEIVE_MESSAGE_DISCRIMINATOR.copy(data, offset);
  offset += 8;
  data.writeUInt32LE(messageBytes.length, offset);
  offset += 4;
  messageBytes.copy(data, offset);
  offset += messageBytes.length;
  data.writeUInt32LE(attestationBytes.length, offset);
  offset += 4;
  attestationBytes.copy(data, offset);

  const ix = new TransactionInstruction({
    programId: SOLANA_MESSAGE_TRANSMITTER_V2,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: payer, isSigner: true, isWritable: false },
      { pubkey: authorityPda, isSigner: false, isWritable: false },
      { pubkey: messageTransmitter, isSigner: false, isWritable: false },
      { pubkey: usedNonce, isSigner: false, isWritable: true },
      {
        pubkey: SOLANA_TOKEN_MESSENGER_MINTER_V2,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: mtEventAuthority, isSigner: false, isWritable: false },
      {
        pubkey: SOLANA_MESSAGE_TRANSMITTER_V2,
        isSigner: false,
        isWritable: false,
      },
      // Remaining accounts for TokenMessengerMinterV2 CPI
      { pubkey: tokenMessenger, isSigner: false, isWritable: false },
      { pubkey: remoteTokenMessenger, isSigner: false, isWritable: false },
      { pubkey: tokenMinter, isSigner: false, isWritable: true },
      { pubkey: localToken, isSigner: false, isWritable: true },
      { pubkey: tokenPair, isSigner: false, isWritable: false },
      { pubkey: feeRecipientAta, isSigner: false, isWritable: true },
      { pubkey: recipientAta, isSigner: false, isWritable: true },
      { pubkey: custodyTokenAccount, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: tmEventAuthority, isSigner: false, isWritable: false },
      {
        pubkey: SOLANA_TOKEN_MESSENGER_MINTER_V2,
        isSigner: false,
        isWritable: false,
      },
    ],
    data,
  });
  return { ataInstruction, receiveInstruction: ix };
}

export async function receiveCctpMessageOnSolana(params: {
  walletId: string;
  payerAddress: string;
  recipientSolanaAddress?: string;
  recipientAtaAddress?: string;
  sourceDomain: number;
  sourceUsdcAddressHex: Hex;
  messageHex: Hex;
  attestationHex: Hex;
  networkMode?: NetworkMode;
}): Promise<string> {
  const mode = parseNetworkMode(params.networkMode);
  const payer = new PublicKey(params.payerAddress);
  const { ataInstruction, receiveInstruction } =
    await buildReceiveCctpInstructions(params);

  // Separate ATA creation into its own tx so receive_message stays under Solana's 1232-byte packet limit
  if (ataInstruction) {
    await signAndSendSolanaTxWithCircle({
      walletId: params.walletId,
      feePayer: payer,
      instructions: [ataInstruction],
      networkMode: mode,
    });
  }

  return signAndSendSolanaTxWithCircle({
    walletId: params.walletId,
    feePayer: payer,
    instructions: [receiveInstruction],
    networkMode: mode,
  });
}

export async function relayMintOnSolanaDestination(params: {
  recipientSolanaAddress?: string;
  recipientAtaAddress?: string;
  sourceDomain: number;
  sourceUsdcAddressHex: Hex;
  messageHex: Hex;
  attestationHex: Hex;
  networkMode?: NetworkMode;
}): Promise<{ txHash?: string; alreadyMinted?: boolean; costLamports?: bigint }> {
  const mode = parseNetworkMode(params.networkMode);
  const relayer = getSolanaBridgeRelayerKeypair(mode);
  if (!relayer) {
    throw new Error("Solana bridge relayer wallet is not configured");
  }
  const conn = solanaConnection(mode);
  const { ataInstruction, receiveInstruction } =
    await buildReceiveCctpInstructions({
      ...params,
      payerAddress: relayer.publicKey.toBase58(),
      networkMode: mode,
    });

  // Separate ATA creation into its own tx so receive_message stays under Solana's 1232-byte packet limit
  if (ataInstruction) {
    const ataBlockhash = await conn.getLatestBlockhash("confirmed");
    const ataTx = new Transaction({
      feePayer: relayer.publicKey,
      blockhash: ataBlockhash.blockhash,
      lastValidBlockHeight: ataBlockhash.lastValidBlockHeight,
    }).add(ataInstruction);
    ataTx.sign(relayer);
    const ataSig = await conn.sendRawTransaction(ataTx.serialize(), {
      skipPreflight: false,
      preflightCommitment: "confirmed",
    });
    const ataConf = await conn.confirmTransaction(
      { signature: ataSig, ...ataBlockhash },
      "confirmed",
    );
    if (ataConf.value.err) {
      throw new Error(
        `Solana ATA creation failed: ${JSON.stringify(ataConf.value.err)}`,
      );
    }
  }

  const { blockhash, lastValidBlockHeight } =
    await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: relayer.publicKey,
    blockhash,
    lastValidBlockHeight,
  }).add(receiveInstruction);
  tx.sign(relayer);

  try {
    const signature = await conn.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      preflightCommitment: "confirmed",
    });
    const confirmation = await conn.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      "confirmed",
    );
    if (confirmation.value.err) {
      throw new Error(
        `Solana relayer mint failed: ${JSON.stringify(confirmation.value.err)}`,
      );
    }
    // Actual on-chain cost for spend accounting: the tx fee plus any rent the relayer funded
    // (visible as the relayer's pre/post balance delta).
    let costLamports: bigint | undefined;
    try {
      const parsed = await conn.getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (parsed?.meta) {
        const payerIdx = parsed.transaction.message
          .getAccountKeys()
          .keySegments()
          .flat()
          .findIndex((k) => k.equals(relayer.publicKey));
        const delta =
          payerIdx >= 0 &&
          parsed.meta.preBalances[payerIdx] !== undefined &&
          parsed.meta.postBalances[payerIdx] !== undefined
            ? BigInt(parsed.meta.preBalances[payerIdx]) - BigInt(parsed.meta.postBalances[payerIdx])
            : 0n;
        costLamports = delta > 0n ? delta : BigInt(parsed.meta.fee ?? 0);
      }
    } catch {
      costLamports = undefined;
    }
    return { txHash: signature, costLamports };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("already in use") || msg.includes("Nonce already used")) {
      return { alreadyMinted: true };
    }
    let logs: string[] | null = null;
    if (err instanceof SendTransactionError) {
      logs = err.logs ?? (await err.getLogs(conn).catch(() => null));
    }
    const parsed = parseSolanaSimulationError(err, logs);
    log.error("solana relayer mint failed", {
      code: parsed.code,
      message: parsed.message,
      logs: parsed.logs,
    });
    throw parsed;
  }
}
