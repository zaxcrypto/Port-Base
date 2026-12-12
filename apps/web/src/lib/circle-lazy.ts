import type { StoredWallet, WalletProvider } from "./wallets";

/**
 * The Circle wallet provider, loaded on first real use. Routes that only read an existing wallet
 * (balance stream, extension sync) take this instead of `circleWalletProvider`, so `@/lib/circle`
 * and its Solana/viem/Circle SDK graph stay out of their cold start. Validation mirrors
 * `validateStoredWallet` in circle.ts: mainnet and CDP smart accounts need no provider call.
 */
export const lazyCircleWalletProvider: WalletProvider = {
  async findUserWallet(userId, networkMode) {
    return (await import("./circle")).circleWalletProvider.findUserWallet(userId, networkMode);
  },
  async createUserWallet(userId, idempotencyKey, networkMode) {
    return (await import("./circle")).circleWalletProvider.createUserWallet(userId, idempotencyKey, networkMode);
  },
  async validateStoredWallet(wallet: StoredWallet) {
    if (wallet.networkMode === "mainnet" || wallet.circleWalletId.startsWith("cdp:")) return;
    await (await import("./circle")).circleWalletProvider.validateStoredWallet?.(wallet);
  },
};
