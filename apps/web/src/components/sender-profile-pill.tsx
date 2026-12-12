"use client";

import { ChevronRight } from "lucide-react";
import type { Platform } from "@/lib/platforms";
import type { FazerUserProfileData } from "@/components/user-profile-drawer";

/** Opens a sender's Fazer profile drawer: shows the fallback instantly, then upgrades it
 *  with the public `/api/users/{handle}` lookup (which also proves the handle is real). */
export async function openFazerProfile(
  senderHandle: string,
  fallback: { displayName?: string; avatarUrl?: string | null; walletAddress?: string | null } | undefined,
  setProfile: (profile: FazerUserProfileData | null) => void,
) {
  const clean = senderHandle.replace(/^@+/, "");
  setProfile({
    handle: clean,
    name: fallback?.displayName ?? clean,
    avatarUrl: fallback?.avatarUrl ?? undefined,
    walletAddress: fallback?.walletAddress ?? "",
    balanceUsdc: "-",
    chain: "Arc",
    socials: {},
    isSelf: false,
  });
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(clean)}`, { cache: "no-store" });
    const body = (await res.json().catch(() => null)) as {
      user?: {
        username: string;
        displayName: string;
        avatarUrl: string;
        bio?: string | null;
        isSelf?: boolean;
        arcAddress?: string | null;
        socials?: Partial<Record<Platform, string>>;
      };
    } | null;
    if (res.ok && body?.user) {
      setProfile({
        handle: body.user.username,
        // This lookup proves a real Fazer ID, only then may the drawer fetch wallet data for it.
        username: body.user.username,
        name: body.user.displayName,
        avatarUrl: body.user.avatarUrl,
        bio: body.user.bio ?? undefined,
        walletAddress: body.user.arcAddress ?? fallback?.walletAddress ?? "",
        balanceUsdc: "-",
        chain: "Arc",
        socials: body.user.socials ?? {},
        isSelf: Boolean(body.user.isSelf),
      });
    }
  } catch {
    // Keep fallback profile view
  }
}

/** Curved glassmorphic Fazer profile pill that opens the sender's profile drawer. */
export function SenderProfilePill({
  senderHandle,
  avatarUrl,
  onClick,
}: {
  senderHandle: string;
  avatarUrl?: string | null;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-semibold bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] transition-all active:scale-[0.97] cursor-pointer group"
    >
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt={senderHandle}
          className="size-4.5 rounded-full object-cover shrink-0 select-none ring-1 ring-border/50"
        />
      ) : (
        <div className="size-4.5 rounded-full bg-primary/10 text-primary dark:bg-primary/20 grid place-items-center text-[10px] font-bold shrink-0">
          {senderHandle.slice(0, 1).toUpperCase()}
        </div>
      )}
      <span>@{senderHandle}</span>
      <ChevronRight className="size-3 text-muted-foreground group-hover:text-foreground group-hover:translate-x-0.5 transition-all shrink-0" />
    </button>
  );
}
