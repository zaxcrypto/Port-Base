/**
 * What the sender's post says, so the recipient knows the money is there and how to get it. `mention`
 * is "@jack", Discord's "<@id>", or null where the platform can't mention them (Telegram, without a username).
 */
export function claimPostText(mention: string | null, amount: string, claimUrl: string): string {
  return `${mention ? `${mention} I` : "I"} sent you ${amount} USDC on Fazer: ${claimUrl}`;
}

/**
 * X's web intent: opens X's own composer with the post filled in. The sender reviews and posts it
 * themselves; Fazer never posts on anyone's behalf.
 */
export function xPostIntentUrl(text: string): string {
  return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
}

/** Farcaster's composer, filled in the same way: the sender reviews the cast and sends it themselves. */
export function farcasterCastIntentUrl(text: string): string {
  return `https://farcaster.xyz/~/compose?text=${encodeURIComponent(text)}`;
}
