"use client";

import { AnimatePresence, motion } from "motion/react";
import Image from "next/image";
import { useId, useState } from "react";
import { BadgeCheck, CalendarDays, MapPin } from "lucide-react";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/utils";
import { DemoWalletApp } from "./demo-wallet";
import { BrowserFrame, IphoneFrame, MacBookFrame, type BrowserMode } from "./device-frames";

const EASE = [0.16, 1, 0.3, 1] as const;
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

type Surface = "web" | "extension" | "telegram";

const SURFACES = [
  { id: "web", label: "Web", title: "The full wallet.", body: "Send, bridge, and earn from fazer.pro." },
  { id: "extension", label: "Extension", title: "Pay from any profile.", body: "A Pay button beside Follow, verified in the Side Panel." },
  { id: "telegram", label: "Telegram", title: "Native in Telegram.", body: "Open @Usefazer_Bot or type /pay in any chat." },
] as const;

function PillToggle<T extends string>({
  options,
  value,
  onChange,
  label,
  testIdPrefix,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  testIdPrefix: string;
}) {
  const layoutId = useId();
  return (
    <div role="tablist" aria-label={label} className="inline-flex items-center gap-1 rounded-full border border-border bg-card p-1 shadow-2xs">
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={`${testIdPrefix}-${o.id}`}
            onClick={() => onChange(o.id)}
            className={cn(
              "relative h-9 cursor-pointer rounded-full px-4 text-[13.5px] font-semibold transition-colors sm:px-5",
              active ? "text-white" : "text-muted-foreground hover:text-foreground",
              FOCUS,
            )}
          >
            {active ? (
              <motion.span layoutId={layoutId} className="absolute inset-0 rounded-full bg-theme-btn" transition={{ type: "spring", stiffness: 460, damping: 38 }} />
            ) : null}
            <span className="relative">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function SocialProfilePage({ onPay, paid }: { onPay: () => void; paid: boolean }) {
  return (
    <div className="mx-auto h-full max-w-[600px] border-x border-border bg-card text-foreground">
      <div className="h-[150px] bg-gradient-to-br from-[#0052FF]/15 via-muted to-muted/60" />
      <div className="px-5">
        <div className="-mt-[46px] flex items-end justify-between">
          <span className="grid size-[92px] place-items-center rounded-full border-4 border-card bg-theme-btn text-[34px] font-bold text-white">M</span>
          <div className="mb-1 flex items-center gap-2">
            <button
              type="button"
              onClick={onPay}
              data-testid="demo-extension-pay"
              className={cn(
                "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-theme-btn px-4 text-[14px] font-bold text-white transition-opacity hover:opacity-95",
                FOCUS,
              )}
            >
              <Image src="/brand/fazer-icon-3d.svg?v=2" alt="" width={16} height={16} className="size-4 rounded-[4px]" />
              {paid ? "Pay again" : "Pay"}
            </button>
            <span className="inline-flex h-9 items-center rounded-full bg-foreground px-4 text-[14px] font-bold text-background">Follow</span>
          </div>
        </div>
        <p className="mt-3 flex items-center gap-1 text-[20px] font-extrabold">
          Maya <BadgeCheck className="size-5 text-primary" aria-hidden="true" />
        </p>
        <p className="text-[14px] text-muted-foreground">@maya_design</p>
        <p className="mt-3 text-[15px]">Product designer. Making money feel human.</p>
        <div className="mt-3 flex gap-4 text-[13.5px] text-muted-foreground">
          <span className="inline-flex items-center gap-1"><MapPin className="size-4" aria-hidden="true" /> Lisbon</span>
          <span className="inline-flex items-center gap-1"><CalendarDays className="size-4" aria-hidden="true" /> Joined 2019</span>
        </div>
        <div className="mt-3 flex gap-4 text-[13.5px]">
          <span><strong className="font-bold text-foreground">418</strong> <span className="text-muted-foreground">Following</span></span>
          <span><strong className="font-bold text-foreground">14.2K</strong> <span className="text-muted-foreground">Followers</span></span>
        </div>
        <div className="mt-5 border-t fazer-hairline pt-4">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-theme-btn text-[14px] font-bold text-white">M</span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-1.5 text-[14px]">
                <span className="font-bold text-foreground">Maya</span>
                <span className="text-muted-foreground">@maya_design · 2h</span>
              </div>
              <p className="text-[14.5px] leading-snug text-foreground/90">
                Shipping the new Base wallet icon set tonight. Hit Pay above if you want the Figma pack early.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Chrome window with a real Pay button that opens the Fazer Popup or Side Panel. */
export function ExtensionShowcase() {
  const [mode, setMode] = useState<BrowserMode>("sidepanel");
  const [open, setOpen] = useState(true);
  const [session, setSession] = useState(0);

  const openPay = () => {
    setSession((n) => n + 1);
    setOpen(true);
  };

  return (
    <div className="space-y-5">
      <div className="flex justify-center">
        <PillToggle
          label="Extension surface"
          testIdPrefix="extension-mode"
          options={[
            { id: "popup", label: "Popup" },
            { id: "sidepanel", label: "Side Panel" },
          ]}
          value={mode}
          onChange={(m) => setMode(m)}
        />
      </div>
      <div className="hidden sm:block">
        <BrowserFrame
          testId="extension-mockup"
          mode={mode}
          extensionOpen={open}
          onToolbarIcon={() => (open ? setOpen(false) : openPay())}
          page={<SocialProfilePage onPay={openPay} paid={session > 0} />}
          extension={<DemoWalletApp key={`${mode}-${session}`} surface="extension" initialView="send" recipient="@maya_design" />}
        />
      </div>
      <div className="mx-auto w-full max-w-[380px] overflow-hidden rounded-[24px] border border-border bg-background shadow-[0_24px_60px_-24px_rgba(13,16,23,0.25)] sm:hidden" style={{ height: 560 }}>
        <DemoWalletApp key={`m-${mode}`} surface="extension" initialView="send" recipient="@maya_design" />
      </div>
    </div>
  );
}

/** One wallet across Web, Chrome, and Telegram, each a live interactive device. */
export function SurfaceShowcase() {
  const [surface, setSurface] = useState<Surface>("web");
  const reduce = useReducedMotion();
  const active = SURFACES.find((s) => s.id === surface)!;

  return (
    <div className="space-y-10">
      <div className="flex flex-col items-center gap-5">
        <PillToggle label="Surface" testIdPrefix="surface" options={SURFACES} value={surface} onChange={setSurface} />
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={surface}
            initial={reduce ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{ duration: 0.25, ease: EASE }}
            className="text-center"
          >
            <h3 className="text-[22px] font-semibold tracking-[-0.03em] text-foreground sm:text-[26px]">{active.title}</h3>
            <p className="mt-1.5 text-[15px] text-muted-foreground">{active.body}</p>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="relative grid min-h-[680px] place-items-center sm:min-h-[560px] lg:min-h-[640px]">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={surface}
            initial={reduce ? false : { opacity: 0, scale: 0.985, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.985, y: -10 }}
            transition={{ duration: 0.4, ease: EASE }}
            className="w-full"
          >
            {surface === "web" ? (
              <>
                <div className="hidden sm:block">
                  <MacBookFrame testId="surface-web-device">
                    <DemoWalletApp surface="desktop" />
                  </MacBookFrame>
                </div>
                <div className="sm:hidden">
                  <IphoneFrame statusTone="light">
                    <DemoWalletApp surface="phone" />
                  </IphoneFrame>
                </div>
              </>
            ) : surface === "extension" ? (
              <ExtensionShowcase />
            ) : (
              <IphoneFrame testId="iphone-mockup-tma">
                <DemoWalletApp surface="tma" />
              </IphoneFrame>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
