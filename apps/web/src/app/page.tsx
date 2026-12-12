import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowLeftRight, Fingerprint, Lock, Send, Sparkles, TrendingUp, Wallet } from "lucide-react";
import { HeroBackdrop } from "@/components/hero-backdrop";
import { Reveal } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { hasSessionCookie } from "@/lib/landing-entry";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { Hero } from "./hero";
import { SurfaceShowcase } from "./landing/surface-showcase";
import { TmaGate } from "./tma-gate";

/** The session check runs before the page, so the route blocks on the request instead of prerendering. */
export const instant = false;

const FEATURES = [
  { icon: Send, title: "Pay any @handle", body: "X, Telegram, Discord, GitHub, Google." },
  { icon: ArrowLeftRight, title: "CCTP bridge 1:1", body: "Native USDC across chains." },
  { icon: TrendingUp, title: "Morpho yield", body: "Curated USDC vaults." },
  { icon: Sparkles, title: "Sponsored gas", body: "50 free Arc transfers a day." },
] as const;

const SECURITY_PILLARS = [
  { icon: Lock, title: "Fail-closed App Lock", body: "Server-verified on every surface." },
  { icon: Fingerprint, title: "Passkey & 6-digit PIN", body: "Required for every outbound payment." },
  { icon: Wallet, title: "Circle EOA wallets", body: "No seed phrase to lose." },
] as const;

const QUESTIONS = [
  {
    q: "Is Fazer live with real money?",
    a: "Not yet. Fazer runs on Arc Testnet and other testnets, so test USDC has no real value.",
  },
  {
    q: "How do @handle payments work?",
    a: "Pick a recipient and approve with your Passkey or PIN. If they are new, they claim with that exact account, or it refunds to you after 1 to 30 days.",
  },
  {
    q: "What does Fazer charge?",
    a: "0% platform fee, with gas sponsored for up to 50 Arc transfers a day. Bridging uses Circle CCTP for 1:1 native USDC.",
  },
  {
    q: "Where can I use Fazer?",
    a: "On fazer.pro, inside Telegram via @Usefazer_Bot, and from the Chrome Extension Popup and Side Panel.",
  },
  {
    q: "Who holds the keys?",
    a: "Wallets run on Circle infrastructure, so there is no seed phrase to expose. Fazer adds its own Passkey, PIN, and 2FA layer on top.",
  },
] as const;

const SECTION_HEADING = "font-semibold tracking-[-0.045em] leading-[1.02] text-foreground text-balance";
const EYEBROW = "text-[12.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground";
const SECTION = "mx-auto px-5 sm:px-6 scroll-mt-[calc(var(--landing-nav-h)+16px)]";

export default async function Home() {
  await connection();
  const cookieStore = await cookies();
  if (hasSessionCookie((name) => cookieStore.get(name)?.value)) {
    const live = await requireAuthSessionAllowUnverifiedMfa();
    if (!(live instanceof Response)) redirect("/wallet");
  }

  return (
    <TmaGate>
      <div className="relative isolate overflow-x-clip">
        <HeroBackdrop />
        <SiteHeader />

        <main>
          <Hero />

          <section id="surfaces" aria-labelledby="surfaces-title" className={`${SECTION} max-w-6xl py-24 lg:py-36`}>
            <Reveal className="mx-auto max-w-2xl text-center">
              <p className={EYEBROW}>Every surface</p>
              <h2 id="surfaces-title" className={`${SECTION_HEADING} mt-4 text-[clamp(34px,5.4vw,60px)]`}>
                Everywhere you are.
              </h2>
            </Reveal>
            <Reveal delay={0.06} className="mt-12 lg:mt-16">
              <SurfaceShowcase />
            </Reveal>
          </section>

          <section id="features" aria-labelledby="features-title" className={`${SECTION} max-w-6xl py-24 lg:py-32`}>
            <Reveal className="mx-auto max-w-2xl text-center">
              <p className={EYEBROW}>Capabilities</p>
              <h2 id="features-title" className={`${SECTION_HEADING} mt-4 text-[clamp(34px,5.4vw,60px)]`}>
                Built for speed.
              </h2>
            </Reveal>
            <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {FEATURES.map((f, i) => {
                const Icon = f.icon;
                return (
                  <Reveal key={f.title} delay={i * 0.05} className="surface rounded-[28px] p-7">
                    <span className="grid size-11 place-items-center rounded-2xl border border-border bg-muted/60 text-foreground">
                      <Icon className="size-5" aria-hidden="true" />
                    </span>
                    <h3 className="mt-10 text-[19px] font-semibold tracking-[-0.025em] text-foreground">{f.title}</h3>
                    <p className="mt-1.5 text-[14.5px] text-muted-foreground">{f.body}</p>
                  </Reveal>
                );
              })}
            </div>
          </section>

          <section id="security" aria-labelledby="security-title" className={`${SECTION} max-w-6xl py-24 lg:py-32`}>
            <div className="surface rounded-[32px] px-7 py-14 sm:px-12 lg:px-16 lg:py-20">
              <Reveal className="mx-auto max-w-2xl text-center">
                <p className={EYEBROW}>Security</p>
                <h2 id="security-title" className={`${SECTION_HEADING} mt-4 text-[clamp(32px,5vw,56px)]`}>
                  Safe at every step.
                </h2>
                <p className="mt-4 text-[16.5px] text-muted-foreground">Enforced on the server before a cent moves.</p>
              </Reveal>
              <div className="mt-14 grid gap-4 md:grid-cols-3">
                {SECURITY_PILLARS.map((pillar, i) => {
                  const Icon = pillar.icon;
                  return (
                    <Reveal key={pillar.title} delay={i * 0.06} className="rounded-[24px] border border-border/80 bg-muted/40 p-7 text-center">
                      <span className="mx-auto grid size-12 place-items-center rounded-2xl border border-border bg-card text-foreground">
                        <Icon className="size-5" aria-hidden="true" />
                      </span>
                      <h3 className="mt-6 text-[18px] font-semibold tracking-[-0.02em] text-foreground">{pillar.title}</h3>
                      <p className="mt-1.5 text-[14.5px] text-muted-foreground">{pillar.body}</p>
                    </Reveal>
                  );
                })}
              </div>
            </div>
          </section>

          <section id="faq" aria-labelledby="faq-title" className={`${SECTION} max-w-3xl py-24 lg:py-32`}>
            <Reveal className="text-center">
              <p className={EYEBROW}>FAQ</p>
              <h2 id="faq-title" className={`${SECTION_HEADING} mt-4 text-[clamp(32px,5vw,52px)]`}>
                Questions, answered.
              </h2>
            </Reveal>
            <Reveal delay={0.05} className="surface mt-12 rounded-[28px] px-6 sm:px-8">
              <Accordion type="single" collapsible defaultValue="q-0">
                {QUESTIONS.map((item, i) => (
                  <AccordionItem key={item.q} value={`q-${i}`}>
                    <AccordionTrigger className="text-left text-[15.5px] font-semibold">{item.q}</AccordionTrigger>
                    <AccordionContent className="text-[14.5px] leading-relaxed text-muted-foreground">{item.a}</AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
            </Reveal>
            <p className="mt-6 text-center text-[14px] text-muted-foreground">
              Full details in the{" "}
              <Link href="/terms" prefetch={false} className="font-medium text-foreground underline underline-offset-4">
                terms of use
              </Link>
              .
            </p>
          </section>

        </main>

        <SiteFooter />
      </div>
    </TmaGate>
  );
}
