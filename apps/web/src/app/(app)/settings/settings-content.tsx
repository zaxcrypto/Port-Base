"use client";

import {
  ArrowLeft,
  Bell,
  ChevronRight,
  Copy,
  EyeOff,
  Globe,
  KeyRound,
  Link2,
  Lock,
  Palette,
  Puzzle,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { toast } from "@/components/dynamic-island-toast";
import { FazerOrbIcon } from "@/components/fazer-orb-icon";
import { Switch } from "@/components/ui/switch";
import { useNetworkMode } from "@/lib/network-mode-client";
import {
  useFloatingButton,
  useFloatingCompanion,
  useInExtensionFrame,
} from "@/lib/use-floating-button";
import { useLiveWallet } from "@/lib/use-live-wallet";
import { cn } from "@/lib/utils";
import { DangerZoneSection } from "./delete-account-wizard";
import { GoogleAccountRow } from "./google-account";
import { NetworkModeSection } from "./network-mode-section";
import { OrbWebsitesDrawer } from "./orb-websites-drawer";
import { PersonalizationSettings } from "./personalization-settings";
import { PlatformAccountRows } from "./platform-accounts";
import { Group, Row, RowIcon, Value } from "./rows";
import { PrivacySettings } from "./privacy-settings";
import { SecuritySettings } from "./security-settings";

export type SettingsSectionId =
  | "personalization"
  | "notifications"
  | "limits"
  | "spending"
  | "security"
  | "privacy"
  | "accounts"
  | "wallet"
  | "extension";

export const SETTINGS_MENU: {
  id: SettingsSectionId;
  label: string;
  icon: LucideIcon;
}[] = [
  { id: "personalization", label: "Personalization", icon: Palette },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "limits", label: "Limits & Approvals", icon: ShieldCheck },
  { id: "security", label: "Password & Security", icon: Lock },
  { id: "privacy", label: "Privacy", icon: EyeOff },
  { id: "accounts", label: "Connected Accounts", icon: Link2 },
  { id: "wallet", label: "Wallet & Keys", icon: KeyRound },
];

/** URL slugs for the dedicated /settings/<section> routes on the full-page experience. */
export const SETTINGS_SECTION_SLUG: Record<SettingsSectionId, string> = {
  personalization: "personalization",
  notifications: "notifications",
  limits: "approvals",
  spending: "approvals",
  security: "security",
  privacy: "privacy",
  accounts: "accounts",
  wallet: "wallet",
  extension: "extension",
};

/** Reverse map for parsing /settings/<slug>; legacy slugs land on their canonical section. */
export const SETTINGS_SLUG_SECTION: Record<string, SettingsSectionId> = {
  personalization: "personalization",
  notifications: "notifications",
  approvals: "limits",
  limits: "limits",
  spending: "limits",
  security: "security",
  password: "security",
  passkeys: "security",
  "2fa": "security",
  "2sv": "security",
  privacy: "privacy",
  accounts: "accounts",
  wallet: "wallet",
  extension: "extension",
};

export const settingsSectionPath = (id: SettingsSectionId): string =>
  `/settings/${SETTINGS_SECTION_SLUG[id]}`;

function WalletKeysRows() {
  const { remote } = useLiveWallet({ includeMultiChain: false, includeNotifications: false, subscribeStream: false });
  const [networkMode] = useNetworkMode();
  const wallet = remote.status === "ready" ? remote.data.wallet : null;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyAddress() {
    if (!wallet?.address) return;
    try {
      await navigator.clipboard.writeText(wallet.address);
      setCopied(true);
      toast.success("Wallet address copied");
    } catch {
      toast.error("Couldn't copy. Select the address and copy it instead.");
    }
  }

  return (
    <>
      <Row
        icon={<RowIcon icon={ShieldCheck} />}
        label="Key Management"
        end={<Value>{networkMode === "testnet" ? "Circle" : "Coinbase CDP"}</Value>}
      />
      {wallet?.address ? (
        <Row
          icon={<RowIcon icon={KeyRound} />}
          label="Wallet Address"
          end={
            <button
              type="button"
              onClick={copyAddress}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-[12.5px] font-semibold text-foreground transition-colors hover:bg-muted/60 cursor-pointer"
              aria-label={`Copy wallet address ${wallet.address}`}
            >
              <span className="fazer-mono">{wallet.address.slice(0, 6)}...{wallet.address.slice(-4)}</span>
              <Copy className="size-3.5" aria-hidden="true" />
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          }
        />
      ) : null}
    </>
  );
}

function ExtensionSettingsRows() {
  const floating = useFloatingButton();
  const companion = useFloatingCompanion();
  const [orbOpen, setOrbOpen] = useState(false);
  return (
    <>
      {floating.visible !== null ? (
        <Row
          icon={<FazerOrbIcon size="sm" />}
          plainIcon
          label="Floating Orb"
          end={
            <Switch
              checked={floating.visible}
              onCheckedChange={floating.set}
              aria-label="Floating Orb"
            />
          }
        />
      ) : null}
      {companion.companion !== null ? (
        <Row
          icon={<RowIcon icon={Puzzle} />}
          plainIcon
          label="Companion"
          end={
            <div
              role="radiogroup"
              aria-label="Companion style"
              className="inline-flex items-center rounded-full bg-muted p-0.5 border border-border/50"
            >
              {(["orb", "mika"] as const).map((option) => {
                const active = companion.companion === option;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => companion.set(option)}
                    className={cn(
                      "px-3 h-7 rounded-full text-[12px] font-semibold transition-all cursor-pointer select-none",
                      active
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {option === "orb" ? "Orb" : "Mika"}
                  </button>
                );
              })}
            </div>
          }
        />
      ) : null}
      <button
        type="button"
        onClick={() => setOrbOpen(true)}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/40 active:bg-muted/60 transition-colors cursor-pointer select-none"
      >
        <span className="flex items-center gap-3 min-w-0">
          <RowIcon icon={Globe} />
          <span className="text-[15px] font-medium text-foreground truncate">Orb Websites</span>
        </span>
        <ChevronRight className="size-4 text-muted-foreground/70 shrink-0" aria-hidden="true" />
      </button>
      <OrbWebsitesDrawer isOpen={orbOpen} onClose={() => setOrbOpen(false)} />
    </>
  );
}

export function SettingsContent({
  activeSection,
  onSelectSection,
}: {
  activeSection: SettingsSectionId | null;
  onSelectSection: (section: SettingsSectionId | null) => void;
}) {
  const inExtensionFrame = useInExtensionFrame();
  return (
    <AnimatePresence mode="wait" initial={false}>
      {activeSection === null ? (
        <motion.div
          key="settings-menu"
          initial={{ opacity: 0, x: -10 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -10 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          className="space-y-7"
        >
          <ul className="surface fazer-divide overflow-hidden rounded-[24px]">
            {SETTINGS_MENU.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onSelectSection(item.id)}
                    className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-muted/40 active:bg-muted/60 transition-colors cursor-pointer select-none"
                  >
                    <span className="flex items-center gap-3.5 min-w-0">
                      <Icon
                        className="size-[19px] text-foreground/85 shrink-0 stroke-[1.75]"
                        aria-hidden="true"
                      />
                      <span className="text-[15px] font-medium text-foreground truncate">
                        {item.label}
                      </span>
                    </span>
                    <ChevronRight
                      className="size-4 text-muted-foreground/70 shrink-0"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
            {inExtensionFrame ? (
              <li key="extension">
                <button
                  type="button"
                  onClick={() => onSelectSection("extension")}
                  className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-muted/40 active:bg-muted/60 transition-colors cursor-pointer select-none"
                >
                  <span className="flex items-center gap-3.5 min-w-0">
                    <Puzzle
                      className="size-[19px] text-foreground/85 shrink-0 stroke-[1.75]"
                      aria-hidden="true"
                    />
                    <span className="text-[15px] font-medium text-foreground truncate">
                      Extension
                    </span>
                  </span>
                  <ChevronRight
                    className="size-4 text-muted-foreground/70 shrink-0"
                    aria-hidden="true"
                  />
                </button>
              </li>
            ) : null}
          </ul>

          <NetworkModeSection />

          <DangerZoneSection />
        </motion.div>
      ) : (
        <motion.div
          key={`settings-section-${activeSection}`}
          initial={{ opacity: 0, x: 12 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 12 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          className="space-y-5"
        >
          <button
            type="button"
            onClick={() => onSelectSection(null)}
            className="inline-flex items-center gap-2 px-3.5 h-9 rounded-full border border-border bg-card hover:bg-muted/60 text-[13px] font-semibold text-foreground transition-colors cursor-pointer"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>All Settings</span>
          </button>

          {activeSection === "personalization" ? (
            <Group id="personalization" title="Personalization">
              <PersonalizationSettings section="appearance" />
            </Group>
          ) : activeSection === "notifications" ? (
            <Group id="notifications" title="Notifications">
              <PersonalizationSettings section="notifications" />
            </Group>
          ) : activeSection === "limits" || activeSection === "spending" ? (
            // Limits & Approvals keeps spending rules; the old Spending deep-link lands here too.
            <SecuritySettings section="spending" onOpenAccounts={() => onSelectSection("accounts")} />
          ) : activeSection === "security" ? (
            <SecuritySettings section="approvals" onOpenAccounts={() => onSelectSection("accounts")} />
          ) : activeSection === "privacy" ? (
            <PrivacySettings />
          ) : activeSection === "accounts" ? (
            <Group id="accounts" title="Connected Accounts">
              <GoogleAccountRow />
              <PlatformAccountRows />
            </Group>
          ) : activeSection === "extension" ? (
            <Group id="extension" title="Extension">
              <ExtensionSettingsRows />
            </Group>
          ) : (
            <Group id="wallet" title="Wallet & Keys">
              <WalletKeysRows />
            </Group>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
