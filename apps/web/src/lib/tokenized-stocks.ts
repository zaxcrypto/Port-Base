export interface TokenizedStockAsset {
  /** Canonical B20 ticker (e.g. `NFLXc`) - the identity key across every surface. */
  symbol: string;
  /** Bare ticker without the trailing c (`NFLX`) - the friendly display form. */
  bareSymbol: string;
  apiSymbol: string;
  name: string;
  contractAddress: string | null;
  icon: string;
  remoteIconUrl: string | null;
  decimals: number;
  multiplier: number;
  navPrice: number | null;
  price: number;
  priceUpdatedAt: string | null;
  balance: number;
  usdValue: number;
  live: boolean;
  tier: 1 | 2 | 3;
  totalSupply: number;
  zeroSupply: boolean;
  pausedFeatures: number[];
  transferPaused: boolean;
}

export interface TokenizedStocksResponse {
  stocks: TokenizedStockAsset[];
  totalUsdValue: number;
  asOf: string;
}

export interface TokenizedStockSeed {
  symbol: string;
  apiSymbol: string;
  name: string;
  contractAddress: string | null;
  icon: string;
  remoteIconUrl: string | null;
  multiplier: number;
  fallbackPrice: number;
  decimals: number;
}

export const TOKENIZED_STOCK_SEEDS: TokenizedStockSeed[] = [
  { symbol: "NFLX", apiSymbol: "NFLXc", name: "Netflix Inc", contractAddress: "0xb20000000000000000000058B8c947e44011dFE6", icon: "/tokens/nflx.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/a05b651716324c9658fa72b80f6a0c75345326792d50b047eee01d3b631e16a5.png", multiplier: 1, fallbackPrice: 108.42, decimals: 8 },
  { symbol: "META", apiSymbol: "METAc", name: "Meta Platforms Inc.", contractAddress: "0xb2000000000000000000008bC8786B856E61707C", icon: "/tokens/meta.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/1cedbfb3caee9498470945ff5041715b8c90921d904b3567a43bc4df82069e66.png", multiplier: 1.0003137922895982, fallbackPrice: 647.55, decimals: 8 },
  { symbol: "COIN", apiSymbol: "COINc", name: "Coinbase Global, Inc.", contractAddress: null, icon: "/tokens/coin.svg", remoteIconUrl: null, multiplier: 1, fallbackPrice: 254.8, decimals: 8 },
  { symbol: "AMZN", apiSymbol: "AMZNc", name: "Amazon.com Inc.", contractAddress: "0xb200000000000000000000d9192b6B456483C2E8", icon: "/tokens/amzn.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/06d3c2cac2c89e3a8bc4b2fe40ff259f104b55244321dea400e44b22f215896b.png", multiplier: 1, fallbackPrice: 262.4, decimals: 8 },
  { symbol: "NVDA", apiSymbol: "NVDAc", name: "NVIDIA Corporation", contractAddress: "0xb20000000000000000000078ee7ce2fE4908108C", icon: "/tokens/nvda.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/1fee9b7a44e800d438dd9d96c3283e05784c925c2c871a48ff735950740b551a.png", multiplier: 1.0005379395763694, fallbackPrice: 152.24, decimals: 8 },
  { symbol: "AAPL", apiSymbol: "AAPLc", name: "Apple Inc.", contractAddress: "0xb200000000000000000000C2e324d24d7eEcd1fb", icon: "/tokens/aapl.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/873819f4b14efe44b94abecbc8e8864d2998163abd0ca55b449ee6eb07d0d94c.png", multiplier: 1.0005003893019802, fallbackPrice: 352.26, decimals: 8 },
  { symbol: "MCD", apiSymbol: "MCDc", name: "McDonald's Corporation", contractAddress: "0xb200000000000000000000d2f4cf2f7DEBB244BB", icon: "/tokens/mcd.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/8b9c9a9bb83fc0c94cbbb3a0233887c55a816333f21dfed4688559666bca905c.png", multiplier: 1, fallbackPrice: 309.65, decimals: 8 },
  { symbol: "MSFT", apiSymbol: "MSFTc", name: "Microsoft Corporation", contractAddress: "0xB200000000000000000000Ab99cFa739E253872B", icon: "/tokens/msft.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/e90930ade985016f48816c6bd9fd1e8274b28507f4833881b3a16c77c2a3e2e7.png", multiplier: 1, fallbackPrice: 472.9, decimals: 8 },
  { symbol: "TSLA", apiSymbol: "TSLAc", name: "Tesla Inc.", contractAddress: "0xb2000000000000000000001e800a7f5189430cD0", icon: "/tokens/tsla.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/a3b67028295d0e9fa3182c867b8a9afed5ebcbd8c012de3a46e160ae5e490980.png", multiplier: 1, fallbackPrice: 426.56, decimals: 8 },
  { symbol: "SPACEX", apiSymbol: "SPCXc", name: "Space Exploration Technologies Corp.", contractAddress: "0xb2000000000000000000007b9fcbd005511aCBd5", icon: "/tokens/spacex.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/79fa65beabbe27c7b84a38b8f67a492793a0c203a5312c8feddc23e4b7c66b79.png", multiplier: 1, fallbackPrice: 140.35, decimals: 8 },
  { symbol: "GOOGL", apiSymbol: "GOOGLc", name: "Alphabet Inc.", contractAddress: "0xb2000000000000000000002D0BA3164cc74f58B7", icon: "/tokens/googl.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/0e80e31df40f7c42b49a3c7f6d23c6351625d73f235aeb69006ddee9221702b0.png", multiplier: 1.0003771186767842, fallbackPrice: 291.61, decimals: 8 },
  { symbol: "CRCL", apiSymbol: "CRCLc", name: "Circle Internet Group Inc.", contractAddress: "0xB20000000000000000000019f6E7C675b73C2e4D", icon: "/tokens/crcl.png", remoteIconUrl: "https://metadata.coinbase.com/equity_icons/f217835f2637739f460cc9335a59ec96011c1b9510a40cee3243aeef50eb7a45.png", multiplier: 1, fallbackPrice: 50.3, decimals: 8 },
  { symbol: "SNDK", apiSymbol: "SNDKc", name: "Sandisk Corporation", contractAddress: "0xb200000000000000000000397293Cb8cda9a10c5", icon: "/tokens/sndk.svg", remoteIconUrl: "https://storage.googleapis.com/jumper-strapi-media-prod/uploads/sndk_a77625509b/sndk_a77625509b.svg", multiplier: 1, fallbackPrice: 690.91, decimals: 8 },
];

export const TOKENIZED_STOCK_SYMBOLS = TOKENIZED_STOCK_SEEDS.map((stock) => stock.symbol);

export function tokenizedStockSeed(symbol: string): TokenizedStockSeed | null {
  const clean = symbol.trim().toUpperCase();
  return TOKENIZED_STOCK_SEEDS.find((stock) => stock.symbol === clean || stock.apiSymbol.toUpperCase() === clean) ?? null;
}

export const TOKENIZED_STOCKS_CHANGED_EVENT = "fazer:tokenized-stocks-changed";

/** Expands `1.23e-7` style exponential notation into plain decimal digits. */
function expandExponentialDigits(str: string): string {
  if (!/[eE]/.test(str)) return str;
  const [mantissa, expStr] = str.toLowerCase().split("e");
  const exponent = parseInt(expStr, 10);
  const negative = mantissa.startsWith("-");
  const unsigned = negative ? mantissa.slice(1) : mantissa;
  const pointIndex = unsigned.indexOf(".");
  const digits = unsigned.replace(".", "");
  const intDigits = pointIndex === -1 ? digits.length : pointIndex;
  const newPoint = intDigits + exponent;
  const sign = negative ? "-" : "";
  if (newPoint <= 0) return `${sign}0.${"0".repeat(-newPoint)}${digits}`;
  if (newPoint >= digits.length) return `${sign}${digits}${"0".repeat(newPoint - digits.length)}`;
  return `${sign}${digits.slice(0, newPoint)}.${digits.slice(newPoint)}`;
}

/**
 * Display formatter for fractional token balances (8-decimal stocks, ETH, dust USDC).
 * Never scientific notation (`6.3e-7` renders `0.00000063`), never rounds the display
 * above the true balance: the exact decimal digits of the value's shortest round-trip
 * representation are floored at 8 decimals, and dust below one base unit renders as `0`.
 */
export function formatStockAmount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  const decimal = expandExponentialDigits(value.toString());
  const [intPart, fracPart = ""] = decimal.split(".");
  const fracTrimmed = fracPart.slice(0, 8).replace(/0+$/, "");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fracTrimmed ? `${grouped}.${fracTrimmed}` : grouped;
}
