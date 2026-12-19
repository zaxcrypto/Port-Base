"use client";

import { useSession } from "@/components/session";
import { useApi } from "@/lib/api/use-api";
import { linkedAccountsResponse, meResponse } from "@/lib/api/contract";
import type { Platform } from "@/lib/platforms";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { useNetworkMode } from "@/lib/network-mode-client";
import type { FazerUserProfileData } from "./profile-view";

/**
 * The signed-in user's profile as FazerUserProfileData, built from the shared caches
 * (`/api/me`, `/api/wallet` + live stream, `/api/accounts/*`), identical data in the wallet drawer,
 * the chat self profile and the /profile page, with no extra requests.
 */
export function useSelfProfileData(enabled = true): FazerUserProfileData | null {
  const { session } = useSession();
  const { remote: liveRemote } = useLiveWallet({
    enabled: enabled && session.status === "signed-in",
    includeMultiChain: false,
  });
  const [networkMode] = useNetworkMode();
  const isMainnet = networkMode === "mainnet";
  // The /api/me + /api/accounts/* reads only feed the profile drawer's detail fields (socials,
  // bio, display name). Callers pass enabled=false while that drawer is closed so opening the
  // wallet home never fires five account lookups the user never asked for - the handle/avatar
  // above the fold already derive from the session payload either way.
  const signedIn = session.status === "signed-in";
  const fetchEnabled = enabled && signedIn;
  const me = useApi("/api/me", meResponse, { ttlMs: Infinity, enabled: fetchEnabled });
  const accounts = useApi("/api/accounts", linkedAccountsResponse, { ttlMs: Infinity, enabled: fetchEnabled });
  const linked = accounts.remote.status === "ready" ? accounts.remote.data.accounts : null;

  const sessionUser = session.status === "signed-in" ? session.user : null;
  if (!sessionUser) return null;

  const sessionProfile = session.status === "signed-in" ? (session.profile ?? null) : null;
  const profile = me.remote.status === "ready" ? (me.remote.data.profile ?? null) : null;
  const wallet = liveRemote.status === "ready" ? liveRemote.data.wallet : null;
  const tokenBalance = wallet ? Number(wallet.balance) : 0;

  // Never derive a Fazer ID from email prefixes or OAuth display names.
  const claimedUsername = profile?.username ?? sessionProfile?.username ?? null;
  if (!claimedUsername) return null;

  const handle = claimedUsername;
  const name = profile?.displayName ?? sessionProfile?.displayName ?? sessionUser.name ?? "My Fazer Profile";

  const socials: Partial<Record<Platform, string>> = {
    x: linked?.x?.username,
    github: linked?.github?.username,
    discord: linked?.discord?.username,
    telegram: linked?.telegram?.username,
  };

  return {
    handle,
    name,
    avatarUrl: profile?.avatarUrl ?? sessionUser.avatarUrl ?? "/ai-avatars/grok-bot.svg",
    bio: profile?.bio ?? null,
    username: profile?.username ?? null,
    displayName: profile?.displayName ?? null,
    discoverable: profile?.discoverable,
    isPrivate: profile?.isPrivate,
    walletAddress: wallet?.address ?? "",
    balanceUsdc: tokenBalance.toFixed(2),
    chain: isMainnet ? "Base" : "Arc Testnet",
    isSelf: true,
    socials,
  };
}
