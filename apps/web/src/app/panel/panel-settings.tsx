"use client";

import { AppWindow, ArrowLeft, ArrowUpRight, ChevronRight, KeyRound, Move, Palette, ShieldCheck, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useExtensionMode, useFloatingButton, type ExtensionMode } from "@/lib/use-floating-button";

function RowIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-muted text-foreground">
      <Icon className="size-[18px]" strokeWidth={2} />
    </span>
  );
}

/** One grouped settings card, in the iOS-style grouped-list aesthetic the mobile settings use. */
function SettingsGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="px-5 pb-2 text-[13px] font-medium text-muted-foreground">{title}</h2>
      <div className="surface fazer-divide overflow-hidden rounded-[22px]">{children}</div>
    </section>
  );
}

function ControlRow({
  icon,
  label,
  control,
  labelledBy,
}: {
  icon: LucideIcon;
  label: string;
  control: React.ReactNode;
  labelledBy: string;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <RowIcon icon={icon} />
      <p id={labelledBy} className="min-w-0 flex-1 truncate text-[14px] font-semibold tracking-[-0.01em]">
        {label}
      </p>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

/** A compact row that opens a deeper settings surface on Fazer in a tab of its own. */
function LinkRow({ icon, label, href }: { icon: LucideIcon; label: string; href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener" className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
      <RowIcon icon={icon} />
      <p className="min-w-0 flex-1 truncate text-[14px] font-semibold tracking-[-0.01em]">{label}</p>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
    </a>
  );
}

/**
 * The extension's own controls: its floating wallet button, and the display mode picking which single
 * surface the wallet opens in - the in-page floating window or the toolbar popup, never both at once.
 * Shows only once the extension answers, so outside the extension there's no group at all.
 */
function ExtensionControls() {
  const floating = useFloatingButton();
  const extensionMode = useExtensionMode();
  if (floating.visible === null && extensionMode.mode === null) return null;
  return (
    <SettingsGroup title="Extension">
      {extensionMode.mode !== null ? (
        <ControlRow
          icon={AppWindow}
          label="Extension Mode"
          labelledBy="extension-mode"
          control={
            <Select value={extensionMode.mode} onValueChange={(value) => extensionMode.set(value as ExtensionMode)}>
              <SelectTrigger aria-label="Extension Mode" className="h-9 rounded-full px-4 border border-border/80 bg-muted/60 hover:bg-muted text-[13.5px] font-semibold shadow-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end" className="rounded-[28px] border-border bg-card p-2 min-w-[145px] shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)]">
                <SelectItem value="floating" className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium">Floating</SelectItem>
                <SelectItem value="popup" className="rounded-[20px] text-[13.5px] py-2.5 px-3.5 cursor-pointer focus:bg-muted font-medium">Popup</SelectItem>
              </SelectContent>
            </Select>
          }
        />
      ) : null}
      {floating.visible !== null ? (
        <ControlRow
          icon={Move}
          label="Floating button"
          labelledBy="floating-button"
          control={<Switch checked={floating.visible} onCheckedChange={floating.set} aria-labelledby="floating-button" />}
        />
      ) : null}
    </SettingsGroup>
  );
}

/**
 * Settings in the panel, trimmed to what belongs in a compact extension surface: the extension's own
 * controls inline, and clean link rows into the full settings on Fazer for everything deeper.
 */
export function PanelSettings({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex flex-1 flex-col pt-1">
      <div className="flex items-center gap-1.5">
        <Button variant="ghost" size="icon-sm" className="-ml-1.5 rounded-full" onClick={onBack} aria-label="Back to your wallet">
          <ArrowLeft aria-hidden="true" />
        </Button>
        <h1 className="text-[17px] font-semibold tracking-[-0.02em]">Settings</h1>
      </div>

      <div className="mt-4 space-y-5">
        <ExtensionControls />
        <SettingsGroup title="Account & Security">
          <LinkRow icon={ShieldCheck} label="Limits & Approvals" href="/settings#spending" />
          <LinkRow icon={KeyRound} label="Password & Security" href="/settings#login-protection" />
          <LinkRow icon={Palette} label="Personalization" href="/settings#personalization" />
          <a
            href="/settings"
            target="_blank"
            rel="noopener"
            className="group flex items-center justify-center gap-1.5 px-4 py-3 text-[13px] font-semibold text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            Open full Settings on Fazer
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </a>
        </SettingsGroup>
      </div>
    </div>
  );
}
