import { TOKEN_ICON_DATA_URIS } from "@/lib/token-icons";
import { bareTickerOf } from "@/lib/tokenized-stock-catalog";

export interface TokenMetadata {
  symbol: string;
  name: string;
  decimals: number;
  logo: string;
  chain?: string;
  isCollateral?: boolean;
}

export const TOKEN_REGISTRY: Record<string, TokenMetadata> = {
  ETH: {
    symbol: "ETH",
    name: "Ethereum",
    decimals: 18,
    logo: TOKEN_ICON_DATA_URIS.ETH,
    chain: "Base",
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    logo: "/brand/usdc-token.svg",
    chain: "Arc",
    isCollateral: true,
  },
  cirBTC: {
    symbol: "cirBTC",
    name: "Circle Wrapped BTC",
    decimals: 8,
    logo: "/brand/tokens/cirbtc.svg",
    chain: "Arc",
    isCollateral: true,
  },
  syrupUSDC: {
    symbol: "syrupUSDC",
    name: "Syrup USDC",
    decimals: 6,
    logo: "/brand/tokens/syrupusdc.svg",
    chain: "Arc",
    isCollateral: true,
  },
  WETH: {
    symbol: "WETH",
    name: "Wrapped Ether",
    decimals: 18,
    logo: "/brand/tokens/weth.svg",
    chain: "Arc",
    isCollateral: true,
  },
  sUSDai: {
    symbol: "sUSDai",
    name: "Savings USDai",
    decimals: 18,
    logo: "/brand/tokens/susdai.svg",
    chain: "Arc",
    isCollateral: true,
  },
  PST: {
    symbol: "PST",
    name: "PST Token",
    decimals: 18,
    logo: "/brand/tokens/pst.svg",
    chain: "Arc",
    isCollateral: true,
  },
  MORPHO: {
    symbol: "MORPHO",
    name: "Morpho Token",
    decimals: 18,
    logo: "/brand/tokens/morpho.svg",
    chain: "Arc",
  },
  ARC: {
    symbol: "ARC",
    name: "Arc Token",
    decimals: 18,
    logo: "/brand/arc-network.svg",
    chain: "Arc",
  },
};

export function getTokenMetadata(symbol: string): TokenMetadata {
  return (
    TOKEN_REGISTRY[symbol] || {
      symbol,
      name: symbol,
      decimals: 18,
      logo: "/brand/tokens/cirbtc.svg",
      chain: "Arc",
    }
  );
}

export function getTokenLogo(symbol: string): string {
  const norm = symbol.toLowerCase();
  if (norm === "cirbtc") return "/brand/tokens/cirbtc.svg";
  if (norm === "syrupusdc") return "/brand/tokens/syrupusdc.svg";
  if (norm === "weth") return "/brand/tokens/weth.svg";
  if (norm === "susdai") return "/brand/tokens/susdai.svg";
  if (norm === "pst") return "/brand/tokens/pst.svg";
  if (norm === "morpho") return "/brand/tokens/morpho.svg";
  if (norm === "cbbtc") return "/brand/tokens/cbbtc.svg";
  if (norm === "wbtc") return "/brand/tokens/wbtc.svg";
  if (norm === "wsteth") return "/brand/tokens/wsteth.svg";
  if (norm === "tbtc") return "/brand/tokens/tbtc.svg";
  if (norm === "usde") return "/brand/tokens/usde.svg";
  if (norm === "susde") return "/brand/tokens/susde.svg";
  if (norm === "arc") return "/brand/arc-network.svg";
  if (norm === "usdc") return "/brand/usdc-token.svg";
  const upper = symbol.toUpperCase();
  const inlined = TOKEN_ICON_DATA_URIS[upper] ?? TOKEN_ICON_DATA_URIS[bareTickerOf(symbol).toUpperCase()];
  if (inlined) return inlined;
  return TOKEN_REGISTRY[symbol]?.logo || `/brand/tokens/${norm}.svg`;
}
