import { NextResponse } from "next/server";
import { isAddress, createPublicClient, http, zeroAddress } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import {
  cctpChainsForMode,
  readChainBalances,
  rpcUrlFor,
  type CctpChainId,
} from "@/lib/cctp";
import { sanitizeEnsAvatarRecord } from "@/lib/ssrf-guard";
import { isValidSolanaAddress, readSolanaBalances } from "@/lib/solana-cctp";
import { networkModeFromRequest } from "@/lib/network-mode";
import { clientIp, limitRequest } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

const mainnetClient = createPublicClient({
  chain: mainnet,
  transport: http(process.env.ETH_MAINNET_RPC_URL || "https://ethereum-rpc.publicnode.com", {
    timeout: 5_000,
  }),
});

export interface EvmValidationResult {
  address: string;
  isValid: boolean;
  isContract: boolean;
  txCount: number;
  balanceUsdc: string;
  hasActivity: boolean;
  network: string;
  ensName?: string | null;
  ensAvatar?: string | null;
  error?: string;
}

/** Successful validations are held for a minute so repeated checks never re-hit upstream RPC/ENS. */
const VALIDATE_CACHE_TTL_MS = 60_000;
const VALIDATE_CACHE_MAX = 500;
const validateCache = new Map<string, { at: number; body: Record<string, unknown> }>();

function validateCacheGet(key: string): Record<string, unknown> | null {
  const entry = validateCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > VALIDATE_CACHE_TTL_MS) {
    validateCache.delete(key);
    return null;
  }
  return entry.body;
}

function validateCacheSet(key: string, body: Record<string, unknown>): void {
  if (validateCache.size >= VALIDATE_CACHE_MAX) {
    const oldest = validateCache.keys().next().value;
    if (oldest !== undefined) validateCache.delete(oldest);
  }
  validateCache.set(key, { at: Date.now(), body });
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;

  const networkMode = networkModeFromRequest(request);
  const ip = clientIp(request.headers);
  const ipLimited = await limitRequest(`evm-validate-ip:${ip}`, 60);
  if (ipLimited) return ipLimited;
  const globalLimited = await limitRequest("evm-validate-global", 600);
  if (globalLimited) return globalLimited;

  const { searchParams } = new URL(request.url);
  const rawInput = searchParams.get("address")?.trim();
  const chainParam = (searchParams.get("chain")?.trim() || "arc") as CctpChainId;
  const chainCfg =
    chainParam in cctpChainsForMode(networkMode) ? cctpChainsForMode(networkMode)[chainParam] : cctpChainsForMode(networkMode)[networkMode === "mainnet" ? "base" : "arc"];
  const networkName = chainCfg.name;

  if (!rawInput) {
    return NextResponse.json({ error: "Missing address" }, { status: 400 });
  }

  const cacheKey = `${networkMode}:${chainParam}:${rawInput.toLowerCase()}`;
  const cached = validateCacheGet(cacheKey);
  if (cached) return NextResponse.json(cached);

  if (chainCfg.isSolana) {
    if (!isValidSolanaAddress(rawInput)) {
      return NextResponse.json({
        isValid: false,
        address: rawInput,
        error: "Invalid Solana address format",
      });
    }
    try {
      const bal = await readSolanaBalances(rawInput, networkMode);
      const body = {
        isValid: true,
        address: rawInput,
        isContract: false,
        txCount: 0,
        balanceUsdc: bal.usdc.toFixed(2),
        hasActivity: bal.gas > 0 || bal.usdc > 0,
        network: networkName,
      };
      validateCacheSet(cacheKey, body);
      return NextResponse.json(body);
    } catch {
      const body = {
        isValid: true,
        address: rawInput,
        isContract: false,
        txCount: 0,
        balanceUsdc: "0.00",
        hasActivity: false,
        network: networkName,
      };
      // A transient RPC failure is never cached: the next request retries the read.
      return NextResponse.json(body);
    }
  }

  let resolvedAddress = rawInput;
  let ensName: string | null = null;
  let ensAvatar: string | null = null;

  // Support forward ENS resolution when user enters a .eth name
  if (rawInput.toLowerCase().endsWith(".eth")) {
    try {
      const normalized = normalize(rawInput);
      const [addr, avatarRecord] = await Promise.all([
        mainnetClient.getEnsAddress({ name: normalized }),
        // Raw text record only: viem's getEnsAvatar follows NFT-type records' tokenURI server-side,
        // which is a blind SSRF into whatever URL the name owner chooses.
        mainnetClient.getEnsText({ name: normalized, key: "avatar" }).catch(() => null),
      ]);
      if (!addr || addr.toLowerCase() === zeroAddress) {
        return NextResponse.json({
          isValid: false,
          address: rawInput,
          error: `ENS name "${rawInput}" did not resolve to an address`,
        });
      }
      resolvedAddress = addr;
      ensName = normalized;
      ensAvatar = sanitizeEnsAvatarRecord(avatarRecord);
    } catch {
      return NextResponse.json({
        isValid: false,
        address: rawInput,
        error: `Could not resolve ENS name "${rawInput}"`,
      });
    }
  }

  if (!isAddress(resolvedAddress) || resolvedAddress.toLowerCase() === zeroAddress) {
    return NextResponse.json({
      isValid: false,
      address: rawInput,
      error:
        resolvedAddress.toLowerCase() === zeroAddress
          ? "Zero address is not supported"
          : "Invalid EVM address format",
    });
  }

  // Mainnet never falls back to the Arc testnet RPC or a chain default: an unconfigured mainnet
  // chain answers 503 before any fetch, so a testnet endpoint can never serve a mainnet validation.
  const targetRpc =
    networkMode === "mainnet"
      ? rpcUrlFor(chainCfg.id, networkMode)
      : rpcUrlFor(chainCfg.id, networkMode) || chainCfg.chain?.rpcUrls.default.http[0];
  if (!targetRpc) {
    return NextResponse.json({ error: "Chain RPC is not configured" }, { status: 503 });
  }

  try {
    const payload = [
      { jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [resolvedAddress, "latest"] },
      { jsonrpc: "2.0", id: 2, method: "eth_getTransactionCount", params: [resolvedAddress, "latest"] },
    ];

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_500);

    const rpcPromise = fetch(targetRpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    }).catch(() => null);

    const usdcPromise = readChainBalances(chainCfg.id, resolvedAddress, networkMode).catch(() => ({
      usdc: 0,
      gas: 0,
    }));

    const ensPromise = ensName
      ? Promise.resolve({ ensName, ensAvatar })
      : (async () => {
          try {
            const name = await mainnetClient.getEnsName({
              address: resolvedAddress as `0x${string}`,
            });
            if (!name) return { ensName: null, ensAvatar: null };
            const avatarRecord = await mainnetClient.getEnsText({ name, key: "avatar" }).catch(() => null);
            return { ensName: name, ensAvatar: sanitizeEnsAvatarRecord(avatarRecord) };
          } catch {
            return { ensName: null, ensAvatar: null };
          }
        })();

    const [res, bal, ensData] = await Promise.all([rpcPromise, usdcPromise, ensPromise]);
    clearTimeout(timeout);

    let isContract = false;
    let txCount = 0;
    if (res && res.ok) {
      const data = (await res.json().catch(() => [])) as Array<{ id: number; result?: string }>;
      const codeResult = data.find((d) => d.id === 1)?.result || "0x";
      const txCountHex = data.find((d) => d.id === 2)?.result || "0x0";
      isContract = codeResult !== "0x" && codeResult !== "0x0";
      txCount = Number.parseInt(txCountHex, 16) || 0;
    }

    const body = {
      address: resolvedAddress,
      isValid: true,
      isContract,
      txCount,
      balanceUsdc: bal.usdc.toFixed(2),
      hasActivity: txCount > 0 || bal.usdc > 0 || bal.gas > 0,
      network: networkName,
      ensName: ensData.ensName,
      ensAvatar: ensData.ensAvatar,
    };
    validateCacheSet(cacheKey, body);
    return NextResponse.json(body);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "RPC check failed";
    return NextResponse.json({
      address: resolvedAddress,
      isValid: true,
      isContract: false,
      txCount: 0,
      balanceUsdc: "0.00",
      hasActivity: false,
      network: networkName,
      ensName,
      ensAvatar,
      rpcWarning: msg,
    });
  }
}
