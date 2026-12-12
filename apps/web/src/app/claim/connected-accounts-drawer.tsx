"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { PlatformAvatar } from "@/components/platform-avatar";
import { useSession } from "@/components/session";
import { Skeleton } from "@/components/ui/skeleton";
import { linkedAccountsResponse } from "@/lib/api/contract";
import { useApi } from "@/lib/api/use-api";
import { linkStartPath } from "@/lib/oauth-paths";
import { isPlatformTemporarilyDisabled, PLATFORM_INFO, type Platform } from "@/lib/platforms";

export function ConnectedAccountsDrawerContent({
  onClose,
}: {
  onClose?: () => void;
}) {
  const { session } = useSession();
  // Linking leaves for the platform's consent screen; coming back to the surface the user was
  // on (claim, instantclaim) instead of Settings keeps the flow coherent.
  const pathname = usePathname();

  // One batched read for every linked social identity (five parallel calls became one).
  const accountsRemote = useApi("/api/accounts", linkedAccountsResponse, { ttlMs: Infinity });

  const userEmail = session?.status === "signed-in" ? session.user?.email ?? null : null;

  const platformRow = (id: Platform, name: string) => {
    const remote = accountsRemote.remote;
    const loading = !remote || remote.status === "loading";
    const account =
      remote?.status === "ready" && id !== "farcaster"
        ? remote.data.accounts[id as keyof typeof remote.data.accounts]
        : null;
    return {
      id,
      name,
      loading,
      handle: account?.username ? `@${account.username}` : null,
      connected: Boolean(account?.username),
      connectHref:
        PLATFORM_INFO[id].signIn === "oauth" ? linkStartPath(id, pathname ?? undefined) : "/settings#accounts",
    };
  };

  const accounts: {
    id: Platform | "google";
    name: string;
    loading: boolean;
    handle: string | null;
    connected: boolean;
    connectHref?: string;
  }[] = [
    platformRow("x", "X"),
    platformRow("telegram", "Telegram"),
    platformRow("discord", "Discord"),
    {
      id: "google",
      name: "Google",
      loading: session.status === "loading",
      handle: userEmail,
      connected: Boolean(userEmail),
    },
    platformRow("github", "GitHub"),
  ];

  return (
    <div className="flex flex-col gap-5">
      {/* Real Linked Social Accounts List Card */}
      <div className="surface rounded-[24px] border border-border/80 overflow-hidden fazer-divide">
        {accounts.map((acc) => {
          const disabled = acc.id !== "google" && isPlatformTemporarilyDisabled(acc.id);
          return (
          <div
            key={acc.id}
            className={
              disabled
                ? "flex items-center justify-between px-4 sm:px-5 py-3.5 opacity-45 pointer-events-none select-none"
                : "flex items-center justify-between px-4 sm:px-5 py-3.5 hover:bg-muted/30 transition-colors"
            }
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <PlatformAvatar platform={acc.id} size={36} className="shrink-0" />
              <div className="min-w-0">
                <span className="text-[15px] font-semibold text-foreground tracking-[-0.01em] block truncate">
                  {acc.connected && acc.handle ? acc.handle : acc.name}
                </span>
                {acc.connected && acc.handle && (
                  <span className="text-[12px] text-muted-foreground block truncate">
                    {acc.name}
                  </span>
                )}
              </div>
            </div>

            <div className="shrink-0 pl-3">
              {acc.loading ? (
                <Skeleton className="h-5 w-20 rounded-full bg-muted" />
              ) : acc.connected ? (
                <span className="text-[13px] font-medium text-success">
                  Connected
                </span>
              ) : acc.connectHref ? (
                <a
                  href={acc.connectHref}
                  className="inline-flex items-center gap-1 text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
                >
                  <span>Connect</span>
                  <ChevronRight className="size-3.5" />
                </a>
              ) : (
                <Link
                  href="/settings#accounts"
                  onClick={onClose}
                  className="inline-flex items-center gap-1 text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
                >
                  <span>Connect</span>
                  <ChevronRight className="size-3.5" />
                </Link>
              )}
            </div>
          </div>
          );
        })}
      </div>

      {/* Twin Bottom Action Buttons: (Manage Accounts) (Connect More >) */}
      <div className="grid grid-cols-2 gap-3 pt-1">
        <Link
          href="/settings#accounts"
          onClick={onClose}
          className="h-11 px-4 rounded-[22px] bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-95 text-[14px] font-semibold transition-all flex items-center justify-center text-center cursor-pointer select-none"
        >
          Manage Accounts
        </Link>

        <Link
          href="/settings#accounts"
          onClick={onClose}
          className="h-11 px-4 rounded-[22px] bg-theme-btn text-white hover:opacity-95 shadow-sm active:scale-95 text-[14px] font-semibold transition-all flex items-center justify-center gap-1.5 text-center cursor-pointer select-none"
        >
          <span>Connect More</span>
          <ChevronRight className="size-4 -mr-0.5" />
        </Link>
      </div>
    </div>
  );
}
