"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { AnimatePresence, motion } from "motion/react";
import { useReducedMotion } from "@/lib/use-reduced-motion";
import { ChevronUp, Mic, MicOff, Phone, PhoneOff, Volume1, Volume2 } from "lucide-react";
import { useCall, type CallOutcome } from "./call-context";
import { ChatE2eePinWizard } from "../chat-e2ee-pin-wizard";
import {
  callRemainingSec,
  formatCallDuration,
  islandMode,
  isCallEndingSoon,
  islandStatusText,
  outcomeText,
  waveformBarLevel,
} from "./call-log";

/**
 * One morphing island for every call state, incoming banner, compact pill, expanded card and the
 * ended flash. The same frosted, theme-adaptive surface as the dynamic-island toasts: an inverted
 * black pill on porcelain pages is banned, and the surface carries no drop shadow at all.
 * Transform/opacity-only motion, and never a backdrop so the page stays usable.
 */

/** One Apple-like spring morphs every geometry change, barely any overshoot. */
const SPRING = {
  type: "spring",
  stiffness: 260,
  damping: 30,
  mass: 0.9,
} as const;
const FADE = { duration: 0.15 } as const;
/** Hangup exit: shrink to the pill, then slide up and out. */
const EXIT_EASE: [number, number, number, number] = [0.32, 0.72, 0, 1];
const BAR_COUNT = 5;

/**
 * Exactly three geometry presets, status copy NEVER changes the box size.
 * Mobile banners/cards span the viewport minus the 2.5 inset; desktop pins to 380.
 */
const SM = 640;
const GEOMETRY = {
  compact: {
    mobile: { width: 196, height: 38, borderRadius: 19 },
    desktop: { width: 220, height: 38, borderRadius: 19 },
  },
  banner: { height: 76, borderRadius: 28, desktopWidth: 380 },
  expanded: { height: 220, borderRadius: 32, desktopWidth: 380 },
} as const;
type IslandShape = keyof typeof GEOMETRY;

/** Viewport width for the mobile full-bleed presets (updates on resize/orientation). */
function useViewportWidth(): number {
  const [w, setW] = useState(() =>
    typeof window === "undefined" ? 390 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return w;
}

/** Status copy cross-fades inside the FIXED box: opacity + 4px y, ~180 ms. */
const CrossFadeText = memo(function CrossFadeText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <span
      className={`relative inline-flex min-w-0 max-w-full overflow-hidden ${className ?? ""}`}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.18 }}
          className="block truncate whitespace-nowrap"
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
});

/**
 * Live remote-audio waveform: bars move via direct style.transform writes, ~30 fps.
 * Level comes from WebRTC inbound-rtp stats, deliberately not an AudioContext analyser,
 * because an open AudioContext keeps the session in media mode and forces the call to
 * the loudspeaker on Android WebView / iOS WKWebView.
 */
const Waveform = memo(function Waveform({
  readLevel,
  active,
  muted,
  reducedMotion,
}: {
  readLevel: (() => Promise<number | null>) | null;
  active: boolean;
  muted: boolean;
  reducedMotion: boolean;
}) {
  const barsRef = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    const bars = barsRef.current;
    const flat = () => {
      for (const bar of bars) if (bar) bar.style.transform = "scaleY(0.12)";
    };
    if (!readLevel || !active || muted || reducedMotion) {
      flat();
      return;
    }
    let raf = 0;
    let last = 0;
    let lastPoll = 0;
    let level = 0;
    let alive = true;

    const tick = (ts: number) => {
      if (!alive) return;
      raf = requestAnimationFrame(tick);
      if (ts - last < 33) return; // ~30 fps cap
      last = ts;
      if (ts - lastPoll > 120) {
        lastPoll = ts;
        void readLevel().then((v) => {
          if (alive && typeof v === "number") level = v;
        });
      }
      for (let i = 0; i < BAR_COUNT; i++) {
        const bar = bars[i];
        if (bar)
          bar.style.transform = `scaleY(${waveformBarLevel(level, i, BAR_COUNT)})`;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      flat();
    };
  }, [readLevel, active, muted, reducedMotion]);

  return (
    <div className="flex items-center gap-[3px] h-4" aria-hidden="true">
      {Array.from({ length: BAR_COUNT }).map((_, i) => (
        <span
          key={i}
          ref={(el) => {
            barsRef.current[i] = el;
          }}
          className="w-[3px] h-4 rounded-full bg-[#30d158] will-change-transform"
          style={{ transform: "scaleY(0.12)" }}
        />
      ))}
    </div>
  );
});

/** The only piece that re-renders once per second. */
const CallTimer = memo(function CallTimer() {
  const { startedAtSec } = useCall();
  if (isCallEndingSoon(startedAtSec)) return <>{`${formatCallDuration(startedAtSec) ?? "0:00"} - ${callRemainingSec(startedAtSec)}s left`}</>;
  return <>{formatCallDuration(startedAtSec) ?? "0:00"}</>;
});

/** Vibrating pattern + title flash + system notification while the banner is up. All best-effort. */
function useIncomingNags(
  enabled: boolean,
  peerName: string | undefined,
  callId: string | undefined,
) {
  useEffect(() => {
    if (!enabled || !peerName) return;

    // Vibration: long-short-long, repeated while ringing.
    let vibrateTimer: ReturnType<typeof setInterval> | null = null;
    const nav = navigator as Navigator & { vibrate?: (p: number[]) => boolean };
    if (typeof nav.vibrate === "function") {
      nav.vibrate([400, 200, 400]);
      vibrateTimer = setInterval(() => nav.vibrate?.([400, 200, 400]), 1_600);
    }

    // Title flash only when the tab is hidden; restore on cleanup or when visible again.
    const originalTitle = document.title;
    let titleTimer: ReturnType<typeof setInterval> | null = null;
    let flip = false;
    const stopTitleFlash = () => {
      if (titleTimer) {
        clearInterval(titleTimer);
        titleTimer = null;
      }
      document.title = originalTitle;
    };
    const onVisibilityChange = () => {
      if (!document.hidden) stopTitleFlash();
    };
    if (document.hidden) {
      titleTimer = setInterval(() => {
        flip = !flip;
        document.title = flip ? `${peerName} calling...` : originalTitle;
      }, 1_200);
      document.addEventListener("visibilitychange", onVisibilityChange);
      if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted" &&
        callId
      ) {
        const n = new Notification("Incoming call", {
          body: `${peerName} · Fazer Audio`,
          tag: callId,
        });
        n.onclick = () => {
          n.close();
        };
      }
    }

    return () => {
      if (vibrateTimer) clearInterval(vibrateTimer);
      nav.vibrate?.([]);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stopTitleFlash();
    };
  }, [enabled, peerName, callId]);
}

const sharedBtn =
  "rounded-full flex items-center justify-center active:scale-95 transition-[transform,background-color] cursor-pointer select-none";

interface IslandBodyProps {
  mode: "incoming" | "outgoing" | "connecting" | "active" | "ended";
  expanded: boolean;
  peerName: string;
  peerHandle: string | undefined;
  peerAvatar: string | undefined;
  statusText: string;
  showTimer: boolean;
  reconnecting: boolean;
  dots: number;
  muted: boolean;
  speakerOn: boolean;
  readAudioLevel: (() => Promise<number | null>) | null;
  reducedMotion: boolean;
  outcome: CallOutcome | null;
  onExpand: () => void;
  onCollapse: () => void;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onCallAgain: () => void;
  onDismissOutcome: () => void;
  /** The island is currently the small pill, content must fit one 38px line. */
  compact?: boolean;
}

/** The rendered island subtree, memoized so provider ticks don't repaint it. */
const IslandBody = memo(function IslandBody(props: IslandBodyProps) {
  const { mode, expanded, peerName, peerAvatar } = props;

  const statusLine = props.showTimer ? (
    props.reconnecting ? (
      <>Reconnecting…</>
    ) : (
      <CallTimer />
    )
  ) : (
    <CrossFadeText text={props.statusText} />
  );

  if (expanded && mode !== "ended") {
    return (
      <>
        <button
          type="button"
          onClick={props.onCollapse}
          aria-label="Minimize call"
          className="absolute top-3 right-3 size-7 rounded-full bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/10 dark:hover:bg-white/15 flex items-center justify-center text-neutral-500 dark:text-white/70 transition-colors cursor-pointer"
        >
          <ChevronUp className="size-4" />
        </button>
        <div className="relative size-16 rounded-full overflow-hidden border border-black/10 dark:border-white/10">
          {peerAvatar ? (
            <Image
              src={peerAvatar}
              alt={peerName}
              width={64}
              height={64}
              className="size-full object-cover"
              unoptimized
            />
          ) : null}
        </div>
        <div className="text-center min-w-0">
          <p className="text-[16px] font-semibold truncate text-neutral-900 dark:text-white/90">
            {peerName}
          </p>
          <p
            className={`text-[12.5px] fazer-num ${props.reconnecting ? "text-[#30d158]" : "text-neutral-500 dark:text-white/50"}`}
          >
            {statusLine}
          </p>
        </div>
        {mode === "active" ? (
          <div className="flex items-center gap-1" aria-label="Call quality">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className={`size-1.5 rounded-full ${i < props.dots ? "bg-[#30d158]" : "bg-black/20 dark:bg-white/20"}`}
              />
            ))}
          </div>
        ) : null}
        {mode === "incoming" ? (
          <div className="flex items-center justify-center gap-10 pb-1">
            <button
              type="button"
              onClick={props.onDecline}
              aria-label="Decline"
              className={`${sharedBtn} size-12 bg-destructive hover:bg-destructive-hover text-white`}
            >
              <PhoneOff className="size-5" />
            </button>
            <button
              type="button"
              onClick={props.onAccept}
              aria-label="Accept"
              className={`${sharedBtn} size-12 bg-success hover:bg-success-hover text-white`}
            >
              <Phone className="size-5" />
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-5 pb-1">
            <button
              type="button"
              onClick={props.onToggleMute}
              aria-label={props.muted ? "Unmute" : "Mute"}
              className={`${sharedBtn} size-12 border ${props.muted ? "bg-theme-btn text-white border-transparent" : "bg-black/[0.06] text-neutral-800 border-black/[0.08] hover:bg-black/[0.1] dark:bg-white/10 dark:text-white dark:border-white/15 dark:hover:bg-white/15"}`}
            >
              {props.muted ? (
                <MicOff className="size-5" />
              ) : (
                <Mic className="size-5" />
              )}
            </button>
            <button
              type="button"
              onClick={props.onToggleSpeaker}
              aria-label={props.speakerOn ? "Speaker on" : "Speaker off"}
              aria-pressed={props.speakerOn}
              className={`${sharedBtn} size-12 border ${props.speakerOn ? "bg-theme-btn text-white border-transparent" : "bg-black/[0.06] text-neutral-800 border-black/[0.08] hover:bg-black/[0.1] dark:bg-white/10 dark:text-white dark:border-white/15 dark:hover:bg-white/15"}`}
            >
              {props.speakerOn ? <Volume2 className="size-5" /> : <Volume1 className="size-5" />}
            </button>
            <button
              type="button"
              onClick={props.onEnd}
              aria-label="End call"
              className={`${sharedBtn} size-12 bg-destructive hover:bg-destructive-hover text-white`}
            >
              <PhoneOff className="size-5" />
            </button>
          </div>
        )}
      </>
    );
  }

  if (mode === "incoming") {
    return (
      <>
        <button
          type="button"
          onClick={props.onExpand}
          className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
          aria-label="Show incoming call"
        >
          <span className="relative size-11 rounded-full overflow-hidden border border-black/10 dark:border-white/10 shrink-0">
            {peerAvatar ? (
              <Image
                src={peerAvatar}
                alt=""
                width={44}
                height={44}
                className="size-full object-cover"
                unoptimized
              />
            ) : null}
          </span>
          <span className="min-w-0">
            <span className="block text-[11.5px] truncate text-neutral-500 dark:text-white/50">Incoming call</span>
            <span className="block text-[14.5px] font-semibold truncate text-neutral-900 dark:text-white/90">
              {props.peerHandle ?? peerName}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={props.onDecline}
          aria-label="Decline"
          className={`${sharedBtn} size-11 bg-destructive hover:bg-destructive-hover text-white shrink-0`}
        >
          <PhoneOff className="size-[18px]" />
        </button>
        <button
          type="button"
          onClick={props.onAccept}
          aria-label="Accept"
          className={`${sharedBtn} size-11 bg-success hover:bg-success-hover text-white shrink-0`}
        >
          <Phone className="size-[18px]" />
        </button>
      </>
    );
  }

  if (mode === "ended" && props.outcome) {
    const o = props.outcome;
    if (props.compact) {
      return (
        <>
          <PhoneOff className="size-[14px] shrink-0 ml-1.5 text-destructive" />
          <span className="flex-1 min-w-0 text-[12.5px] font-medium fazer-num whitespace-nowrap truncate text-neutral-900 dark:text-white/90">
            {outcomeText(o)}
          </span>
        </>
      );
    }
    return (
      <>
        <span className="size-9 rounded-full bg-black/[0.06] dark:bg-white/10 flex items-center justify-center shrink-0">
          <Phone className="size-4 text-neutral-500 dark:text-white/70" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium truncate text-neutral-900 dark:text-white/90">
            {outcomeText(o)}
          </span>
          <span className="block text-[11px] text-neutral-500 dark:text-white/50 truncate">
            {o.peerName}
          </span>
        </span>
        {o.canCallAgain ? (
          <>
            <button
              type="button"
              onClick={props.onCallAgain}
              className="h-8 px-3.5 rounded-full bg-theme-btn text-white text-[12px] font-semibold active:scale-95 transition-transform cursor-pointer shrink-0"
            >
              Call again
            </button>
            <button
              type="button"
              onClick={props.onDismissOutcome}
              className="h-8 px-3.5 rounded-full bg-black/[0.06] text-neutral-800 hover:bg-black/[0.1] dark:bg-white/10 dark:text-white dark:hover:bg-white/15 text-[12px] font-medium active:scale-95 transition-transform cursor-pointer shrink-0"
            >
              Close
            </button>
          </>
        ) : null}
      </>
    );
  }

  // Compact live pill.
  return (
    <>
      {mode === "active" ? (
        <Phone
          className="size-[15px] shrink-0 ml-1 text-[#30d158] fill-[#30d158]"
          strokeWidth={0}
        />
      ) : (
        <span className="relative size-6 rounded-full overflow-hidden border border-black/10 dark:border-white/10 shrink-0">
          {peerAvatar ? (
            <Image
              src={peerAvatar}
              alt=""
              width={24}
              height={24}
              className="size-full object-cover"
              unoptimized
            />
          ) : null}
        </span>
      )}
      <span
        className={`flex-1 min-w-0 text-[12.5px] font-medium fazer-num whitespace-nowrap truncate ${props.reconnecting ? "text-[#30d158]" : mode === "active" && props.showTimer ? "text-[#30d158] font-semibold text-[14px]" : "text-neutral-900 dark:text-white/90"}`}
      >
        {statusLine}
      </span>
      {mode === "active" ? (
        <Waveform
          readLevel={props.readAudioLevel}
          active={!props.reconnecting}
          muted={props.muted}
          reducedMotion={props.reducedMotion}
        />
      ) : null}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          props.onEnd();
        }}
        aria-label="End call"
        className={`${sharedBtn} size-7 bg-destructive hover:bg-destructive-hover text-white shrink-0`}
      >
        <PhoneOff className="size-3.5" />
      </button>
    </>
  );
});

type IslandSurfaceProps = IslandBodyProps & {
  /** Exit animation finished, parent can drop the outcome and hide the island. */
  onExited: () => void;
};

/**
 * The morphing surface. It mounts fresh for every island appearance (the parent returns
 * null while hidden), so `booted` naturally resets per call: mount = compact pill that
 * fades/rises in, geometry morphs after a ~120 ms beat. Every later shape change,
 * status flips and tap expand/collapse, springs between the three fixed presets.
 */
const IslandSurface = memo(function IslandSurface(props: IslandSurfaceProps) {
  const { mode, expanded, reducedMotion } = props;
  const vw = useViewportWidth();
  const desktop = vw >= SM;
  const mobileFull = Math.max(280, vw - 20); // inset-x-2.5 on both sides
  const compactSize = desktop
    ? GEOMETRY.compact.desktop
    : GEOMETRY.compact.mobile;

  const [booted, setBooted] = useState(false);
  const [exiting, setExiting] = useState(false);

  // The shape the live call is in; "ended" freezes it (expanded collapses to banner first).
  const liveShape: IslandShape = expanded
    ? "expanded"
    : mode === "incoming"
      ? "banner"
      : "compact";
  const [heldShape, setHeldShape] = useState<IslandShape>("compact");
  if (mode !== "ended" && heldShape !== liveShape) setHeldShape(liveShape);
  const frozen = heldShape === "expanded" ? "banner" : heldShape;
  const shape =
    mode === "ended"
      ? props.outcome?.canCallAgain
        ? "banner"
        : frozen
      : liveShape;
  // Exit: shrink to the pill, then slide up out of view.
  const targetShape: IslandShape = exiting ? "compact" : shape;

  // Ended text holds in the current shape, then the exit begins.
  const outcome = props.outcome;
  useEffect(() => {
    if (mode !== "ended" || !outcome) return;
    const timer = setTimeout(
      () => setExiting(true),
      outcome.canCallAgain ? 6_000 : 1_400,
    );
    return () => clearTimeout(timer);
  }, [mode, outcome]);

  const size =
    targetShape === "compact"
      ? compactSize
      : targetShape === "banner"
        ? {
            width: desktop ? GEOMETRY.banner.desktopWidth : mobileFull,
            height: GEOMETRY.banner.height,
            borderRadius: GEOMETRY.banner.borderRadius,
          }
        : {
            width: desktop ? GEOMETRY.expanded.desktopWidth : mobileFull,
            height: GEOMETRY.expanded.height,
            borderRadius: GEOMETRY.expanded.borderRadius,
          };

  // Entry morph gets a ~120 ms delay on geometry only; every later morph uses the bare spring.
  const transition = reducedMotion
    ? FADE
    : exiting
      ? { duration: 0.32, ease: EXIT_EASE }
      : booted
        ? SPRING
        : {
            default: SPRING,
            width: { ...SPRING, delay: 0.12 },
            height: { ...SPRING, delay: 0.12 },
            borderRadius: { ...SPRING, delay: 0.12 },
            opacity: { duration: 0.2 },
            y: { duration: 0.2 },
          };

  const contentCls =
    targetShape === "expanded"
      ? "absolute inset-0 flex flex-col items-center justify-center gap-4 p-5"
      : targetShape === "banner"
        ? "absolute inset-0 flex items-center gap-3 px-4"
        : "absolute inset-0 flex items-center gap-2.5 pl-2.5 pr-2";

  return (
    <motion.div
      initial={{
        width: compactSize.width,
        height: compactSize.height,
        borderRadius: compactSize.borderRadius,
        opacity: 0,
        y: -8,
      }}
      animate={{
        width: size.width,
        height: size.height,
        borderRadius: size.borderRadius,
        opacity: exiting ? 0 : 1,
        y: exiting ? -60 : 0,
      }}
      transition={transition}
      onAnimationComplete={() => {
        setBooted(true);
        if (exiting) props.onExited();
      }}
      role={mode === "incoming" ? "alertdialog" : "dialog"}
      aria-label={
        mode === "incoming"
          ? `Incoming call from ${props.peerName}`
          : "Voice call"
      }
      onClick={
        mode !== "ended" && !expanded && mode !== "incoming"
          ? props.onExpand
          : undefined
      }
      style={{
        position: "absolute",
        left: "50%",
        x: "-50%",
        transformOrigin: "top center",
        willChange: "width, height, transform",
      }}
      className={[
        "pointer-events-auto relative overflow-hidden select-none",
        "fazer-android-solid backdrop-blur-2xl backdrop-saturate-[180%] bg-white/[0.86] dark:bg-[#121217]/75",
        "border border-black/[0.08] dark:border-white/[0.14] text-neutral-900 dark:text-white/90",
        !expanded && mode !== "incoming" && mode !== "ended"
          ? "cursor-pointer"
          : "",
      ].join(" ")}
    >
      {/* Content fades out early (90 ms), back in after ~60% of the morph. */}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={`${targetShape}:${mode}`}
          className={contentCls}
          initial={{ opacity: 0 }}
          animate={{
            opacity: 1,
            transition: reducedMotion
              ? { duration: 0.12 }
              : { delay: 0.22, duration: 0.18, staggerChildren: 0.03 },
          }}
          exit={{ opacity: 0, transition: { duration: 0.09 } }}
        >
          <IslandBody {...props} compact={targetShape === "compact"} />
        </motion.div>
      </AnimatePresence>
    </motion.div>
  );
});

export function CallIsland() {
  const {
    phase,
    call,
    peer,
    muted,
    speakerOn,
    readAudioLevel,
    quality,
    reconnecting,
    expanded,
    setExpanded,
    callStage,
    outcome,
    e2eeUnlockMode,
    dismissE2eeUnlock,
    dismissOutcome,
    callAgain,
    acceptCall,
    declineCall,
    endCall,
    toggleMute,
    toggleSpeaker,
  } = useCall();
  const reducedMotion = Boolean(useReducedMotion());

  const mode = islandMode(phase, outcome);
  const live =
    mode === "incoming" ||
    mode === "outgoing" ||
    mode === "connecting" ||
    mode === "active";
  const visible = mode !== "hidden";

  useIncomingNags(mode === "incoming", peer?.name, call?.id);

  // Toast stacking marker: while the island is up, toasts render below it.
  useEffect(() => {
    if (!visible) {
      delete document.documentElement.dataset.callIsland;
      return;
    }
    document.documentElement.dataset.callIsland = expanded
      ? "expanded"
      : mode === "incoming" || mode === "ended"
        ? "banner"
        : "compact";
    return () => {
      delete document.documentElement.dataset.callIsland;
    };
  }, [visible, expanded, mode]);

  // Escape collapses expanded → compact.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, setExpanded]);

  const statusText =
    live && callStage
      ? islandStatusText({
          stage: callStage,
          reconnecting,
          durationSec: 0,
        })
      : "";
  const dots =
    quality === "poor"
      ? 1
      : quality === "fair"
        ? 2
        : quality === "good"
          ? 3
          : 0;

  const expand = useCallback(() => {
    if (live) setExpanded(true);
  }, [live, setExpanded]);
  const collapse = useCallback(() => setExpanded(false), [setExpanded]);
  const onAccept = useCallback(() => void acceptCall(), [acceptCall]);
  const onDecline = useCallback(() => void declineCall(), [declineCall]);
  const onEnd = useCallback(() => void endCall("hangup"), [endCall]);

  if (!visible) {
    // An outgoing call can request chat unlock before the island appears.
    return (
      <ChatE2eePinWizard
        isOpen={e2eeUnlockMode !== null}
        mode={e2eeUnlockMode ?? "unlock"}
        onDone={dismissE2eeUnlock}
        onClose={() => dismissE2eeUnlock(true)}
      />
    );
  }

  return (
    <div className="fixed top-[max(env(safe-area-inset-top,0px),10px)] inset-x-0 z-[10000] pointer-events-none">
      <ChatE2eePinWizard
        isOpen={e2eeUnlockMode !== null}
        mode={e2eeUnlockMode ?? "unlock"}
        onDone={dismissE2eeUnlock}
        onClose={() => dismissE2eeUnlock(true)}
      />
      <div className="mx-auto flex w-full max-w-[1380px] justify-center px-0 md:px-6 lg:px-6 xl:px-8 md:gap-6 lg:gap-8 xl:gap-12 pointer-events-none">
        <div className="hidden w-[76px] xl:w-[252px] shrink-0 md:block" aria-hidden="true" />
        <div className="relative min-w-0 flex-1 md:max-w-lg pointer-events-none">
          <IslandSurface
            mode={mode as IslandBodyProps["mode"]}
            expanded={expanded}
            peerName={peer?.name ?? "Fazer user"}
            peerHandle={peer?.handle}
            peerAvatar={peer?.avatar}
            statusText={statusText}
            showTimer={callStage === "live"}
            reconnecting={reconnecting}
            dots={dots}
            muted={muted}
            speakerOn={speakerOn}
            readAudioLevel={readAudioLevel}
            reducedMotion={reducedMotion}
            outcome={outcome}
            onExpand={expand}
            onCollapse={collapse}
            onAccept={onAccept}
            onDecline={onDecline}
            onEnd={onEnd}
            onToggleMute={toggleMute}
            onToggleSpeaker={toggleSpeaker}
            onCallAgain={callAgain}
            onDismissOutcome={dismissOutcome}
            onExited={dismissOutcome}
          />
        </div>
        <div className="hidden w-[310px] xl:w-[340px] shrink-0 lg:block" aria-hidden="true" />
      </div>
    </div>
  );
}
