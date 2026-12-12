"use client";

import Image from "next/image";
import { useLayoutEffect, useRef, useState } from "react";
import { Puzzle, RotateCw, ArrowLeft, ArrowRight, Lock } from "lucide-react";
import { cn } from "@/lib/utils";

/** Physical hardware finishes. These are device materials, not brand colors, so they live in one place. */
const HARDWARE = {
  titaniumRim: "linear-gradient(145deg,#d9dbe0 0%,#8d9099 22%,#5d6069 50%,#9a9da5 78%,#e2e4e8 100%)",
  titaniumRimDark: "linear-gradient(145deg,#6b6e77 0%,#3b3e46 30%,#2a2c32 55%,#4a4d55 80%,#7a7d86 100%)",
  bezel: "#0b0b0d",
  button: "linear-gradient(90deg,#55585f,#8e9199,#55585f)",
  aluminumLid: "linear-gradient(180deg,#2b2d33 0%,#1d1f24 100%)",
  aluminumDeck: "linear-gradient(180deg,#e3e5e9 0%,#c6c9cf 45%,#9ea2a9 100%)",
  aluminumDeckDark: "linear-gradient(180deg,#5a5d64 0%,#3d4046 50%,#26282d 100%)",
  hinge: "linear-gradient(180deg,#9a9da4,#6c6f76)",
  camera: "#1f2128",
} as const;

/**
 * Every outer radius is derived as inner radius + padding so the curves stay concentric.
 * Units are CSS pixels at the frame's native size.
 */
export const FRAME_GEOMETRY = (() => {
  const iphoneScreenRadius = 44;
  const iphoneBezel = 10;
  const iphoneRim = 1.5;
  const iphoneBezelRadius = iphoneScreenRadius + iphoneBezel;
  const macScreenRadius = 10;
  const macBezel = 10;
  const browserContentRadius = 12;
  const browserPadding = 0;
  return {
    iphone: {
      width: 300,
      aspect: 874 / 402,
      logical: { width: 402, height: 874 },
      screenRadius: iphoneScreenRadius,
      bezel: iphoneBezel,
      bezelRadius: iphoneBezelRadius,
      rim: iphoneRim,
      outerRadius: iphoneBezelRadius + iphoneRim,
    },
    macbook: {
      logicalWidth: 1180,
      logicalHeight: 738,
      logical: { width: 1440, height: 900 },
      screenRadius: macScreenRadius,
      bezel: macBezel,
      bezelTop: macBezel + 2,
      lidRadius: macScreenRadius + macBezel,
    },
    browser: {
      logicalWidth: 1180,
      logicalHeight: 760,
      logical: { width: 1280, height: 800 },
      chromeHeight: 84,
      contentRadius: browserContentRadius,
      padding: browserPadding,
      outerRadius: browserContentRadius + browserPadding,
      popup: { width: 380, height: 600, radius: 12 },
      sidePanelWidth: 400,
    },
  } as const;
})();

/** Scales fixed-size logical content to its container so desktop UIs stay crisp instead of reflowing. */
export function useFitScale(logicalWidth: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setScale(el.clientWidth / logicalWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [logicalWidth]);
  return { ref, scale };
}

function ScaledViewport({
  logicalWidth,
  logicalHeight,
  className,
  children,
}: {
  logicalWidth: number;
  logicalHeight: number;
  className?: string;
  children: React.ReactNode;
}) {
  const { ref, scale } = useFitScale(logicalWidth);
  return (
    <div
      ref={ref}
      className={cn("relative w-full overflow-hidden", className)}
      style={{ aspectRatio: `${logicalWidth} / ${logicalHeight}` }}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          width: logicalWidth,
          height: logicalHeight,
          transform: `scale(${scale || 1})`,
          visibility: scale ? "visible" : "hidden",
        }}
      >
        {children}
      </div>
    </div>
  );
}

const PAINT_CONTAINED: React.CSSProperties = { isolation: "isolate", transform: "translateZ(0)", contain: "paint" };

function StatusBar({ tone = "auto" }: { tone?: "auto" | "light" }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "absolute inset-x-0 top-0 z-30 flex h-[46px] items-center justify-between px-[26px] pt-[6px] text-[13px] font-semibold tracking-tight",
        tone === "light" ? "text-white" : "text-foreground",
      )}
    >
      <span className="w-[54px] text-center">9:41</span>
      <span className="flex items-center gap-[5px]">
        <svg viewBox="0 0 18 12" className="h-[10px] w-[16px]" fill="currentColor">
          <rect x="0" y="8" width="3" height="4" rx="1" />
          <rect x="5" y="5.5" width="3" height="6.5" rx="1" />
          <rect x="10" y="3" width="3" height="9" rx="1" />
          <rect x="15" y="0" width="3" height="12" rx="1" />
        </svg>
        <svg viewBox="0 0 16 12" className="h-[10px] w-[14px]" fill="currentColor">
          <path d="M8 2.2c2.3 0 4.4.9 6 2.4l1.2-1.3A10.3 10.3 0 0 0 8 .4C5.2.4 2.7 1.5.8 3.3L2 4.6a8.5 8.5 0 0 1 6-2.4Zm0 3.6c1.3 0 2.5.5 3.4 1.3l1.2-1.3A6.6 6.6 0 0 0 8 4c-1.8 0-3.4.7-4.6 1.8l1.2 1.3c.9-.8 2.1-1.3 3.4-1.3Zm0 3.6c-.6 0-1.1.2-1.5.6L8 11.6l1.5-1.6c-.4-.4-.9-.6-1.5-.6Z" />
        </svg>
        <span className="relative inline-flex h-[11px] w-[23px] items-center rounded-[3.5px] border border-current/40 p-[1.5px]">
          <span className="h-full w-[78%] rounded-[1.5px] bg-current" />
          <span className="absolute -right-[3px] top-1/2 h-[4px] w-[1.5px] -translate-y-1/2 rounded-r-sm bg-current/40" />
        </span>
      </span>
    </div>
  );
}

/** iPhone 16 Pro: titanium rim, uniform black bezel, Dynamic Island, concentric corners. */
export function IphoneFrame({
  children,
  statusTone = "auto",
  width,
  className,
  testId,
}: {
  children?: React.ReactNode;
  statusTone?: "auto" | "light";
  width?: number;
  className?: string;
  testId?: string;
}) {
  const g = FRAME_GEOMETRY.iphone;
  const frameWidth = width ?? g.width;
  const scale = frameWidth / g.width;
  const screenWidth = frameWidth - 2 * (g.bezel + g.rim);
  const island = { w: Math.round(screenWidth * 0.31), h: Math.round(screenWidth * 0.095), top: Math.round(screenWidth * 0.03) };
  const buttons = [
    { side: "left", top: 108, h: 26 },
    { side: "left", top: 150, h: 46 },
    { side: "left", top: 206, h: 46 },
    { side: "right", top: 168, h: 70 },
  ] as const;

  return (
    <div
      data-testid={testId}
      className={cn("relative mx-auto shrink-0", className)}
      style={{ width: frameWidth, aspectRatio: `402 / 874` }}
    >
      {buttons.map((b) => (
        <span
          key={`${b.side}-${b.top}`}
          aria-hidden="true"
          className="absolute w-[3px] rounded-full"
          style={{ top: b.top * scale, height: b.h * scale, [b.side]: -2, background: HARDWARE.button }}
        />
      ))}
      <div
        className="relative h-full w-full shadow-[0_2px_4px_rgba(13,16,23,0.08),0_24px_48px_-12px_rgba(13,16,23,0.22),0_50px_90px_-30px_rgba(13,16,23,0.28)] dark:shadow-[0_2px_4px_rgba(0,0,0,0.4),0_28px_60px_-14px_rgba(0,0,0,0.7)]"
        style={{ borderRadius: g.outerRadius, padding: g.rim }}
      >
        <span aria-hidden="true" className="absolute inset-0 dark:hidden" style={{ borderRadius: g.outerRadius, background: HARDWARE.titaniumRim }} />
        <span aria-hidden="true" className="absolute inset-0 hidden dark:block" style={{ borderRadius: g.outerRadius, background: HARDWARE.titaniumRimDark }} />
        <div className="relative h-full w-full" style={{ borderRadius: g.bezelRadius, padding: g.bezel, background: HARDWARE.bezel }}>
          <div
            className="relative h-full w-full overflow-hidden bg-background text-foreground"
            style={{ borderRadius: g.screenRadius, ...PAINT_CONTAINED }}
          >
            <StatusBar tone={statusTone} />
            <span
              aria-hidden="true"
              className="absolute left-1/2 z-40 -translate-x-1/2 rounded-full bg-black"
              style={{ top: island.top, width: island.w, height: island.h }}
            />
            {children}
            <span aria-hidden="true" className="pointer-events-none absolute bottom-[7px] left-1/2 z-40 h-[4px] w-[34%] -translate-x-1/2 rounded-full bg-foreground/80" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** MacBook Pro: equal-radius lid on all four corners, centered camera housing, aluminum deck. */
export function MacBookFrame({ children, className, testId }: { children?: React.ReactNode; className?: string; testId?: string }) {
  const g = FRAME_GEOMETRY.macbook;
  return (
    <div data-testid={testId} className={cn("relative mx-auto w-full max-w-[880px]", className)}>
      <div
        className="relative mx-auto w-[89%] shadow-[0_0_0_1px_rgba(255,255,255,0.06)_inset,0_30px_60px_-24px_rgba(13,16,23,0.35)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)_inset,0_30px_70px_-24px_rgba(0,0,0,0.8)]"
        style={{
          borderRadius: g.lidRadius,
          padding: `${g.bezelTop}px ${g.bezel}px ${g.bezel}px`,
          background: HARDWARE.aluminumLid,
        }}
      >
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-0 z-10 flex h-[12px] w-[96px] -translate-x-1/2 items-center justify-center rounded-b-[8px]"
          style={{ background: HARDWARE.bezel }}
        >
          <span className="size-[4px] rounded-full ring-1 ring-white/10" style={{ background: HARDWARE.camera }} />
        </span>
        <div className="relative overflow-hidden bg-background text-foreground" style={{ borderRadius: g.screenRadius, ...PAINT_CONTAINED }}>
          <ScaledViewport logicalWidth={g.logicalWidth} logicalHeight={g.logicalHeight}>
            {children}
          </ScaledViewport>
        </div>
      </div>
      <div aria-hidden="true" className="relative mx-auto h-[6px] w-[89%]" style={{ background: HARDWARE.hinge, borderRadius: "0 0 3px 3px" }} />
      <div aria-hidden="true" className="relative mx-auto h-[14px] w-full">
        <span className="absolute inset-0 dark:hidden" style={{ background: HARDWARE.aluminumDeck, borderRadius: "2px 2px 14px 14px" }} />
        <span className="absolute inset-0 hidden dark:block" style={{ background: HARDWARE.aluminumDeckDark, borderRadius: "2px 2px 14px 14px" }} />
        <span className="absolute left-1/2 top-0 h-[5px] w-[15%] -translate-x-1/2 rounded-b-[6px] bg-black/15 dark:bg-black/35" />
      </div>
      <div
        aria-hidden="true"
        className="mx-auto h-[22px] w-[92%] -translate-y-[6px]"
        style={{ background: "radial-gradient(50% 60% at 50% 0%, rgba(13,16,23,0.22), transparent 70%)" }}
      />
    </div>
  );
}

export type BrowserMode = "popup" | "sidepanel";

/** Chrome window with the Fazer extension anchored as a toolbar popup or docked Side Panel. */
export function BrowserFrame({
  page,
  extension,
  panel,
  mode,
  extensionOpen,
  onToolbarIcon,
  className,
  testId,
}: {
  page: React.ReactNode;
  extension?: React.ReactNode;
  panel?: React.ReactNode;
  mode?: BrowserMode;
  extensionOpen?: boolean;
  onToolbarIcon?: () => void;
  className?: string;
  testId?: string;
}) {
  const g = FRAME_GEOMETRY.browser;
  const extensionContent = extension ?? panel;
  const browserMode = mode ?? "sidepanel";
  const open = extensionOpen ?? true;
  return (
    <div
      data-testid={testId}
      className={cn(
        "relative w-full overflow-hidden border border-border bg-card shadow-[0_2px_4px_rgba(13,16,23,0.05),0_30px_70px_-24px_rgba(13,16,23,0.25)] dark:shadow-[0_30px_80px_-24px_rgba(0,0,0,0.75)]",
        className,
      )}
      style={{ borderRadius: g.outerRadius, ...PAINT_CONTAINED }}
    >
      <ScaledViewport logicalWidth={g.logicalWidth} logicalHeight={g.logicalHeight}>
        <div className="flex h-full w-full flex-col">
          <div className="flex h-[40px] items-end gap-3 bg-muted px-4" aria-hidden="true">
            <div className="flex h-full items-center gap-[8px]">
              <span className="size-[12px] rounded-full bg-foreground/20" />
              <span className="size-[12px] rounded-full bg-foreground/20" />
              <span className="size-[12px] rounded-full bg-foreground/20" />
            </div>
            <div className="ml-4 flex h-[32px] w-[220px] items-center gap-2 rounded-t-[10px] bg-card px-3 text-[12.5px] font-medium text-foreground">
              <Image src="/brand/x.svg" alt="" width={14} height={14} className="size-[14px]" />
              <span>Maya (@maya_design) / X</span>
            </div>
          </div>
          <div className="flex h-[44px] items-center gap-3 border-b border-border bg-card px-4">
            <ArrowLeft className="size-4 text-muted-foreground" aria-hidden="true" />
            <ArrowRight className="size-4 text-muted-foreground/50" aria-hidden="true" />
            <RotateCw className="size-4 text-muted-foreground" aria-hidden="true" />
            <div className="flex h-[30px] flex-1 items-center gap-2 rounded-full bg-muted px-4 text-[13px] text-muted-foreground">
              <Lock className="size-3.5" aria-hidden="true" />
              <span className="text-foreground">x.com</span>
              <span>/maya_design</span>
            </div>
            <Puzzle className="size-4 text-muted-foreground" aria-hidden="true" />
            <button
              type="button"
              onClick={onToolbarIcon}
              aria-label="Fazer extension"
              aria-pressed={open}
              className={cn(
                "grid size-[30px] cursor-pointer place-items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                open ? "bg-muted" : "hover:bg-muted",
              )}
            >
              <Image src="/brand/fazer-icon-3d.svg?v=2" alt="" width={18} height={18} className="size-[18px] rounded-[5px]" />
            </button>
          </div>
          <div className="relative flex min-h-0 flex-1">
            <div className="relative min-w-0 flex-1 overflow-hidden bg-background">{page}</div>
            {browserMode === "sidepanel" ? (
              <div
                className={cn(
                  "h-full shrink-0 overflow-hidden border-l border-border bg-background transition-[width] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]",
                )}
                style={{ width: open ? g.sidePanelWidth : 0 }}
              >
                <div className="h-full" style={{ width: g.sidePanelWidth }}>
                  {extensionContent}
                </div>
              </div>
            ) : (
              <div
                className={cn(
                  "absolute right-[14px] top-[8px] z-20 origin-top-right transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                  open ? "scale-100 opacity-100" : "pointer-events-none scale-95 opacity-0",
                )}
              >
                <span aria-hidden="true" className="absolute -top-[6px] right-[10px] size-3 rotate-45 border-l border-t fazer-hairline bg-background" />
                <div
                  className="overflow-hidden border border-border bg-background shadow-[0_20px_50px_-12px_rgba(13,16,23,0.35)] dark:shadow-[0_20px_50px_-12px_rgba(0,0,0,0.8)]"
                  style={{ width: g.popup.width, height: g.popup.height - 40, borderRadius: g.popup.radius }}
                >
                  {extensionContent}
                </div>
              </div>
            )}
          </div>
        </div>
      </ScaledViewport>
    </div>
  );
}
