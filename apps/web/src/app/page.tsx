import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { HeroBackdrop } from "@/components/hero-backdrop";
import { Reveal } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { hasSessionCookie } from "@/lib/landing-entry";
import { requireAuthSessionAllowUnverifiedMfa } from "@/lib/session";
import { Hero } from "./hero";
import { CapabilityCards } from "./landing/capability-cards";
import { LandingEligibilityShell } from "./landing/eligibility-flow";
import { SecuritySection } from "./landing/security-section";
import { TmaGate } from "./tma-gate";
import { LandingThemePin } from "./landing/theme-pin";

/** The session check runs before the page, so the route blocks on the request instead of prerendering. */
export const instant = false;

const QUESTIONS = [
  {
    q: "Is Fazer live on Base Mainnet?",
    a: "Yes. Fazer runs on Base Mainnet with native USDC, tokenized stocks, instant swaps, encrypted chat, and curated Morpho yield vaults.",
  },
  {
    q: "How do @handle payments work?",
    a: "Pick a recipient and approve with your Passkey or PIN. If they are new, they claim with that exact account, or it refunds to you after 1 to 30 days.",
  },
  {
    q: "What does Fazer charge?",
    a: "0.05% platform fee on Base Mainnet sends, with gas-abstracted smart accounts and live market quotes on swaps.",
  },
  {
    q: "Where can I use Fazer?",
    a: "On fazer.pro, inside Telegram via @Usefazer_Bot, and from the Chrome Extension Popup and Side Panel.",
  },
  {
    q: "Who holds the keys?",
    a: "Mainnet wallets run on Coinbase CDP smart accounts, so there is no seed phrase to expose. Fazer enforces its own Passkey, PIN, and 2FA layer on top.",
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
        <LandingThemePin />
        <HeroBackdrop />
        <SiteHeader />

        <main>
          <Hero />

          <section id="features" aria-labelledby="features-title" className={`${SECTION} max-w-6xl py-24 lg:py-32`}>
            <Reveal className="mx-auto max-w-2xl text-center">
              <p className={EYEBROW}>Capabilities</p>
              <h2 id="features-title" className={`${SECTION_HEADING} mt-4 text-[clamp(34px,5.4vw,60px)]`}>
                Built for everyday use.
              </h2>
            </Reveal>
            <CapabilityCards />
          </section>

          <section id="security" aria-labelledby="security-title" className={`${SECTION} max-w-6xl py-24 lg:py-32`}>
            <SecuritySection />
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
        <LandingEligibilityShell />
      </div>
    </TmaGate>
  );
}
