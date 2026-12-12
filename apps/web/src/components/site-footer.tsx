import Link from "next/link";
import { NetworkChip } from "@/components/network";
import { Wordmark } from "@/components/wordmark";

const columns = [
  {
    title: "Product",
    links: [
      { href: "/send", label: "Send" },
      { href: "/claim", label: "Claim" },
      { href: "/bridge", label: "Bridge" },
      { href: "/vaults", label: "Vaults" },
      { href: "/gateway", label: "Gateway" },
    ],
  },
  {
    title: "Surfaces",
    links: [
      { href: "/sign-in", label: "Web App" },
      { href: "#surfaces-extension", label: "Chrome Extension", anchor: true },
      { href: "https://t.me/Usefazer_Bot", label: "Telegram Mini App", external: true },
    ],
  },
  {
    title: "Account & Trust",
    links: [
      { href: "#security", label: "Security", anchor: true },
      { href: "/settings", label: "Settings" },
      { href: "/terms", label: "Terms of Service" },
      { href: "/privacy", label: "Privacy Policy" },
      { href: "/acceptable-use", label: "Acceptable Use" },
      { href: "/risk-disclosure", label: "Risk Disclosure" },
      { href: "/security", label: "Security Model" },
    ],
  },
] as const;

export function SiteFooter() {
  return (
    <footer className="border-t fazer-hairline bg-white/40 dark:bg-transparent">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 md:grid-cols-[1.5fr_1fr_1fr_1fr]">
        <div className="space-y-4">
          <Wordmark className="text-[22px]" />
          <p className="max-w-xs text-[14.5px] leading-relaxed text-muted-foreground">
            Unified USDC across social handles and chains - built on Arc.
          </p>
          <NetworkChip />
        </div>

        {columns.map((column) => (
          <nav key={column.title} aria-label={column.title} className="space-y-3 text-[13.5px]">
            <p className="font-semibold text-foreground">{column.title}</p>
            <ul className="space-y-2.5">
              {column.links.map((link) => (
                <li key={link.label}>
                  {"external" in link && link.external ? (
                    <a
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {link.label}
                    </a>
                  ) : "anchor" in link && link.anchor ? (
                    <a
                      href={link.href}
                      className="text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {link.label}
                    </a>
                  ) : (
                    <Link
                      href={link.href}
                      prefetch={false}
                      className="text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {link.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>

      <div className="border-t fazer-hairline">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-[12.5px] text-muted-foreground sm:px-6">
          <p>Currently live on Arc Testnet. Testnet USDC carries no monetary value.</p>
          <Link href="/terms" prefetch={false} className="font-medium hover:text-foreground transition-colors">
            Terms
          </Link>
          <Link href="/privacy" prefetch={false} className="font-medium hover:text-foreground transition-colors">
            Privacy
          </Link>
        </div>
      </div>
    </footer>
  );
}
