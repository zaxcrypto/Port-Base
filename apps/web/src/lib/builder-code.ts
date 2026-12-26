import type { Hex } from "viem";

/**
 * Base Builder Code attribution (ERC-8021). Every Fazer-originated Base mainnet transaction appends
 * this data suffix so Base can attribute the volume to Fazer: the ASCII code, a 1-byte codes length,
 * the schema id byte (0x00), and the 16-byte ERC-8021 marker. Contracts ignore trailing calldata;
 * indexers read it. Applied at the two send funnels: `sendCdpSponsoredCalls` (cdp.ts) via the SDK's
 * `dataSuffix`, and `executeEvmRelayerTx` (relayer-engine.ts) via calldata concat on Base mainnet.
 */

export const BASE_BUILDER_CODE = "bc_ypl0l017";

/** The ERC-8021 schema-0 marker every attributed transaction ends with. */
const ERC8021_MARKER = "80218021802180218021802180218021";

/**
 * Builds the ERC-8021 suffix for one builder code: hex(ascii(code)) + length byte + schema id 0x00
 * + marker. Codes are 1-255 printable ASCII characters; anything else throws.
 */
export function builderCodeDataSuffix(code: string): Hex {
  if (!/^[\x20-\x7e]{1,255}$/.test(code)) {
    throw new Error("builder code must be 1-255 printable ASCII characters");
  }
  const bytes = Array.from(code, (ch) => ch.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  const length = code.length.toString(16).padStart(2, "0");
  return `0x${bytes}${length}00${ERC8021_MARKER}` as Hex;
}

/** The suffix every Fazer Base mainnet transaction carries. */
export const BASE_BUILDER_CODE_SUFFIX = builderCodeDataSuffix(BASE_BUILDER_CODE);

/** Optional kill switch: BASE_BUILDER_CODE_DISABLED=1 stops appending the suffix. Fails open. */
export function builderCodeDisabled(): boolean {
  return process.env.BASE_BUILDER_CODE_DISABLED === "1";
}

/** The suffix to hand to `sendUserOperation`'s `dataSuffix`; undefined when disabled. */
export function baseBuilderCodeSuffix(): Hex | undefined {
  return builderCodeDisabled() ? undefined : BASE_BUILDER_CODE_SUFFIX;
}

/**
 * Appends the builder suffix to calldata for a Base mainnet transaction. Idempotent: data already
 * ending with the ERC-8021 marker, empty calldata (`0x`), and disabled attribution return unchanged.
 */
export function withBuilderCode(data: Hex): Hex {
  if (data.length <= 2) return data;
  if (data.toLowerCase().endsWith(ERC8021_MARKER)) return data;
  if (builderCodeDisabled()) return data;
  return `${data}${BASE_BUILDER_CODE_SUFFIX.slice(2)}` as Hex;
}

export function relayerCalldata(params: {chainId:string; data:Hex; gas?:bigint}, mode:"mainnet"|"testnet") {
  const attribute = params.chainId === "base" && mode === "mainnet";
  const data = attribute ? withBuilderCode(params.data) : params.data;
  const gas = params.gas && attribute && data !== params.data ? params.gas + 3_000n : params.gas;
  return {data,gas};
}
