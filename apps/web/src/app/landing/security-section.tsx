"use client";

import Image from "next/image";
import { useState } from "react";
import { Fingerprint, Lock, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { Reveal } from "@/components/reveal";
import { cn } from "@/lib/utils";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function ToggleSwitch({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200",
        checked ? "bg-[#22c55e]" : "bg-white/20",
        FOCUS,
      )}
    >
      <span
        className={cn(
          "block size-5 rounded-full bg-white shadow-xs transition-transform duration-200",
          checked ? "translate-x-5" : "translate-x-0",
        )}
      />
    </button>
  );
}

const PILLARS = [
  {
    icon: Fingerprint,
    title: "Signed by you",
    body: "Every outbound payment requires a fresh passkey assertion or 6-digit PIN. Sessions alone can never move funds.",
  },
  {
    icon: Lock,
    title: "Fail-closed App Lock",
    body: "Server-verified across web, Telegram, and the Chrome Extension. When locked, live reads and actions stop immediately.",
  },
  {
    icon: ShieldCheck,
    title: "Smart wallets on Base",
    body: "Coinbase CDP smart accounts with no exposed seed phrases, guarded by strict Fetch Metadata CSRF checks.",
  },
] as const;

export function SecuritySection() {
  const [appLock, setAppLock] = useState(true);
  const [passkeyPin, setPasskeyPin] = useState(true);
  const [dailyLimit, setDailyLimit] = useState(true);
  const activeCount = Number(appLock) + Number(passkeyPin) + Number(dailyLimit);

  return (
    <div className="grid items-center gap-10 lg:grid-cols-[1.04fr_1fr] lg:gap-16">
      <Reveal className="relative overflow-hidden rounded-[28px] p-3 sm:p-9 lg:p-10">
        <Image
          src="/landing/security-backdrop.png"
          alt=""
          fill
          unoptimized
          className="object-cover select-none"
          aria-hidden="true"
        />

        <div className="relative mx-auto w-full max-w-[380px] rounded-[24px] border border-white/12 bg-[#141518]/92 p-4 text-white shadow-[0_24px_60px_-12px_rgba(0,0,0,0.48)] backdrop-blur-xl sm:p-5">
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0">
              <p className="text-[14.5px] font-semibold tracking-tight text-white sm:text-[15px]">Fazer security</p>
              <p className="mt-0.5 text-[11.5px] text-white/55 sm:text-[12px]">Required before money moves</p>
            </div>
            <span className="shrink-0 rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[10.5px] font-medium whitespace-nowrap text-white/80 sm:text-[11px]">
              {activeCount} of 3 active
            </span>
          </div>

          <div className="mt-4 rounded-[18px] border border-white/[0.07] bg-white/[0.04] p-3 sm:mt-5 sm:p-3.5">
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-white/45">Wallet guard</p>
            <div className="mt-2.5 flex items-center justify-between gap-2.5 sm:mt-3 sm:gap-3">
              <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[0.06] text-white/85 sm:size-9">
                  <Lock className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] font-medium text-white sm:text-[13px]">App Lock</p>
                  <p className="truncate text-[11px] text-white/50 sm:text-[11.5px]">Server-verified lock</p>
                </div>
              </div>
              <ToggleSwitch checked={appLock} onChange={() => setAppLock((v) => !v)} label="Toggle App Lock" />
            </div>
          </div>

          <div className="mt-3 rounded-[18px] border border-white/[0.07] bg-white/[0.04] p-3 sm:p-3.5">
            <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-white/45">Spend rules</p>
            <div className="mt-2.5 divide-y divide-white/[0.07] sm:mt-3">
              <div className="flex items-center justify-between gap-2.5 pb-3 sm:gap-3">
                <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[0.06] text-white/85 sm:size-9">
                    <Fingerprint className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[12.5px] font-medium text-white sm:text-[13px]">Passkey & PIN</p>
                    <p className="truncate text-[11px] text-white/50 sm:text-[11.5px]">Every outbound send</p>
                  </div>
                </div>
                <ToggleSwitch checked={passkeyPin} onChange={() => setPasskeyPin((v) => !v)} label="Toggle Passkey and PIN" />
              </div>

              <div className="flex items-center justify-between gap-2.5 py-3 sm:gap-3">
                <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[0.06] text-white/85 sm:size-9">
                    <SlidersHorizontal className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[12.5px] font-medium text-white sm:text-[13px]">Daily limit</p>
                    <p className="truncate text-[11px] text-white/50 sm:text-[11.5px]">Step-up above limit</p>
                  </div>
                </div>
                <ToggleSwitch checked={dailyLimit} onChange={() => setDailyLimit((v) => !v)} label="Toggle daily spend limit" />
              </div>

              <div className="flex items-center justify-between gap-2.5 pt-3 sm:gap-3">
                <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[0.06] text-white/60 sm:size-9">
                    <ShieldCheck className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[12.5px] font-medium text-white/85 sm:text-[13px]">Security rules</p>
                    <p className="truncate text-[11px] text-white/45 sm:text-[11.5px]">Passkey-only edits</p>
                  </div>
                </div>
                <span className="grid size-7 shrink-0 place-items-center rounded-full border border-white/10 bg-white/[0.06] text-white/55" aria-label="Locked">
                  <Lock className="size-3.5" aria-hidden="true" />
                </span>
              </div>
            </div>
          </div>
        </div>
      </Reveal>

      <Reveal delay={0.08} className="min-w-0">
        <h2 id="security-title" className="font-semibold tracking-[-0.045em] leading-[1.04] text-foreground text-balance text-[clamp(34px,4.6vw,52px)]">
          Safe at every step.
        </h2>
        <p className="mt-4 max-w-lg text-[16px] leading-[1.55] text-muted-foreground">
          Your money stays behind server-enforced rules only you control. Here is how Fazer keeps every dollar safe.
        </p>

        <div className="mt-9 divide-y divide-border/70 border-t border-border/70">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <div key={pillar.title} className="flex items-start gap-4 py-6">
                <span className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-full border border-border bg-card text-foreground">
                  <Icon className="size-[18px] stroke-[1.75]" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-foreground">{pillar.title}</h3>
                  <p className="mt-1 text-[14.5px] leading-[1.6] text-muted-foreground">{pillar.body}</p>
                </div>
              </div>
            );
          })}
        </div>
      </Reveal>
    </div>
  );
}
