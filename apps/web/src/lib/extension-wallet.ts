export function extensionWallet(mode: "mainnet" | "testnet", wallet: { blockchain: string; balance: string; address: string }) {
  const chain = mode === "mainnet" ? "base" : "arc";
  if (chain === "base" ? wallet.blockchain !== "BASE" : !["ARC", "ARC-TESTNET"].includes(wallet.blockchain)) return null;
  const amount = Number(wallet.balance);
  if (!/^\d+(?:\.\d{1,6})?$/.test(wallet.balance) || !Number.isFinite(amount)) return null;
  return {
    address: wallet.address, blockchain: wallet.blockchain, totalUsdc: wallet.balance,
    defaultChain: chain, balancesByChain: { [chain]: amount },
  };
}
