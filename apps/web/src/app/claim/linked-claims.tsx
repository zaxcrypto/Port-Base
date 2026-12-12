"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { GoogleLogo } from "@/components/google-logo";
import { PlatformAvatar } from "@/components/platform-avatar";
import { useSession } from "@/components/session";
import { Skeleton } from "@/components/ui/skeleton";
import { linkedClaimableResponse } from "@/lib/api/contract";
import { useApi } from "@/lib/api/use-api";
import { PLATFORM_INFO, PLATFORMS, type Platform } from "@/lib/platforms";
import { cn } from "@/lib/utils";
import { Row } from "../(app)/settings/rows";
import { LoadFailed } from "./load-failed";

/**
 * `/claim` for someone signed in to Fazer: an expandable accordion section for social platforms.
 * Header displays "Your accounts" with a downside arrow to expand/collapse.
 * When open, displays full size curved square (Logo) Platform Name with a clean `>` chevron on the right.
 */
export function LinkedClaims({
  onSelectPlatform,
}: {
  inPanel?: boolean;
  onSelectPlatform?: (platform: Platform) => void;
}) {
  const { session } = useSession();
  const { remote, reload } = useApi("/api/claim/linked", linkedClaimableResponse);
  const [open, setOpen] = useState(true);

  // The side panel stays in view while linking happens in another tab, so getting focus back counts too.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [reload]);

  if (remote.status === "failed") return <LoadFailed what="your linked accounts" error={remote.error} onRetry={reload} />;

  return (
    <section aria-labelledby="linked-accounts" className="surface overflow-hidden rounded-[24px]">
      <button
        type="button"
        id="linked-accounts"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex items-center justify-between w-full px-5 py-3.5 sm:px-6 hover:bg-muted/40 transition-colors cursor-pointer select-none text-left gap-3"
      >
        <span className="text-[14px] font-semibold text-foreground tracking-tight shrink-0">
          Your accounts
        </span>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5">
            <PlatformAvatar
              platform="google"
              size={20}
            />
            {PLATFORMS.filter((p) => p !== "google").map((platform) => (
              <PlatformAvatar
                key={platform}
                platform={platform}
                size={20}
              />
            ))}
          </div>

          <div className="size-7 rounded-full bg-muted/70 grid place-items-center transition-colors shrink-0">
            <ChevronDown
              className={cn(
                "size-4 text-foreground/80 transition-transform duration-200",
                open && "rotate-180",
              )}
            />
          </div>
        </div>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: "easeInOut" }}
            className="overflow-hidden"
          >
            <ul className="border-t fazer-hairline fazer-divide">
              {/* Google Account Row */}
              <li>
                <div className="w-full px-5 py-3.5 sm:px-6 flex items-center justify-between gap-3.5 hover:bg-muted/40 active:scale-[0.995] transition-all cursor-pointer select-none group text-left">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <PlatformAvatar platform="google" size={36} />
                    <div className="min-w-0">
                      <span className="font-semibold text-[15px] text-foreground tracking-[-0.01em] block truncate">
                        Google
                      </span>
                      {session?.status === "signed-in" && session.user?.email && (
                        <span className="text-[12px] text-muted-foreground truncate block fazer-mono">
                          {session.user.email}
                        </span>
                      )}
                    </div>
                  </div>
                  <ChevronRight className="size-4 text-muted-foreground/70 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
                </div>
              </li>

              {PLATFORMS.filter((p) => p !== "google").map((platform) => {
                if (remote.status === "loading") {
                  return (
                    <Row
                      key={platform}
                      plainIcon
                      icon={<Skeleton className="size-9 rounded-full bg-muted" />}
                      label={PLATFORM_INFO[platform].name}
                      end={<Skeleton className="size-4 rounded-full bg-muted" />}
                    />
                  );
                }
                const { name } = PLATFORM_INFO[platform];
                return (
                  <li key={platform}>
                    <button
                      type="button"
                      onClick={() => onSelectPlatform?.(platform)}
                      className="w-full px-5 py-3.5 sm:px-6 flex items-center justify-between gap-3.5 hover:bg-muted/40 active:scale-[0.995] transition-all cursor-pointer select-none group text-left"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <PlatformAvatar platform={platform} size={36} />
                        <span className="font-semibold text-[15px] text-foreground tracking-[-0.01em] truncate">
                          {name}
                        </span>
                      </div>
                      <ChevronRight className="size-4 text-muted-foreground/70 group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
