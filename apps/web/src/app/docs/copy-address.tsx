"use client";

import { useState } from "react";

/** Plain text-only copy control matching Fazer's iconless editorial docs layout. */
export function CopyAddress({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={`Copy ${label} address`}
      className="cursor-pointer rounded-full border border-border bg-card px-2.5 py-0.5 font-sans text-[11.5px] font-medium text-muted-foreground transition-colors hover:border-[#0052FF]/40 hover:text-[#0052FF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
