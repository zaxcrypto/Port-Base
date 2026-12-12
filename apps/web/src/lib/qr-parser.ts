import { getAddress, isAddress, zeroAddress } from "viem";
import { parseFazerParam } from "@/features/profile/pay-link";
import {
  FAZER_CONSECUTIVE_PUNCT_REGEX,
  RESERVED_USERNAMES,
} from "@/lib/username";

export type QrEvmChainId =
  | "arc"
  | "base"
  | "arbitrum"
  | "optimism"
  | "polygon"
  | "avalanche"
  | "unichain"
  | "monad";

export type ParsedPaymentQr =
  | { kind: "fazer"; username: string; handle: string; amount?: string }
  | { kind: "evm"; address: `0x${string}`; chainId?: QrEvmChainId; amount?: string }
  | { kind: "solana"; address: string; amount?: string };

export const UNSUPPORTED_QR_MESSAGE =
  "Unsupported QR code. Scan a Fazer or wallet address QR.";

const MAX_QR_LENGTH = 2048;

const ALLOWED_FAZER_HOSTS = new Set(["fazer.pro", "www.fazer.pro"]);

const FORBIDDEN_EVM_ADDRESSES = new Set([
  zeroAddress.toLowerCase(),
  "0x000000000000000000000000000000000000dead",
]);

const EIP155_CHAIN_MAP: Record<number, QrEvmChainId> = {
  5042002: "arc",
  84532: "base",
  8453: "base",
  421614: "arbitrum",
  42161: "arbitrum",
  11155420: "optimism",
  10: "optimism",
  80002: "polygon",
  137: "polygon",
  43113: "avalanche",
  43114: "avalanche",
  1301: "unichain",
  130: "unichain",
  10143: "monad",
};

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, idx]),
);

function decodeBase58ToLength(input: string): Uint8Array | null {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input)) return null;
  let leadingZeros = 0;
  while (leadingZeros < input.length && input[leadingZeros] === "1") {
    leadingZeros += 1;
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const val = BASE58_MAP.get(input[i]);
    if (val === undefined) return null;
    let carry = val;
    for (let j = 0; j < bytes.length; j += 1) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const totalLen = leadingZeros + bytes.length;
  if (totalLen !== 32) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) {
    out[31 - i] = bytes[i];
  }
  return out;
}

function isValidSolanaWalletAddress(candidate: string): boolean {
  const decoded = decodeBase58ToLength(candidate);
  if (!decoded) return false;
  // Reject all-zero Solana System Program address (1111...1111)
  return decoded.some((b) => b !== 0);
}

function parseValidEvmAddress(candidate: string): `0x${string}` | null {
  if (!/^0x[0-9a-fA-F]{40}$/.test(candidate)) return null;
  if (!isAddress(candidate)) return null;
  if (FORBIDDEN_EVM_ADDRESSES.has(candidate.toLowerCase())) return null;
  return getAddress(candidate);
}

function parsePositiveUsdcAmount(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return undefined;
  return trimmed.replace(/^0+(?=\d)/, "");
}

function parseFazerUsernameStrict(raw: string | null | undefined): string | null {
  const parsed = parseFazerParam(raw);
  if (!parsed) return null;
  if (FAZER_CONSECUTIVE_PUNCT_REGEX.test(parsed)) return null;
  if (RESERVED_USERNAMES.has(parsed)) return null;
  return parsed;
}

function parseFazerUrl(raw: string): ParsedPaymentQr | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!ALLOWED_FAZER_HOSTS.has(url.hostname.toLowerCase())) return null;

  const amount = parsePositiveUsdcAmount(url.searchParams.get("amount"));
  const path = url.pathname.replace(/\/+$/, "");

  // /send?fazer=<username> or /send?to=<username> or /send?recipient=<username>
  if (path === "/send") {
    const candidate =
      url.searchParams.get("fazer") ??
      url.searchParams.get("to") ??
      url.searchParams.get("recipient");
    const username = parseFazerUsernameStrict(candidate);
    if (username) {
      return { kind: "fazer", username, handle: `@${username}`, ...(amount ? { amount } : {}) };
    }
    return null;
  }

  // /@<username>, /u/<username>, /profile/<username>
  const profileMatch =
    /^\/@([^/]+)$/.exec(path) ??
    /^\/u\/([^/]+)$/.exec(path) ??
    /^\/profile\/([^/]+)$/.exec(path);
  if (profileMatch) {
    let decodedSegment: string;
    try {
      decodedSegment = decodeURIComponent(profileMatch[1]);
    } catch {
      return null;
    }
    const username = parseFazerUsernameStrict(decodedSegment);
    if (username) {
      return { kind: "fazer", username, handle: `@${username}`, ...(amount ? { amount } : {}) };
    }
  }

  return null;
}

function parseEip681(raw: string): ParsedPaymentQr | null {
  const withoutScheme = raw.slice("ethereum:".length);
  const body = withoutScheme.toLowerCase().startsWith("pay-")
    ? withoutScheme.slice(4)
    : withoutScheme;

  const qIdx = body.indexOf("?");
  const targetPart = qIdx >= 0 ? body.slice(0, qIdx) : body;
  const queryPart = qIdx >= 0 ? body.slice(qIdx + 1) : "";

  const slashIdx = targetPart.indexOf("/");
  const addrAndChain = slashIdx >= 0 ? targetPart.slice(0, slashIdx) : targetPart;
  const fnName = slashIdx >= 0 ? targetPart.slice(slashIdx + 1) : "";

  const atIdx = addrAndChain.indexOf("@");
  const targetAddressRaw = atIdx >= 0 ? addrAndChain.slice(0, atIdx) : addrAndChain;
  const chainIdRaw = atIdx >= 0 ? addrAndChain.slice(atIdx + 1) : "";

  let chainId: QrEvmChainId | undefined;
  if (chainIdRaw) {
    if (!/^\d+$/.test(chainIdRaw)) return null;
    chainId = EIP155_CHAIN_MAP[Number(chainIdRaw)];
  }

  const params = new URLSearchParams(queryPart);

  // ERC-20 transfer form: ethereum:<tokenContract>[@<chainId>]/transfer?address=<recipient>&uint256=...
  if (fnName === "transfer") {
    const targetAddr = parseValidEvmAddress(targetAddressRaw);
    const recipient = parseValidEvmAddress(params.get("address") ?? "");
    if (!targetAddr || !recipient) return null;
    let amount: string | undefined;
    const rawUnits = params.get("uint256");
    if (rawUnits && /^\d+$/.test(rawUnits)) {
      try {
        const units = BigInt(rawUnits);
        if (units > 0n && units <= 1_000_000_000_000n) {
          const whole = units / 1_000_000n;
          const frac = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
          amount = frac ? `${whole}.${frac}` : whole.toString();
        }
      } catch {
        // ignore invalid uint256
      }
    }
    return {
      kind: "evm",
      address: recipient,
      ...(chainId ? { chainId } : {}),
      ...(amount ? { amount } : {}),
    };
  }

  if (fnName) return null;

  const address = parseValidEvmAddress(targetAddressRaw);
  if (!address) return null;

  const amount = parsePositiveUsdcAmount(params.get("amount"));
  return {
    kind: "evm",
    address,
    ...(chainId ? { chainId } : {}),
    ...(amount ? { amount } : {}),
  };
}

function parseSolanaUri(raw: string): ParsedPaymentQr | null {
  const rest = raw.slice("solana:".length);
  const qIdx = rest.indexOf("?");
  const addrPart = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).trim();
  const queryPart = qIdx >= 0 ? rest.slice(qIdx + 1) : "";
  if (!isValidSolanaWalletAddress(addrPart)) return null;
  const params = new URLSearchParams(queryPart);
  const amount = parsePositiveUsdcAmount(params.get("amount"));
  return {
    kind: "solana",
    address: addrPart,
    ...(amount ? { amount } : {}),
  };
}

/**
 * Strictly parses a scanned QR payload into a Fazer, EVM, or Solana payment target.
 * Rejects arbitrary external URLs, dangerous schemes (`javascript:`, `data:`, etc.),
 * zero/burn addresses, and unrecognized strings.
 */
export function parsePaymentQr(raw: string): ParsedPaymentQr | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_QR_LENGTH) return null;
  // Reject ASCII control characters
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;

  const lower = trimmed.toLowerCase();

  // Explicit dangerous scheme block
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("file:") ||
    lower.startsWith("blob:")
  ) {
    return null;
  }

  // 1. Fazer HTTPS URLs (strictly allowlisted host)
  if (lower.startsWith("https://") || lower.startsWith("http://")) {
    return parseFazerUrl(trimmed);
  }

  // 2. EIP-681 URI
  if (lower.startsWith("ethereum:")) {
    return parseEip681(trimmed);
  }

  // 3. Solana Pay URI
  if (lower.startsWith("solana:")) {
    return parseSolanaUri(trimmed);
  }

  // 4. Plain @username Fazer handle (requires explicit leading @)
  if (trimmed.startsWith("@") && !trimmed.includes(" ") && !trimmed.includes("/")) {
    const username = parseFazerUsernameStrict(trimmed);
    if (username) {
      return { kind: "fazer", username, handle: `@${username}` };
    }
    return null;
  }

  // 5. Plain EVM wallet address
  if (trimmed.startsWith("0x") || trimmed.startsWith("0X")) {
    const evm = parseValidEvmAddress(trimmed);
    if (evm) {
      return { kind: "evm", address: evm };
    }
    return null;
  }

  // 6. Plain Solana base58 address
  if (isValidSolanaWalletAddress(trimmed)) {
    return { kind: "solana", address: trimmed };
  }

  return null;
}
