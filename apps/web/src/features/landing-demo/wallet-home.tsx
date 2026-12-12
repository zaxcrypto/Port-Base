"use client";

import { useLayoutEffect, useRef } from "react";
import { WalletHeroCard } from "@/app/(app)/wallet/wallet-hero-card";
import { WalletShellLayout } from "@/app/(app)/wallet/wallet-shell-layout";
import { Amount } from "@/components/amount";
import { TokenChainList } from "@/components/token-chain-list";
import { WalletTabsHeader } from "@/components/wallet-tabs-section";
import { DEMO_AVATAR, DEMO_CHAIN_BALANCES, demoTotal } from "./data";

/**
 * The wallet home from the real parts - hero card, promo banner, tabs and token rows - fed by the
 * demo balance. Like the live hero, it publishes its height as `--hero-h` for the list's spacer.
 */
export function DemoWalletHome({ arcBalance, onSend }: { arcBalance: number; onSend?: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const hero = heroRef.current;
    if (!root || !hero) return;
    const measure = () => root.style.setProperty("--hero-h", `${hero.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  return (
    <WalletShellLayout
      rootRef={rootRef}
      hero={
        <div ref={heroRef} className="pointer-events-none xl:pointer-events-auto">
          <WalletHeroCard
            avatarUrl={DEMO_AVATAR}
            balance={
              <Amount
                prefix="$"
                value={demoTotal(arcBalance)}
                maximumFractionDigits={2}
                showUnit={false}
                className="text-[54px] sm:text-[64px] font-bold text-white tracking-tight leading-none [&_.text-muted-foreground]:text-white/70"
              />
            }
            onSend={onSend}
          />
        </div>
      }
      tabs={
        <div className="flex flex-col">
          <WalletTabsHeader activeTab="tokens" />
          <div>
            <TokenChainList currentWalletBalance={arcBalance} multiChainBalances={DEMO_CHAIN_BALANCES} selectedWalletFilter="All Wallets" />
          </div>
        </div>
      }
    />
  );
}
