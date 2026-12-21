import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { LegalToc } from "@/components/legal/legal-toc";
import { Wordmark } from "@/components/wordmark";
import { LEGAL_PARTY } from "@/content/legal/meta";
import { CopyAddress } from "./copy-address";

export const metadata: Metadata = {
  title: "Technical Documentation | Fazer",
  description:
    "Architecture, verified Base Mainnet smart contracts, security controls, and public disclosures for Fazer (fazer.pro).",
  alternates: { canonical: "/docs" },
  robots: { index: true, follow: true },
};

const REPO_URL = "https://github.com/zaxcrypto/Fazer-Base-Pc";
const SECURITY_MD_URL = "https://github.com/zaxcrypto/Fazer-Base-Pc/blob/main/docs/SECURITY.md";

const TOC_ITEMS = [
  { id: "overview", label: "Overview & Architecture" },
  { id: "platform-map", label: "Platform Map" },
  { id: "contracts", label: "Verified Smart Contracts" },
  { id: "security", label: "Security & Verification" },
  { id: "disclosures", label: "Legal, Risk & Disclosures" },
] as const;

const SIDEBAR_GROUPS = [
  {
    title: "DOCUMENTATION",
    links: [
      { href: "#overview", label: "Overview & Architecture", anchor: true },
      { href: "#platform-map", label: "Platform Map", anchor: true },
      { href: "#contracts", label: "Verified Smart Contracts", anchor: true },
      { href: "#security", label: "Security & Verification", anchor: true },
      { href: "#disclosures", label: "Legal, Risk & Disclosures", anchor: true },
    ],
  },
  {
    title: "POLICIES",
    links: [
      { href: "/privacy", label: "Privacy Policy", anchor: false },
      { href: "/terms", label: "Terms of Service", anchor: false },
      { href: "/risk-disclosure", label: "Risk Disclosure", anchor: false },
      { href: "/security", label: "Security Model", anchor: false },
    ],
  },
] as const;

const PLATFORM_MAP = [
  {
    area: "Smart Wallet & Portfolio",
    stack: "Coinbase CDP Smart Accounts, CDP Paymaster, Base Mainnet USDC, native ETH, 246 live B20 tokenized stocks, instant CDP webhook balance sync.",
  },
  {
    area: "Swap Engine",
    stack: "Jumper / LI.FI (li.quest/v1) primary + 0x v2 AllowanceHolder fallback, 2-step stock-to-stock settlement via USDC, server-signed quotes, Coinbase NAV -> cached LI.FI price fallback, 0.05% mainnet fee.",
  },
  {
    area: "Vaults & Yield",
    stack: "Morpho Blue curated vaults on Base Mainnet: earn yield on USDC, supply tokenized stocks as collateral, borrow USDC, repay/withdraw, unified portfolio accounting.",
  },
  {
    area: "Social Payments",
    stack: "X, Telegram, Discord, GitHub, and Farcaster verified numeric IDs, keccak256 onchain escrow keys, optional claim password lock, automatic refunds via Upstash QStash.",
  },
  {
    area: "Chrome Extension",
    stack: "Manifest V3 Side Panel only, zero private keys in extension, isolated fazer.pro origin, Passkey-first + 6-digit Payment PIN intent verification, X profile pending-payment card.",
  },
  {
    area: "Floating Fazer Orb",
    stack: "Zero-polling Web Push woken by POST /api/webhooks/cdp for instant Base USDC and stock deposit pills (20 bundled logos + circular Fazer logo fallback) plus live call controls.",
  },
  {
    area: "E2EE Chat & Voice Calls",
    stack: "Client-side WebCrypto E2EE messaging, PIN-gated key backup, WebRTC voice calls synced between web Dynamic Island and extension Orb with silent accept.",
  },
  {
    area: "Security & Isolation",
    stack: "WebAuthn Passkeys, Payment PIN lockout, TOTP 2FA/2SV, App Lock, Fetch Metadata CSRF enforcement, strict per-user and mainnet/testnet cache isolation.",
  },
] as const;

const CONTRACTS = [
  {
    name: "FazerPay Escrow (Single-Asset)",
    identifierNote: "on-chain identifier: DotsPayEscrow",
    role: "Single-Asset Escrow",
    address: "0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4",
    basescan: "https://basescan.org/address/0x2dF9C51d9909Faa8b3e33fc1508ea316a1417FF4#code",
  },
  {
    name: "FazerMultiEscrow",
    identifierNote: null,
    role: "Multi-Asset Escrow (USDC, Tokenized Stocks, ETH)",
    address: "0xB345EEb622aD2295a6fC5622b482c6ac5d84455F",
    basescan: "https://basescan.org/address/0xB345EEb622aD2295a6fC5622b482c6ac5d84455F#code",
  },
  {
    name: "USDC (Base Mainnet)",
    identifierNote: null,
    role: "Primary Settlement Stablecoin",
    address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    basescan: "https://basescan.org/address/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913#code",
  },
] as const;

function SidebarNav() {
  return (
    <nav aria-label="Documentation sections" className="text-[14px]">
      {SIDEBAR_GROUPS.map((group) => (
        <div key={group.title} className="mt-8 first:mt-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">
            {group.title}
          </p>
          <ul className="mt-3 space-y-1 border-l border-border">
            {group.links.map((item) => (
              <li key={item.href}>
                {item.anchor ? (
                  <a
                    href={item.href}
                    className="-ml-px block border-l border-transparent py-1 pl-4 text-muted-foreground transition-colors hover:border-[#0052FF] hover:text-foreground"
                  >
                    {item.label}
                  </a>
                ) : (
                  <Link
                    href={item.href}
                    prefetch={false}
                    className="-ml-px block border-l border-transparent py-1 pl-4 text-muted-foreground transition-colors hover:border-[#0052FF] hover:text-foreground"
                  >
                    {item.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export default function DocsPage() {
  return (
    <div className="min-h-full bg-background text-foreground">
      <a
        href="#docs-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:shadow-md"
      >
        Skip to content
      </a>

      <header className="border-b border-border print:hidden">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-3 px-4 sm:gap-6 sm:px-6">
          <Link href="/" prefetch={false} aria-label="Fazer home" className="shrink-0">
            <Wordmark className="inline-flex" />
          </Link>
          <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-2 text-[13.5px] text-muted-foreground sm:flex">
            <span className="shrink-0">Documentation</span>
            <span aria-hidden="true">/</span>
            <span className="truncate text-foreground">Technical Reference</span>
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-4 text-[13.5px] font-medium sm:gap-5">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="whitespace-nowrap text-[#0052FF] underline-offset-4 transition-colors hover:underline"
            >
              GitHub
            </a>
            <Link
              href="/wallet"
              prefetch={false}
              className="whitespace-nowrap text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
            >
              Back to App
            </Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
        <div className="flex gap-12 xl:gap-16">
          <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-[220px] shrink-0 overflow-y-auto py-10 no-scrollbar lg:block print:hidden">
            <SidebarNav />
          </aside>

          <main id="docs-content" className="min-w-0 flex-1 py-10 lg:py-14">
            <details className="mb-10 rounded-[16px] border border-border lg:hidden print:hidden">
              <summary className="cursor-pointer select-none list-none px-5 py-3.5 text-[14px] font-medium">
                <span className="inline-flex w-full items-center justify-between">
                  Contents
                  <span aria-hidden="true" className="text-muted-foreground">+</span>
                </span>
              </summary>
              <div className="border-t fazer-hairline px-5 py-4">
                <SidebarNav />
              </div>
            </details>

            <header>
              <h1 className="text-[clamp(30px,5vw,42px)] font-semibold leading-[1.1] tracking-[-0.03em]">
                Fazer Technical Documentation
              </h1>
              <p className="mt-3 text-[15px] leading-[1.7] text-muted-foreground">
                Public architecture, verified Base Mainnet contracts, security model, and disclosures for{" "}
                <Link href="/" prefetch={false} className="font-medium text-[#0052FF] underline-offset-4 hover:underline">
                  fazer.pro
                </Link>
                .
              </p>
            </header>

            <div className="mt-8 overflow-hidden rounded-[20px] border border-border bg-[#0000FF] shadow-sm">
              <Image
                src="/brand/docs-cover.png"
                alt="Fazer wallet on Base Mainnet showcasing tokenized stocks, USDC balance, and Side Panel interface"
                width={1280}
                height={800}
                priority
                className="h-auto w-full object-cover"
              />
            </div>

            <div className="mt-8 border-l-2 border-[#0052FF] pl-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">
                Public Verification Repository
              </p>
              <p className="mt-2 text-[15px] leading-[1.7] text-foreground/85">
                Verified Base Mainnet escrow smart contracts, Foundry test suites, and public technical documentation
                are published at{" "}
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-[#0052FF] underline-offset-4 hover:underline break-all"
                >
                  {REPO_URL}
                </a>
                .
              </p>
            </div>

            <div className="mt-12 max-w-[74ch] space-y-14">
              {/* 1. Overview & Architecture */}
              <section id="overview" aria-labelledby="overview-title" className="scroll-mt-24">
                <h2 id="overview-title" className="text-[22px] font-semibold tracking-[-0.02em]">
                  1. Overview & Architecture
                </h2>
                <div className="mt-4 space-y-5 text-[15.5px] leading-[1.75] text-foreground/85">
                  <p>
                    Fazer (<span className="font-medium text-foreground">fazer.pro</span>) is a consumer social wallet on
                    Base Mainnet combining social handle payments, tokenized stock trading, curated Morpho yield vaults,
                    and end-to-end encrypted messaging and voice calls. Users interact across Web, Mobile, Email, Telegram,
                    and the Chrome Extension (Manifest V3) with its floating Fazer Orb on X.
                  </p>
                  <p>
                    The website is the sole execution boundary. The Chrome Extension frames Fazer surfaces and never holds
                    private keys, signing logic, or custody credentials.
                  </p>

                  <div className="space-y-4 pt-1">
                    <div>
                      <h3 className="text-[16px] font-semibold text-foreground">1.1 Gasless Execution on Base Mainnet</h3>
                      <p className="mt-1.5">
                        Each user receives a Coinbase Developer Platform (CDP) Smart Account on Base Mainnet,
                        eliminating raw seed phrase exposure. User operations are sponsored via the CDP Paymaster so
                        everyday sends, claims, swaps, and vault deposits execute without requiring users to hold ETH for gas.
                      </p>
                    </div>

                    <div>
                      <h3 className="text-[16px] font-semibold text-foreground">1.2 Social Escrow & Claim-Anywhere Flow</h3>
                      <p className="mt-1.5">
                        Sends target immutable platform account IDs across X, Farcaster, GitHub, Discord, Telegram, or verified
                        email rather than mutable display handles. If the recipient has already linked that account on Fazer,
                        funds settle directly into their smart account. Otherwise, funds lock in the onchain escrow contract
                        keyed by <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">keccak256(platform || uint64 id || salt)</code>.
                        Recipients prove account ownership via platform OAuth, OpenID Connect, or Sign In with Farcaster to
                        settle claims through the relayer into a Fazer wallet or external address. Senders may optionally lock
                        a payment behind a claim password. Unclaimed escrows expire after the sender-chosen window (1 to 30 days)
                        and refund automatically via Upstash QStash, even if new deposits or claims are paused.
                      </p>
                      <figure className="mt-4 overflow-hidden rounded-[18px] border border-border bg-card shadow-sm">
                        <Image
                          src="/brand/docs-social-pay.png"
                          alt="Fazer social payment send flow on Base Mainnet"
                          width={1280}
                          height={800}
                          className="h-auto w-full object-cover"
                        />
                      </figure>
                    </div>

                    <div>
                      <h3 className="text-[16px] font-semibold text-foreground">1.3 Tokenized Stocks, Swaps & Morpho Vaults</h3>
                      <p className="mt-1.5">
                        Users swap Base USDC, native ETH, and 246 live B20 tokenized equities (such as TSLA, NVDA, AAPL, MSFT,
                        META, AMZN, NFLX, AMD, PLTR, ORCL, MSTR, NOW, and SPCX) through dual-aggregator routing (Jumper / LI.FI
                        primary with 0x v2 AllowanceHolder fallback), including 2-step stock-to-stock settlement via USDC,
                        server-signed quotes, and ERC-8021 builder attribution (
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">bc_ypl0l017</code>). Pricing
                        uses Coinbase&apos;s tokenized stock NAV feed first and falls back to live cached LI.FI market pricing
                        for stocks without NAV. Idle USDC and supported tokenized equities can be supplied into curated Morpho
                        Blue vaults and borrow markets on Base Mainnet, verified via direct onchain multicall reads and
                        counted alongside liquid wallet balances.
                      </p>
                      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <figure className="overflow-hidden rounded-[18px] border border-border bg-card shadow-sm">
                          <Image
                            src="/brand/docs-swap.png"
                            alt="Fazer Base Mainnet swap screen for USDC and tokenized stocks"
                            width={1280}
                            height={800}
                            className="h-auto w-full object-cover"
                          />
                        </figure>
                        <figure className="overflow-hidden rounded-[18px] border border-border bg-card shadow-sm">
                          <Image
                            src="/brand/docs-vaults.png"
                            alt="Fazer curated Morpho Blue vaults on Base Mainnet"
                            width={1280}
                            height={800}
                            className="h-auto w-full object-cover"
                          />
                        </figure>
                      </div>
                    </div>

                    <div>
                      <h3 className="text-[16px] font-semibold text-foreground">1.4 E2EE Messaging & Voice Calls</h3>
                      <p className="mt-1.5">
                        Chat and voice signaling use client-side WebCrypto key provisioning with PIN-gated encrypted key backup
                        and unlock. Chat surfaces fail closed behind the PIN boundary before inbox metadata, threads, or
                        composers mount, while WebRTC voice calls derive per-conversation signaling keys on the client.
                      </p>
                    </div>

                    <div>
                      <h3 className="text-[16px] font-semibold text-foreground">1.5 Chrome Extension & Floating Fazer Orb</h3>
                      <p className="mt-1.5">
                        The Manifest V3 Chrome Extension runs strictly as a Side Panel framing the isolated fazer.pro origin
                        with zero private keys stored locally. Sensitive extension actions require Passkey-first WebAuthn
                        verification or a fresh intent-bound 6-digit Payment PIN. On Base Mainnet, Coinbase CDP webhooks (
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">POST /api/webhooks/cdp</code>)
                        dispatch instant zero-polling Web Push alerts to the floating Fazer Orb for USDC deposits, tokenized
                        stock deposits (with 20 bundled default logos and circular Fazer logo fallback), and live E2EE voice
                        calls, while X profiles render a &quot;Powered By Fazer&quot; pending-payment card.
                      </p>
                      <figure className="mt-4 overflow-hidden rounded-[18px] border border-border bg-[#0b0d14] shadow-sm">
                        {/* eslint-disable-next-line @next/next/no-img-element -- animated GIF must not be statically re-encoded */}
                        <img
                          src="/brand/docs-orb-demo.gif"
                          alt="Fazer Floating Orb animated demo showing instant USDC deposit, tokenized stock deposit, and incoming @zax E2EE call"
                          className="h-auto w-full object-cover"
                        />
                      </figure>
                    </div>
                  </div>
                </div>
              </section>

              {/* 2. Platform Map (High-Level Architecture Reference) */}
              <section id="platform-map" aria-labelledby="platform-map-title" className="scroll-mt-24">
                <h2 id="platform-map-title" className="text-[22px] font-semibold tracking-[-0.02em]">
                  2. Platform Architecture Map
                </h2>
                <div className="mt-4 space-y-5 text-[15.5px] leading-[1.75] text-foreground/85">
                  <p>
                    Quick high-level index of every major subsystem built into Fazer on Base Mainnet, for
                    developers, auditors, and AI agents reviewing the platform.
                  </p>
                  <div className="overflow-x-auto rounded-[16px] border border-border bg-card">
                    <table className="w-full border-collapse text-left text-[14px] leading-[1.6]">
                      <thead>
                        <tr className="border-b border-border bg-muted/40">
                          <th scope="col" className="px-4 py-3 font-semibold text-foreground whitespace-nowrap">Subsystem</th>
                          <th scope="col" className="px-4 py-3 font-semibold text-foreground">What Is Built</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {PLATFORM_MAP.map((item) => (
                          <tr key={item.area}>
                            <td className="px-4 py-3.5 align-top font-semibold text-foreground whitespace-nowrap">
                              {item.area}
                            </td>
                            <td className="px-4 py-3.5 align-top text-muted-foreground">
                              {item.stack}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>

              {/* 3. Verified Smart Contracts */}
              <section id="contracts" aria-labelledby="contracts-title" className="scroll-mt-24">
                <h2 id="contracts-title" className="text-[22px] font-semibold tracking-[-0.02em]">
                  3. Verified Smart Contracts (Base Mainnet)
                </h2>
                <div className="mt-4 space-y-5 text-[15.5px] leading-[1.75] text-foreground/85">
                  <p>
                    Production settlement runs on Base Mainnet. All contract addresses below are publicly
                    verifiable on BaseScan and strictly isolated from non-production testnets at the contract, indexer,
                    relayer, and database layers.
                  </p>

                  <div className="divide-y divide-border/70 overflow-hidden rounded-[16px] border border-border bg-card">
                    {CONTRACTS.map((contract) => (
                      <div key={contract.address} className="px-4 py-3.5 sm:px-5 sm:py-4">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                          <div className="min-w-0">
                            <span className="text-[14.5px] font-semibold text-foreground">
                              {contract.name}
                            </span>
                            {contract.identifierNote ? (
                              <span className="ml-2 font-mono text-[11.5px] text-muted-foreground">
                                ({contract.identifierNote})
                              </span>
                            ) : null}
                          </div>
                          <span className="shrink-0 text-[12.5px] text-muted-foreground">
                            {contract.role}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-3 rounded-xl bg-muted/40 px-3 py-2">
                          <a
                            href={contract.basescan}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-w-0 truncate font-mono text-[12.5px] text-[#0052FF] underline-offset-4 hover:underline"
                            title={contract.address}
                          >
                            {contract.address}
                          </a>
                          <div className="shrink-0">
                            <CopyAddress value={contract.address} label={contract.name} />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">3.1 Protocol Fee & Settlement Model</h3>
                    <ul className="mt-2 list-disc space-y-2 pl-6 marker:text-muted-foreground">
                      <li>
                        <span className="font-medium text-foreground">Protocol fee:</span> 0.05% (5 bps) on Base Mainnet
                        sends and swaps.
                      </li>
                      <li>
                        <span className="font-medium text-foreground">Onchain fee ceiling:</span> Enforced directly in the
                        escrow contract at a maximum 1% ordinary ceiling, plus an authorized-call allowance of 100,000 token
                        base units strictly capped below total deposit value.
                      </li>
                      <li>
                        <span className="font-medium text-foreground">Gas sponsorship:</span> Base Mainnet user operations are
                        sponsored via Coinbase CDP Paymaster.
                      </li>
                      <li>
                        <span className="font-medium text-foreground">Expired escrow refunds:</span> Unclaimed deposits return
                        100% of the principal and fee to the sender upon expiry.
                      </li>
                    </ul>
                  </div>
                </div>
              </section>

              {/* 4. Security & Verification */}
              <section id="security" aria-labelledby="security-title" className="scroll-mt-24">
                <h2 id="security-title" className="text-[22px] font-semibold tracking-[-0.02em]">
                  4. Security & Verification
                </h2>
                <div className="mt-4 space-y-5 text-[15.5px] leading-[1.75] text-foreground/85">
                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">4.1 Smart Contract Defenses</h3>
                    <ul className="mt-2 list-disc space-y-2 pl-6 marker:text-muted-foreground">
                      <li>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">nonReentrant</code> guards and{" "}
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">SafeERC20</code> transfers on
                        all deposit, claim, and refund entry points.
                      </li>
                      <li>
                        Intent-bound EIP-3009 authorization nonces and single-use claim signatures tied to the exact deposit
                        ID, recipient address, chain ID, and expiry deadline.
                      </li>
                      <li>
                        Contract-enforced claim and refund window isolation (1 to 30 days) with refunds guaranteed to remain
                        callable even when deposits and claims are paused.
                      </li>
                    </ul>
                  </div>

                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">4.2 Application, API & Extension Controls</h3>
                    <ul className="mt-2 list-disc space-y-2 pl-6 marker:text-muted-foreground">
                      <li>
                        Fail-closed Fetch Metadata CSRF enforcement on all <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">/api/*</code> routes,
                        paired with strict <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">ALLOWED_EXTENSION_IDS</code> origin
                        allowlisting for Chrome Extension proxy requests.
                      </li>
                      <li>
                        Timing-safe cron authentication, cryptographic webhook verification (HMAC / Ed25519 / constant-time
                        secret tokens), and distributed rate limiting across public and authenticated routes.
                      </li>
                      <li>
                        Passkey (WebAuthn), intent-bound 6-digit Payment PIN with exponential lockout, optional TOTP 2FA, and
                        server-verified fail-closed App Lock across every surface.
                      </li>
                    </ul>
                  </div>

                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">4.3 Automated Test Coverage & CI</h3>
                    <p className="mt-1.5">
                      Every push to <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">main</code> runs
                      public GitHub Actions CI covering Foundry contract suites (unit, fuzz, invariant, and red-team tests),
                      Web and PostgreSQL database Vitest suites, Chrome Extension tests, and Playwright end-to-end checks.
                    </p>
                  </div>

                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">4.4 Responsible Disclosure</h3>
                    <p className="mt-1.5">
                      Review our full threat model in{" "}
                      <a
                        href={SECURITY_MD_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-[#0052FF] underline-offset-4 hover:underline"
                      >
                        docs/SECURITY.md
                      </a>
                      . To report a vulnerability privately, contact{" "}
                      <a
                        href={`mailto:${LEGAL_PARTY.contactEmail}`}
                        className="font-medium text-[#0052FF] underline-offset-4 hover:underline"
                      >
                        {LEGAL_PARTY.contactEmail}
                      </a>
                      .
                    </p>
                  </div>
                </div>
              </section>

              {/* 5. Public Legal, Risk & Regulatory Disclosures */}
              <section id="disclosures" aria-labelledby="disclosures-title" className="scroll-mt-24">
                <h2 id="disclosures-title" className="text-[22px] font-semibold tracking-[-0.02em]">
                  5. Public Legal, Risk & Regulatory Disclosures
                </h2>
                <div className="mt-4 space-y-5 text-[15.5px] leading-[1.75] text-foreground/85">
                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">5.1 Software Interface & Key Management</h3>
                    <p className="mt-1.5">
                      Fazer provides a web and browser-extension software interface to smart accounts and onchain smart
                      contracts deployed on Base. Users never handle seed phrases or raw keys: wallet keys are held inside
                      Coinbase CDP infrastructure and signing is coordinated by Fazer&apos;s backend under mandatory passkey,
                      PIN, or password verification. Fazer is not a bank, broker-dealer, investment adviser, or licensed
                      financial institution, and nothing on fazer.pro constitutes financial, legal, or tax advice.
                    </p>
                  </div>

                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">5.2 Smart Contract & Market Risk</h3>
                    <p className="mt-1.5">
                      Onchain transactions on Base are irreversible once confirmed. Digital assets, tokenized equities,
                      decentralized swap routes, and DeFi lending vaults carry market volatility, liquidity, oracle, and
                      smart-contract risks, including the potential loss of principal.
                    </p>
                  </div>

                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">5.3 Jurisdictional & Eligibility Notice</h3>
                    <p className="mt-1.5">
                      Tokenized stock trading features are not offered to U.S. persons or users located in restricted or
                      sanctioned jurisdictions. Users are solely responsible for ensuring that their use of Fazer complies
                      with applicable local laws and regulations.
                    </p>
                  </div>

                  <div>
                    <h3 className="text-[16px] font-semibold text-foreground">5.4 Privacy & Terms</h3>
                    <p className="mt-1.5">
                      Fazer follows data-minimization practices and stores chat messages end-to-end encrypted under
                      client-managed keys. Full terms and privacy commitments are published in our{" "}
                      <Link href="/privacy" prefetch={false} className="font-medium text-[#0052FF] underline-offset-4 hover:underline">
                        Privacy Policy
                      </Link>
                      ,{" "}
                      <Link href="/terms" prefetch={false} className="font-medium text-[#0052FF] underline-offset-4 hover:underline">
                        Terms of Service
                      </Link>
                      , and{" "}
                      <Link href="/risk-disclosure" prefetch={false} className="font-medium text-[#0052FF] underline-offset-4 hover:underline">
                        Risk Disclosure
                      </Link>
                      .
                    </p>
                  </div>
                </div>
              </section>
            </div>

            <footer className="mt-16 border-t fazer-hairline pt-6 text-[13.5px] text-muted-foreground">
              <p>
                <Link href="/privacy" prefetch={false} className="underline-offset-4 transition-colors hover:text-foreground hover:underline">
                  Privacy Policy
                </Link>
                <span aria-hidden="true"> · </span>
                <Link href="/terms" prefetch={false} className="underline-offset-4 transition-colors hover:text-foreground hover:underline">
                  Terms of Service
                </Link>
                <span aria-hidden="true"> · </span>
                <Link href="/risk-disclosure" prefetch={false} className="underline-offset-4 transition-colors hover:text-foreground hover:underline">
                  Risk Disclosure
                </Link>
                <span aria-hidden="true"> · </span>
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline-offset-4 transition-colors hover:text-foreground hover:underline"
                >
                  GitHub Repository
                </a>
              </p>
            </footer>
          </main>

          <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-[220px] shrink-0 overflow-y-auto py-10 no-scrollbar xl:block print:hidden">
            <LegalToc items={TOC_ITEMS} />
          </aside>
        </div>
      </div>
    </div>
  );
}
