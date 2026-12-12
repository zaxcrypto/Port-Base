import { createHmac, timingSafeEqual } from "node:crypto";
import { claimLinkSecret } from "./env";

/**
 * Integrity for swap quote tokens. The quote a user executes carries the sell token, buy token,
 * sell amount and slippage they reviewed; before this it was plain base64 JSON, so anyone could
 * forge or tamper with it (widen slippage to 49%, swap the pair, inflate amounts) and only the
 * passkey action binding limited the damage. Now the server HMAC-signs every token it mints and
 * execution refuses anything that does not verify. Server-only module: never import from client
 * components (`lib/swap.ts` stays secret-free because it ships to the browser).
 */
export interface SwapQuoteTokenPayload {
  v: number;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  buyAmount: string;
  slippageBps: number;
  exp: number;
  provider?: string;
}

function swapQuoteSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.length >= 16) return explicitSecret;
  return claimLinkSecret();
}

const hmacKey = (secret: string) => `fazer-swap-quote:v1:${secret}`;

/** Signs the exact quote payload; the token is `body.sig` like the send-quote tokens. */
export function signSwapQuotePayload(
  payload: SwapQuoteTokenPayload,
  options?: { secret?: string },
): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", hmacKey(swapQuoteSecret(options?.secret)))
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

/**
 * Verifies a swap quote token's HMAC and decodes its payload. Returns null for anything
 * unsigned, tampered, or malformed - execution must treat null as a hard reject.
 */
export function verifySwapQuoteToken(
  token: string,
  options?: { secret?: string },
): SwapQuoteTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [body, sig] = parts;
  const expectedSig = createHmac("sha256", hmacKey(swapQuoteSecret(options?.secret)))
    .update(body)
    .digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (
    typeof parsed.sellToken !== "string" ||
    typeof parsed.buyToken !== "string" ||
    typeof parsed.sellAmount !== "string" ||
    typeof parsed.buyAmount !== "string" ||
    typeof parsed.slippageBps !== "number" ||
    typeof parsed.exp !== "number"
  ) {
    return null;
  }
  return {
    v: typeof parsed.v === "number" ? parsed.v : 1,
    sellToken: parsed.sellToken,
    buyToken: parsed.buyToken,
    sellAmount: parsed.sellAmount,
    buyAmount: parsed.buyAmount,
    slippageBps: parsed.slippageBps,
    exp: parsed.exp,
    ...(typeof parsed.provider === "string" ? { provider: parsed.provider } : {}),
  };
}
