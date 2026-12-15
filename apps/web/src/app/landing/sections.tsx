"use client";

import Image from "next/image";
import { ArrowLeftRight, BadgeCheck, Fingerprint, Lock, ShieldCheck, Sparkles, TrendingUp, Wallet } from "lucide-react";
import { PinPad } from "@/components/pin-pad";
import { Reveal } from "@/components/reveal";
import { FazerMark3D } from "@/components/wordmark";
import { cn } from "@/lib/utils";
import { BrowserFrame, FRAME_GEOMETRY, IphoneFrame, MacBookFrame } from "./device-frames";
import { LiveScreen } from "./live-screen";
import { EYEBROW, SECTION, SECTION_HEADING } from "./styles";

const CARD = "surface relative overflow-hidden rounded-[32px]";

function SectionIntro({ eyebrow, title, body, id, center = false }: { eyebrow: string; title: string; body?: string; id: string; center?: boolean }) {
  return (
    <Reveal className={cn("max-w-2xl", center && "mx-auto text-center")}>
      <p className={EYEBROW}>{eyebrow}</p>
      <h2 id={id} className={cn(SECTION_HEADING, "mt-4 text-[clamp(36px,5vw,60px)] leading-[1.04]")}>
        {title}
      </h2>
      {body ? <p className={cn("mt-4 max-w-lg text-[16.5px] leading-relaxed text-muted-foreground sm:text-[18px]", center && "mx-auto")}>{body}</p> : null}
    </Reveal>
  );
}

/** The full desktop wallet on a MacBook, playing live. */
export function EverywhereSection() {
  const { logical } = FRAME_GEOMETRY.macbook;
  return (
    <section id="surfaces" aria-labelledby="surfaces-title" className={cn(SECTION, "max-w-6xl py-24 lg:py-32")}>
      <SectionIntro id="surfaces-title" eyebrow="Every surface" title="One wallet, everywhere you are." body="Web, Chrome and Telegram. Same balance, same security." />
      <Reveal delay={0.06} className="mt-14 lg:mt-20">
        <MacBookFrame testId="macbook-mockup">
          <div style={{ aspectRatio: `${logical.width} / ${logical.height}` }}>
            <LiveScreen scene="wallet" width={logical.width} height={logical.height} />
          </div>
        </MacBookFrame>
      </Reveal>
    </section>
  );
}

function ProfilePage() {
  return (
    <div className="mx-auto h-full max-w-[600px] border-x border-border bg-card text-foreground">
      <div className="h-[170px] bg-muted" />
      <div className="px-6">
        <div className="-mt-[52px] flex items-end justify-between">
          <Image src="/ai-avatars/aurora-ai.svg" alt="" width={104} height={104} className="size-[104px] rounded-full border-4 border-card bg-card" />
          <div className="mb-1 flex items-center gap-2">
            <span className="relative inline-flex h-10 items-center gap-1.5 rounded-full bg-theme-btn px-5 text-[15px] font-bold text-white">
              <span aria-hidden="true" className="absolute inset-0 animate-ping rounded-full bg-theme-btn opacity-25 motion-reduce:animate-none" />
              <Image src="/brand/fazer-icon-3d.svg?v=2" alt="" width={18} height={18} className="relative size-[18px] rounded-[5px]" />
              <span className="relative">Pay</span>
            </span>
            <span className="inline-flex h-10 items-center rounded-full border border-border px-5 text-[15px] font-bold text-foreground">Following</span>
          </div>
        </div>
        <p className="mt-4 flex items-center gap-1 text-[22px] font-extrabold tracking-tight">
          Maya Chen <BadgeCheck className="size-5 fill-[#315cff] text-white" aria-hidden="true" />
        </p>
        <p className="text-[15px] text-muted-foreground">@maya_design</p>
        <p className="mt-3 text-[16px]">Product designer. Making money feel human.</p>
        <div className="mt-8 space-y-6">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2.5 border-t fazer-hairline pt-5">
              <div className="h-3.5 w-3/4 rounded-full bg-muted" />
              <div className="h-3.5 w-1/2 rounded-full bg-muted" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function PhoneCard({ scene, title, body, testId }: { scene: "bridge" | "claim"; title: string; body: string; testId: string }) {
  const { logical } = FRAME_GEOMETRY.iphone;
  return (
    <Reveal className={cn(CARD, "flex h-[560px] flex-col sm:h-[600px]")}>
      <div className="px-7 pt-7 sm:px-8 sm:pt-8">
        <h3 className="text-[22px] font-medium tracking-[-0.03em] text-foreground sm:text-[24px]">{title}</h3>
        <p className="mt-1.5 text-[15px] text-muted-foreground">{body}</p>
      </div>
      <div className="relative mt-8 flex flex-1 justify-center overflow-hidden">
        <IphoneFrame testId={testId} width={290} className="absolute top-0">
          <LiveScreen scene={scene} width={logical.width} height={logical.height} />
        </IphoneFrame>
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-card to-transparent" />
      </div>
    </Reveal>
  );
}

const CAPABILITIES = [
  { icon: Sparkles, title: "Sponsored gas", body: "50 free Arc transfers a day." },
  { icon: ArrowLeftRight, title: "CCTP V2", body: "Native USDC, 1:1 across chains." },
  { icon: TrendingUp, title: "Morpho yield", body: "Curated USDC vaults." },
  { icon: Wallet, title: "No seed phrase", body: "Coinbase CDP smart accounts on mainnet, Fazer security." },
] as const;

/** Versine-style bento of live product flows. */
export function FlowsSection() {
  const panel = FRAME_GEOMETRY.browser;
  return (
    <section id="features" aria-labelledby="features-title" className={cn(SECTION, "max-w-6xl py-24 lg:py-32")}>
      <SectionIntro id="features-title" eyebrow="Features" title="Everything money needs to move." body="Send, bridge and claim. Watch each one run, exactly as it does in Fazer." />

      <div className="mt-14 grid gap-4 lg:mt-20 lg:grid-cols-3">
        <Reveal className={cn(CARD, "lg:col-span-2")}>
          <div className="px-7 pt-7 sm:px-8 sm:pt-8">
            <h3 className="text-[22px] font-medium tracking-[-0.03em] text-foreground sm:text-[24px]">Pay from any profile</h3>
            <p className="mt-1.5 text-[15px] text-muted-foreground">A Pay button beside Follow, approved in the Side Panel.</p>
          </div>
          <div className="mt-8 hidden px-6 pb-6 sm:block">
            <BrowserFrame
              testId="extension-mockup"
              page={<ProfilePage />}
              panel={<LiveScreen scene="panel" width={panel.sidePanelWidth} height={panel.logical.height - panel.chromeHeight} />}
            />
          </div>
          {/* Phones: the Side Panel alone, at a size that stays readable. */}
          <div className="mt-8 px-4 pb-4 sm:hidden">
            <div
              data-testid="extension-panel-mobile"
              className="mx-auto w-full max-w-[340px] overflow-hidden rounded-[22px] border border-border bg-card shadow-[0_24px_60px_-24px_rgba(13,16,23,0.25)] dark:shadow-[0_24px_60px_-24px_rgba(0,0,0,0.7)]"
              style={{ aspectRatio: `${panel.sidePanelWidth} / 640` }}
            >
              <LiveScreen scene="panel" width={panel.sidePanelWidth} height={640} />
            </div>
          </div>
        </Reveal>

        <PhoneCard scene="bridge" testId="iphone-bridge" title="Bridge in one tap" body="Arc to Base, native USDC." />
        <PhoneCard scene="claim" testId="iphone-claim" title="Claim in seconds" body="Prove your account, get paid." />

        <Reveal className={cn(CARD, "flex flex-col p-7 sm:p-8 lg:col-span-2")}>
          <h3 className="text-[22px] font-medium tracking-[-0.03em] text-foreground sm:text-[24px]">Built for speed</h3>
          <p className="mt-1.5 text-[15px] text-muted-foreground">Settles in seconds on Arc.</p>
          <div className="mt-10 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:mt-auto">
            {CAPABILITIES.map(({ icon: Icon, title, body }) => (
              <div key={title} className="flex items-start gap-3.5 border-t fazer-hairline pt-5">
                <span className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-card text-foreground">
                  <Icon className="size-[18px]" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[16px] font-semibold tracking-[-0.01em] text-foreground">{title}</p>
                  <p className="mt-0.5 text-[14.5px] text-muted-foreground">{body}</p>
                </div>
              </div>
            ))}
          </div>
        </Reveal>
      </div>
    </section>
  );
}

const SECURITY_PILLARS = [
  { icon: Fingerprint, title: "Approved by you", body: "Passkey or 6-digit PIN on every outbound payment." },
  { icon: Lock, title: "Fail-closed App Lock", body: "Checked on the server, on every surface." },
  { icon: ShieldCheck, title: "Your account, proven", body: "Claims need the exact account the payment was sent to." },
] as const;

/** Two columns: the real PIN pad on the left, what protects every payment on the right. */
export function SecuritySection() {
  return (
    <section id="security" aria-labelledby="security-title" className={cn(SECTION, "max-w-6xl py-24 lg:py-32")}>
      <div className="grid items-center gap-12 lg:grid-cols-2 lg:gap-20">
        <Reveal className={cn(CARD, "order-2 px-6 pt-10 pb-8 sm:px-10 lg:order-1")}>
          <div aria-hidden="true" className="mx-auto max-w-sm">
            <div className="flex items-center justify-center gap-2.5 text-center">
              <FazerMark3D className="w-7" />
              <p className="text-[18px] font-semibold tracking-[-0.02em] text-foreground">Enter Your Fazer PIN</p>
            </div>
            <div className="mt-4">
              <PinPad value="4829" onChange={() => {}} keyboardActive={false} disabled />
            </div>
          </div>
        </Reveal>
        <div className="order-1 lg:order-2">
          <Reveal>
            <p className={EYEBROW}>Security</p>
            <h2 id="security-title" className={cn(SECTION_HEADING, "mt-4 text-[clamp(36px,5vw,60px)] leading-[1.04]")}>
              Safe at every step
            </h2>
            <p className="mt-4 max-w-md text-[16.5px] leading-relaxed text-muted-foreground sm:text-[18px]">Enforced on the server before a cent moves.</p>
          </Reveal>
          <div className="mt-10">
            {SECURITY_PILLARS.map(({ icon: Icon, title, body }, i) => (
              <Reveal key={title} delay={i * 0.05} className="flex items-start gap-4 border-t fazer-hairline py-5">
                <span className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-card text-foreground">
                  <Icon className="size-[18px]" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h3 className="text-[16.5px] font-semibold tracking-[-0.01em] text-foreground">{title}</h3>
                  <p className="mt-0.5 text-[14.5px] leading-relaxed text-muted-foreground">{body}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
