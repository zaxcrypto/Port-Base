/**
 * The send-route amount rule shared by /api/send/crypto, /api/send/fazer and /api/send/quote:
 * USDC keeps its historical 6-decimal cap, while native ETH (18) and B20 tokenized stocks (8)
 * need more room. Per-asset precision is then enforced exactly by `parseAssetUnits` in
 * `executeBaseAssetSend`, so over-precision is a clean 400 - never silent rounding.
 */
export function sendAmountOk(amount: string, token?: string): boolean {
  const effective = (token ?? "USDC").trim().toUpperCase() || "USDC";
  if (!/^\d+(\.\d{1,18})?$/.test(amount)) return false;
  return effective !== "USDC" || /^\d+(\.\d{1,6})?$/.test(amount);
}
