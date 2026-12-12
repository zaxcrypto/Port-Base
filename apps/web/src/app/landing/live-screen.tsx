"use client";

import { useEffect, useRef, useState } from "react";
import { FazerBootScreen } from "@/components/fazer-boot";
import { landingDemoSrc, type LandingDemoScene } from "@/features/landing-demo/paths";
import { DEMO_MESSAGE, DEMO_STATUS, type DemoControlMessage, type DemoStatusMessage } from "@/features/landing-demo/runtime";
import { useIsMounted } from "@/lib/use-is-mounted";
import { cn } from "@/lib/utils";
import { useFitScale } from "./device-frames";

const TITLES: Record<LandingDemoScene, string> = {
  wallet: "Fazer wallet on desktop",
  send: "Sending USDC to an X handle",
  bridge: "Bridging USDC from Arc to Base",
  claim: "Claiming a payment link",
  panel: "Paying from the Chrome Side Panel",
};

/**
 * A live Fazer screen inside a device frame: the real app UI, rendered at the device's own viewport
 * by a framed demo document and scaled to fit. It mounts as it nears the viewport, plays only while
 * visible, and shows the Fazer boot screen until its first paint. Display only - no pointer input.
 */
export function LiveScreen({
  scene,
  width,
  height,
  eager = false,
  className,
  onStatus,
  mirror,
}: {
  scene: LandingDemoScene;
  width: number;
  height: number;
  eager?: boolean;
  className?: string;
  onStatus?: (status: DemoStatusMessage) => void;
  /** Mirrors another scenes status instead of running its own timeline: the frame loads with
      ?mirror=1 and every status update is relayed into it, so both surfaces share one clock. */
  mirror?: Omit<DemoStatusMessage, "type">;
}) {
  const { ref, scale } = useFitScale(width);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // Mounted only after hydration (never server-rendered), so the frame loads exactly once.
  const hydrated = useIsMounted();
  const [near, setNear] = useState(false);
  const mounted = hydrated && (eager || near);
  const [loaded, setLoaded] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const nearby = new IntersectionObserver(([entry]) => entry?.isIntersecting && setNear(true), { rootMargin: "600px 0px" });
    const seen = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { threshold: 0.2 });
    nearby.observe(el);
    seen.observe(el);
    return () => {
      nearby.disconnect();
      seen.disconnect();
    };
  }, [ref]);

  useEffect(() => {
    if (!loaded) return;
    const message: DemoControlMessage = { type: DEMO_MESSAGE, playing: visible };
    const post = () => frameRef.current?.contentWindow?.postMessage(message, window.location.origin);
    post();
    // The frame may hydrate after its load event; say it again once it is listening.
    const again = setTimeout(post, 1500);
    return () => clearTimeout(again);
  }, [loaded, visible]);

  useEffect(() => {
    if (!onStatus) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as Partial<DemoStatusMessage> | null;
      if (data?.type !== DEMO_STATUS) return;
      onStatus(data as DemoStatusMessage);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onStatus]);

  useEffect(() => {
    if (!mirror || !loaded) return;
    frameRef.current?.contentWindow?.postMessage({ type: DEMO_STATUS, ...mirror }, window.location.origin);
  }, [mirror, loaded]);

  return (
    <div ref={ref} className={cn("relative h-full w-full overflow-hidden bg-background", className)}>
      {!loaded ? <FazerBootScreen /> : null}
      {mounted ? (
        <iframe
          ref={frameRef}
          src={mirror ? `${landingDemoSrc(scene)}?mirror=1` : landingDemoSrc(scene)}
          title={TITLES[scene]}
          tabIndex={-1}
          aria-hidden="true"
          onLoad={() => setLoaded(true)}
          className={cn(
            "pointer-events-none absolute top-0 left-0 origin-top-left border-0 transition-opacity duration-500",
            loaded && scale ? "opacity-100" : "opacity-0",
          )}
          style={{ width, height, transform: `scale(${scale || 1})` }}
        />
      ) : null}
    </div>
  );
}
