/**
 * Fazer's signature overlapping card-deck styling, shared across Home token rows, Activity,
 * Vault Activity, Notifications, and Asset Detail Transaction History so every list reads as
 * one cohesive product.
 */
// `relative` is load-bearing: without it siblings share one stacking context and the previous
// card's bottom border paints through the next card's top edge.
export const STACKED_CARD_CLASS =
  "relative rounded-[24px] bg-card border border-border shadow-[0_-5px_16px_rgba(13,16,23,0.07),0_1px_4px_rgba(13,16,23,0.05)] dark:shadow-[0_-5px_16px_rgba(0,0,0,0.4),0_1px_4px_rgba(0,0,0,0.3)] transition-all";

export const STACKED_CARD_OVERLAP = "-mt-3";
