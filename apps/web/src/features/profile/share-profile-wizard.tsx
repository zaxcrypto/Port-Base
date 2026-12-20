"use client";

import { Check, Copy, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { QrCode } from "@/components/qr-code";
import { copyTextReliable } from "@/components/receive-drawer";
import { useSyncExternalStore } from "react";
import { buildPayLink } from "./pay-link";
import { ProfileWizardSheet } from "./profile-wizard-sheet";

const subscribe = () => () => {};

/** Shared Share Profile wizard, QR of the public profile link plus copy/share actions. */
export function ShareProfileWizard({
  isOpen,
  onClose,
  username,
}: {
  isOpen: boolean;
  onClose: () => void;
  username: string;
}) {
  const [copied, setCopied] = useState(false);
  const [copyPulseKey, setCopyPulseKey] = useState(0);
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (!isOpen) {
      setCopied(false);
      setCopyPulseKey(0);
    }
  }
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);

  const link = mounted && typeof window !== "undefined" ? buildPayLink(window.location.origin, username) : "";
  const canShare = mounted && typeof navigator !== "undefined" && typeof navigator.share === "function";

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copyLink = async () => {
    if (!link) return;
    const ok = await copyTextReliable(link);
    if (ok) {
      setCopied(true);
      setCopyPulseKey((k) => k + 1);
    } else {
      toast.error("Couldn't copy link");
    }
  };

  const shareLink = async () => {
    try {
      await navigator.share({ title: "Pay me on Fazer", url: link });
    } catch {
      // User dismissed the share sheet, nothing to do.
    }
  };

  return (
    <ProfileWizardSheet isOpen={isOpen} onClose={onClose} title="Share Profile">
      <div className="flex flex-col items-center">
        <button
          type="button"
          onClick={copyLink}
          disabled={!link}
          aria-label="Copy profile link"
          title="Copy link"
          className="rounded-[24px] border border-border/70 bg-white p-4 shadow-xs cursor-pointer active:scale-[0.98] transition-transform disabled:cursor-default"
        >
          {link ? <QrCode value={link} label="Public profile link" className="size-52 rounded-xl" active={copied} pulseKey={copyPulseKey} /> : null}
        </button>
        <p className="mt-3 text-[15px] font-semibold tracking-tight text-foreground">@{username}</p>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={copyLink}
          className="h-11 flex-1 rounded-full bg-white text-neutral-900 border border-black/10 hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:hover:bg-[#1a1e27] active:scale-95 text-[13.5px] font-semibold tracking-tight transition-all cursor-pointer flex items-center justify-center gap-1.5 select-none"
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          <span>{copied ? "Copied" : "Copy link"}</span>
        </button>
        {canShare ? (
          <button
            type="button"
            onClick={shareLink}
            className="h-11 flex-1 rounded-full bg-theme-btn text-white text-[13.5px] font-semibold tracking-tight hover:opacity-90 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5 select-none"
          >
            <Share2 className="size-4" />
            <span>Share</span>
          </button>
        ) : null}
      </div>
    </ProfileWizardSheet>
  );
}
