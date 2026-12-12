import Image from "next/image";
import Link from "next/link";
import { Wordmark } from "@/components/wordmark";
import { BASE_BADGE_ICON_DATA_URI } from "@/lib/token-icons";

const columns = [
  {
    title: "Product",
    links: [
      { href: "/send", label: "Send" },
      { href: "/claim", label: "Claim" },
      { href: "/swap", label: "Swap" },
      { href: "/vaults", label: "Vaults" },
      { href: "/chat", label: "Chat" },
    ],
  },
  {
    title: "Surfaces",
    links: [
      { href: "/sign-in", label: "Web App" },
      { href: "#features", label: "Chrome Extension", anchor: true },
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
            Social USDC payments, tokenized stocks, and encrypted chat - built on Base.
          </p>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[12px] font-medium text-foreground">
            <Image src={BASE_BADGE_ICON_DATA_URI} alt="Base" width={14} height={14} unoptimized className="size-3.5 rounded-full" />
            Base Mainnet
          </span>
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
          <p>Live on Base Mainnet. Smart accounts powered by Coinbase CDP.</p>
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
