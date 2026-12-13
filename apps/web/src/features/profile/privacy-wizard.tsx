"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { toast } from "@/components/dynamic-island-toast";
import { FloatingApprovalSheet } from "@/components/floating-approval-sheet";
import { Switch } from "@/components/ui/switch";
import { ApiError, apiRequest } from "@/lib/api/client";
import { invalidateSharedFetch } from "@/lib/api/shared-fetch";
import { ApprovalStopped, useApproval } from "@/lib/use-approval";
import { useTwoFactorStatus } from "@/lib/use-two-factor-status";
import { fetchWithMfaStepUp } from "@/lib/mfa-step-up-bus";
import { ChoicePill } from "./choice-pill";
import { ProfileWizardSheet } from "./profile-wizard-sheet";
import { SettingRow } from "./setting-row";
import { TwoFactorWizard } from "./two-factor-wizard";

interface ChatPrivacySettings {
  receiveAudioCalls: boolean;
  showOnlineStatus: boolean;
  sendReadReceipts: boolean;
  newChatsFrom: "everyone" | "nobody";
}

/** Shared Privacy wizard, profile discoverability plus chat privacy controls. Every row is a
 *  Fazer accordion row: the control works on its own, tapping the title reveals one line of
 *  explanation (one open at a time). */
export function PrivacyControls({
  discoverable,
  isPrivate = false,
  walletPublic = false,
  onDiscoverableChange,
}: {
  discoverable: boolean;
  isPrivate?: boolean;
  walletPublic?: boolean;
  onDiscoverableChange?: (next: boolean) => void;
}) {
  const [showInSearch, setShowInSearch] = useState(discoverable);
  const [accountPrivacy, setAccountPrivacy] = useState(isPrivate);
  const [walletPublicState, setWalletPublicState] = useState(walletPublic);
  const [chat, setChat] = useState<ChatPrivacySettings | null>(null);
  const [xPendingPublic, setXPendingPublic] = useState<boolean | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [twoFactorOpen, setTwoFactorOpen] = useState(false);
  const { status: twoFactorStatus } = useTwoFactorStatus(true);
  const twoFactorEnabled = twoFactorStatus?.enabled === true;
  const approver = useApproval();

  useEffect(() => {
    void fetch("/api/chat/settings", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json()) as { settings?: ChatPrivacySettings };
        const s = body?.settings;
        if (s) {
          setChat({
            receiveAudioCalls: s.receiveAudioCalls,
            showOnlineStatus: s.showOnlineStatus,
            sendReadReceipts: s.sendReadReceipts,
            newChatsFrom: s.newChatsFrom === "nobody" ? "nobody" : "everyone",
          });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    void fetch("/api/settings", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json()) as { settings?: { showPublicPendingOnX?: boolean } };
        if (typeof body?.settings?.showPublicPendingOnX === "boolean") {
          setXPendingPublic(body.settings.showPublicPendingOnX);
        }
      })
      .catch(() => {});
  }, []);

  // The X pending-funds visibility flag lives in the security settings document, so the flip
  // round-trips the server's own values with only this one field changed - never weakening protection.
  const updateXPendingPublic = async (next: boolean) => {
    const prev = xPendingPublic;
    setXPendingPublic(next);
    try {
      const getRes = await fetch("/api/settings", { cache: "no-store" });
      if (!getRes.ok) throw new Error("load failed");
      const body = (await getRes.json()) as { settings?: Record<string, unknown> };
      if (!body?.settings) throw new Error("load failed");
      const rest = { ...body.settings };
      delete rest.selectedNetworkMode;
      const res = await fetchWithMfaStepUp(
        "/api/settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ ...rest, showPublicPendingOnX: next }),
        },
        "settings",
      );
      if (!res.ok) {
        setXPendingPublic(prev);
        toast.error("Couldn't update privacy setting");
      }
    } catch {
      setXPendingPublic(prev);
      toast.error("Couldn't update privacy setting");
    }
  };

  const patchChat = async (patch: Partial<ChatPrivacySettings>, rollback: ChatPrivacySettings) => {
    const res = await fetch("/api/chat/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      setChat(rollback);
      toast.error("Couldn't update privacy setting");
    }
  };

  const updateChat = (patch: Partial<ChatPrivacySettings>) => {
    setChat((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      void patchChat(patch, prev);
      return next;
    });
  };

  const updateSearch = async (next: boolean) => {
    const prev = showInSearch;
    setShowInSearch(next);
    try {
      const res = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discoverable: next }),
      });
      if (!res.ok) {
        setShowInSearch(prev);
        toast.error("Couldn't update privacy setting");
        return;
      }
      invalidateSharedFetch("/api/me");
      invalidateSharedFetch("/api/profile");
      onDiscoverableChange?.(next);
    } catch {
      setShowInSearch(prev);
      toast.error("Couldn't update privacy setting");
    }
  };

  // Account privacy changes always need a step-up approval bound to the exact action, both ways.
  const updateAccountPrivacy = (next: boolean) => {
    const prev = accountPrivacy;
    setAccountPrivacy(next);
    void approver
      .run({ type: "profile_privacy", isPrivate: next }, async (approval) => {
        await apiRequest("/api/profile/privacy", z.object({ isPrivate: z.boolean() }), {
          method: "PUT",
          body: JSON.stringify({ isPrivate: next, ...approval }),
        });
      })
      .then(() => {
        invalidateSharedFetch("/api/me");
        invalidateSharedFetch("/api/profile");
      })
      .catch((error: unknown) => {
        setAccountPrivacy(prev);
        if (!(error instanceof ApprovalStopped)) {
          toast.error(error instanceof ApiError ? error.message : "Couldn't update privacy setting");
        }
      });
  };

  // Wallet visibility changes need the same step-up approval, bound to the wallet_privacy action.
  const updateWalletPublic = (next: boolean) => {
    const prev = walletPublicState;
    setWalletPublicState(next);
    void approver
      .run({ type: "wallet_privacy", walletPublic: next }, async (approval) => {
        await apiRequest("/api/profile/privacy", z.object({ walletPublic: z.boolean() }), {
          method: "PUT",
          body: JSON.stringify({ walletPublic: next, ...approval }),
        });
      })
      .then(() => {
        invalidateSharedFetch("/api/me");
        invalidateSharedFetch("/api/profile");
      })
      .catch((error: unknown) => {
        setWalletPublicState(prev);
        if (!(error instanceof ApprovalStopped)) {
          toast.error(error instanceof ApiError ? error.message : "Couldn't update privacy setting");
        }
      });
  };

  const switchFor = (key: "receiveAudioCalls" | "showOnlineStatus" | "sendReadReceipts") => (
    <Switch
      checked={chat?.[key] ?? true}
      onCheckedChange={(v) => updateChat({ [key]: v })}
      disabled={chat === null}
      aria-label={key}
    />
  );

  const row = (id: string) => ({
    open: openRow === id,
    onToggle: () => setOpenRow(openRow === id ? null : id),
  });

  return (
    <>
      <div className="space-y-2">
        <SettingRow
          {...row("two-factor")}
          title="Two-Factor Auth (2FA)"
          explanation="Protects sign-in and all outbound fund transfers with Google Authenticator plus Passkey or Security Password."
          control={
            twoFactorEnabled ? (
              <div className="flex items-center gap-2.5 shrink-0">
                <span className="text-[12px] font-semibold text-success whitespace-nowrap">
                  Enabled
                </span>
                <button
                  type="button"
                  onClick={() => setTwoFactorOpen(true)}
                  className="h-8 px-3.5 rounded-full bg-white text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 text-[12.5px] font-semibold cursor-pointer hover:opacity-90 active:scale-95 transition-all"
                >
                  Manage
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setTwoFactorOpen(true)}
                className="h-8 px-3.5 rounded-full bg-white text-neutral-900 border border-black/10 dark:bg-[#12151c] dark:text-white dark:border-white/15 text-[12.5px] font-semibold cursor-pointer hover:opacity-90 active:scale-95 transition-all"
              >
                Set up
              </button>
            )
          }
        />
        <SettingRow
          {...row("account")}
          title="Account"
          explanation="Private hides your wallet, balances and activity. People can still pay your Fazer ID."
          control={
            <ChoicePill
              value={accountPrivacy ? "private" : "public"}
              options={[
                { value: "public", label: "Public" },
                { value: "private", label: "Private" },
              ]}
              onSelect={(v) => updateAccountPrivacy(v === "private")}
              ariaLabel="Account privacy"
            />
          }
        />
        <SettingRow
          {...row("search")}
          title="Show in search"
          explanation="Lets people find you in Fazer search. Payments to your exact ID always work."
          control={
            <Switch
              checked={showInSearch}
              onCheckedChange={(v) => void updateSearch(v)}
              aria-label="Show in search"
            />
          }
        />
        <SettingRow
          {...row("wallet-public")}
          title="Show my wallet publicly"
          explanation="Lets people see your wallet on your profile. Off means only you see it."
          control={
            <Switch
              checked={walletPublicState}
              onCheckedChange={(v) => updateWalletPublic(v)}
              aria-label="Show my wallet publicly"
            />
          }
        />
        <SettingRow
          {...row("x-pending")}
          title="Pending funds on X"
          explanation="Shows your waiting X payments in the Fazer browser extension on your X profile."
          control={
            <Switch
              checked={xPendingPublic ?? true}
              onCheckedChange={(v) => void updateXPendingPublic(v)}
              disabled={xPendingPublic === null}
              aria-label="Pending funds on X"
            />
          }
        />
        <SettingRow
          {...row("new-chats")}
          title="New chats"
          explanation="Who can start a new chat with you. Existing chats keep working."
          control={
            <ChoicePill
              value={chat?.newChatsFrom ?? "everyone"}
              options={[
                { value: "everyone", label: "Everyone" },
                { value: "nobody", label: "No one" },
              ]}
              onSelect={(v) => updateChat({ newChatsFrom: v === "nobody" ? "nobody" : "everyone" })}
              disabled={chat === null}
              ariaLabel="New chats"
            />
          }
        />
        <SettingRow
          {...row("audio-calls")}
          title="Audio calls"
          explanation="Lets people you chat with call you."
          control={switchFor("receiveAudioCalls")}
        />
        <SettingRow
          {...row("online-status")}
          title="Online status"
          explanation="Shows when you're online and last seen."
          control={switchFor("showOnlineStatus")}
        />
        <SettingRow
          {...row("read-receipts")}
          title="Read receipts"
          explanation="Lets others see when you've read their messages."
          control={switchFor("sendReadReceipts")}
        />
      </div>
      <FloatingApprovalSheet approver={approver} />
      <TwoFactorWizard isOpen={twoFactorOpen} onClose={() => setTwoFactorOpen(false)} />
    </>
  );
}

/** The Profile privacy sheet: the exact same controls as Settings -> Privacy, zero duplicated logic. */
export function PrivacyWizard({
  isOpen,
  onClose,
  discoverable,
  isPrivate = false,
  walletPublic = false,
  onDiscoverableChange,
}: {
  isOpen: boolean;
  onClose: () => void;
  discoverable: boolean;
  isPrivate?: boolean;
  walletPublic?: boolean;
  onDiscoverableChange?: (next: boolean) => void;
}) {
  if (!isOpen) return null;
  return (
    <ProfileWizardSheet isOpen={isOpen} onClose={onClose} title="Privacy">
      <PrivacyControls discoverable={discoverable} isPrivate={isPrivate} walletPublic={walletPublic} onDiscoverableChange={onDiscoverableChange} />
    </ProfileWizardSheet>
  );
}
