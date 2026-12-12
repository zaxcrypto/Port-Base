"use client";

/**
 * Fire-and-forget wallet provisioning. Fires once per chain pair per tab session, errors are
 * swallowed deliberately: this only warms the path so the first burn doesn't stack cold Circle
 * calls; a failure just means the burn provisions on demand as before.
 */
// Warmed per chain, not per pair: re-selecting the same chain in a different pair used to fire
// another provisioning POST for work already in flight, and the overlapping provisioning is
// exactly what contended with the fee quote's own wallet reads.
const firedChains = new Set<string>();

export function prewarmBridgeWallets(sourceChainId?: string | null, destChainId?: string | null): void {
  const chains = [...new Set([sourceChainId, destChainId].filter((c): c is string => Boolean(c)))].filter(
    (c) => !firedChains.has(c),
  );
  if (chains.length === 0) return;
  for (const c of chains) firedChains.add(c);
  void fetch("/api/wallets/prewarm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chains }),
    keepalive: true,
  }).catch(() => {});
}
