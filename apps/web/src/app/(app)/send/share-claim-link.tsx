"use client";

import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { PlatformLogo } from "@/components/platform";
import { Button } from "@/components/ui/button";
import { atHandle, PLATFORM_INFO, PLATFORM_NAMES, type Platform } from "@/lib/platforms";
import { claimPostText } from "@/lib/share";
import { cn } from "@/lib/utils";

/**
 * After an escrowed payment: the link the recipient claims with, to copy, or to post wherever their
 * account is (X), or a message to paste there (GitHub). The link alone can't move the money; claiming still needs the
 * recipient to prove the account is theirs.
 */
export function ShareClaimLink({
  platform = "x",
  handle,
  accountId,
  amount,
  claimUrl,
  inDrawer,
}: {
  platform?: Platform;
  handle: string;
  /** The account's ID on its platform, for a mention where the platform writes one by ID (Discord). */
  accountId: string;
  amount: string;
  claimUrl: string;
  inDrawer?: boolean;
}) {
  const share = PLATFORM_INFO[platform].share;
  const mention = share.kind === "copy" && share.mention ? share.mention({ accountId, handle }) : `@${handle}`;
  const text = claimPostText(mention, amount, claimUrl);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const [copiedMessage, setCopiedMessage] = useState(false);
  useEffect(() => {
    if (!copiedMessage) return;
    const timer = window.setTimeout(() => setCopiedMessage(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedMessage]);

  async function copy(what: string, done: () => void) {
    try {
      await navigator.clipboard.writeText(what);
      done();
    } catch {
      toast.error("Couldn't copy. Select the link and copy it instead.");
    }
  }

  return (
    <div className={cn("w-full rounded-2xl bg-muted/70 text-left", inDrawer ? "mt-3 p-3" : "mt-6 p-4")}>
      <p className={cn("font-semibold tracking-[-0.01em]", inDrawer ? "text-[14px]" : "text-[15px]")}>
        Let {atHandle(platform, handle)} know
      </p>
      <p className={cn("text-pretty text-muted-foreground", inDrawer ? "mt-0.5 text-xs" : "mt-0.5 text-sm")}>
        They claim it with this link and their {PLATFORM_NAMES[platform]} account.
      </p>
      <p
        className={cn(
          "truncate rounded-xl bg-card fazer-mono",
          inDrawer ? "mt-2 px-2.5 py-1.5 text-xs" : "mt-3 px-3 py-2.5 text-[13px]",
        )}
        title={claimUrl}
      >
        {claimUrl}
      </p>
      <div className={cn("flex flex-wrap gap-2", inDrawer ? "mt-2" : "mt-3")}>
        <Button variant="secondary" size="sm" onClick={() => copy(claimUrl, () => setCopied(true))} aria-live="polite">
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy claim link"}
        </Button>
        {share.kind === "intent" ? (
          <Button asChild variant="secondary" size="sm">
            <a href={share.intentUrl(text)} target="_blank" rel="noreferrer">
              <PlatformLogo platform={platform} className="size-3.5" />
              {share.label}
              <ArrowUpRight aria-hidden="true" />
            </a>
          </Button>
        ) : (
          <Button variant="secondary" size="sm" onClick={() => copy(text, () => setCopiedMessage(true))} aria-live="polite">
            {copiedMessage ? <Check aria-hidden="true" /> : <PlatformLogo platform={platform} className="size-3.5" />}
            {copiedMessage ? "Copied" : share.label}
          </Button>
        )}
      </div>
    </div>
  );
}
