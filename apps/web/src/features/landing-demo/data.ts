/** Local demo state for the landing page's live product demos. Never sent anywhere. */

export const DEMO_AVATAR = "/ai-avatars/grok-bot.svg";

export const DEMO_CHAIN_BALANCES = {
  base: { usdc: 1240.5, gas: 0 },
  arbitrum: { usdc: 612.2, gas: 0 },
  optimism: { usdc: 180, gas: 0 },
} as const;

export const DEMO_ARC_BALANCE = 6941.09;

export function demoTotal(arc: number): number {
  return arc + DEMO_CHAIN_BALANCES.base.usdc + DEMO_CHAIN_BALANCES.arbitrum.usdc + DEMO_CHAIN_BALANCES.optimism.usdc;
}

export function demoArcFromTotal(total: number): number {
  return total - DEMO_CHAIN_BALANCES.base.usdc - DEMO_CHAIN_BALANCES.arbitrum.usdc - DEMO_CHAIN_BALANCES.optimism.usdc;
}

export type DemoRecipient = {
  platform: "x" | "telegram" | "discord";
  /** The username the lookup resolves to, shown as @handle. */
  handle: string;
  /** What the sender types: the @handle on X, the numeric user ID on Telegram and Discord. */
  typed: string;
  name: string;
  avatar: string;
  amount: string;
};

/** The hero's send loop pays these in turn; the rotating headline shows the one on screen. */
export const DEMO_RECIPIENTS: readonly DemoRecipient[] = [
  { platform: "x", handle: "jessy", typed: "jessy", name: "Jessy", avatar: "/ai-avatars/aurora-ai.svg", amount: "1000" },
  { platform: "telegram", handle: "pavel", typed: "5012748390", name: "Pavel", avatar: "/ai-avatars/solis-ai.svg", amount: "5000" },
  { platform: "discord", handle: "alex", typed: "418273645102938475", name: "Alex", avatar: "/ai-avatars/zeno-bot.svg", amount: "250" },
];

export const DEMO_RECIPIENT = DEMO_RECIPIENTS[0];

export const DEMO_SEND_AMOUNT = DEMO_RECIPIENT.amount;

export const DEMO_SENDER = { handle: "ravi", avatar: "/ai-avatars/nova-ai.svg" } as const;
export const DEMO_CLAIM_AMOUNT = "40";
export const DEMO_CLAIM_HANDLE = "alex";

export const DEMO_TX_HASH = "0x7c4f9a2e81b3d6c05f1e9a7b2c8d4e6f0a1b3c5d7e9f2a4b6c8d0e2f4a6b8c1d";
export const DEMO_PAYMENT_ID = "pay_9f2c4e81b3d6";
export const DEMO_WALLET_ADDRESS = "0x3f8A9c21D7e4b5F0a6C2d9E1B4c7A0f3D8e5b21C";

export const DEMO_INCOMING = [
  { handle: "@ravi", amount: 40 },
  { handle: "@lena", amount: 18.5 },
  { handle: "@octo-dev", amount: 120 },
] as const;
