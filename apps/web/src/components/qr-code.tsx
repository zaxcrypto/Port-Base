import { useMemo, useState } from "react";
import { encode } from "uqr";
import { cn } from "@/lib/utils";

const RING_COUNT = 12;
const MAX_RING_DELAY_MS = 520;
const WAVE_DURATION_MS = 1400;

interface QrRing {
  d: string;
  delay: number;
}

function useQrWaveId(active?: boolean, pulseKey?: number): number {
  const [waveId, setWaveId] = useState(0);
  const [prevPulseKey, setPrevPulseKey] = useState(pulseKey);
  const [prevActive, setPrevActive] = useState(active);
  if (pulseKey !== undefined) {
    if (pulseKey !== prevPulseKey) {
      setPrevPulseKey(pulseKey);
      setWaveId(pulseKey > 0 ? pulseKey : 0);
    }
  } else if (active !== prevActive) {
    setPrevActive(active);
    if (active) setWaveId((k) => k + 1);
  }
  return waveId;
}

function waveOverlayStyle(delayMs: number) {
  return {
    opacity: 0,
    willChange: "opacity",
    animationName: "fazer-qr-dot-wave",
    animationDuration: `${WAVE_DURATION_MS}ms`,
    animationDelay: `${delayMs}ms`,
    animationTimingFunction: "ease-in-out",
    animationFillMode: "both",
  } as const;
}

function circleSubpath(cx: number, cy: number, r: number): string {
  const d = r * 2;
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${d} 0a${r} ${r} 0 1 0 ${-d} 0`;
}

function ringDelay(bucket: number): number {
  return Math.round((bucket / (RING_COUNT - 1)) * MAX_RING_DELAY_MS);
}

/**
 * A QR code, drawn as one SVG path. Always dark on white, with a quiet zone around it, so phone cameras
 * read it in either theme. Supports a GPU-composited center-out theme-color copy wave via `pulseKey`
 * (or a rising edge on `active`).
 */
export function QrCode({
  value,
  label,
  className,
  active,
  pulseKey,
}: {
  value: string;
  label: string;
  className?: string;
  active?: boolean;
  pulseKey?: number;
}) {
  const { size, path, rings } = useMemo(() => {
    const qr = encode(value, { ecc: "M", border: 2 });
    const size = qr.size;
    const center = size / 2 - 0.5;
    const maxDist = Math.hypot(center, center) || 1;
    const buckets = Array.from({ length: RING_COUNT }, () => "");
    let d = "";
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (!dark) return;
        const cmd = `M${x} ${y}h1v1h-1z`;
        d += cmd;
        const bucket = Math.min(RING_COUNT - 1, Math.floor((Math.hypot(x - center, y - center) / maxDist) * RING_COUNT));
        buckets[bucket] += cmd;
      }),
    );
    const rings: QrRing[] = [];
    buckets.forEach((ringPath, bucket) => {
      if (ringPath) rings.push({ d: ringPath, delay: ringDelay(bucket) });
    });
    return { size, path: d, rings };
  }, [value]);

  const waveId = useQrWaveId(active, pulseKey);

  return (
    <svg
      role="img"
      aria-label={label}
      data-qr-wave={waveId > 0 ? "active" : "idle"}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={cn("rounded-2xl bg-white", className)}
    >
      <path d={path} fill="#0f1419" />
      {waveId > 0 ? (
        <g key={waveId}>
          {rings.map((ring) => (
            <path key={ring.delay} d={ring.d} fill="var(--dot)" style={waveOverlayStyle(ring.delay)} />
          ))}
        </g>
      ) : null}
    </svg>
  );
}

function roundedRectPath(x: number, y: number, w: number, h: number, r: number) {
  return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
}

/**
 * A premium dotted QR code: circular modules with rounded finder patterns, drawn with
 * `currentColor` so the surrounding card controls the ink. Uses the highest error
 * correction level since a brand emblem overlaps the center. Copy feedback groups dots
 * into concentric ring paths and fades a vivid theme-color overlay from center to corners
 * and back via GPU-composited opacity - zero per-dot remounts, zero oklab fill bugs.
 */
export function DottedQrCode({
  value,
  label,
  className,
  active,
  pulseKey,
}: {
  value: string;
  label: string;
  className?: string;
  active?: boolean;
  pulseKey?: number;
}) {
  const { size, baseDotsPath, rings, finderPath } = useMemo(() => {
    const border = 2;
    const qr = encode(value, { ecc: "H", border });
    const size = qr.size;
    const finders: Array<[number, number]> = [
      [border, border],
      [size - border - 7, border],
      [border, size - border - 7],
    ];
    const inFinder = (x: number, y: number) =>
      finders.some(([fx, fy]) => x >= fx && x < fx + 7 && y >= fy && y < fy + 7);

    const center = size / 2 - 0.5;
    const maxDist = Math.hypot(center, center) || 1;
    const buckets = Array.from({ length: RING_COUNT }, () => "");
    let baseDotsPath = "";
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (!dark || inFinder(x, y)) return;
        const cx = x + 0.5;
        const cy = y + 0.5;
        baseDotsPath += circleSubpath(cx, cy, 0.5);
        const bucket = Math.min(RING_COUNT - 1, Math.floor((Math.hypot(x - center, y - center) / maxDist) * RING_COUNT));
        // Slightly larger overlay radius (0.515) cleanly covers anti-aliased edge pixels at peak opacity.
        buckets[bucket] += circleSubpath(cx, cy, 0.515);
      }),
    );

    const rings: QrRing[] = [];
    buckets.forEach((d, bucket) => {
      if (d) rings.push({ d, delay: ringDelay(bucket) });
    });

    // One path per full finder: outer ring + inner cutout + center square, combined with
    // evenodd so the ring annulus and center fill while the gap between them stays empty.
    let finder = "";
    for (const [fx, fy] of finders) {
      finder += roundedRectPath(fx, fy, 7, 7, 2.2);
      finder += roundedRectPath(fx + 1, fy + 1, 5, 5, 1.3);
      finder += roundedRectPath(fx + 2, fy + 2, 3, 3, 0.8);
    }
    return { size, baseDotsPath, rings, finderPath: finder };
  }, [value]);

  const waveId = useQrWaveId(active, pulseKey);

  return (
    <svg
      role="img"
      aria-label={label}
      data-qr-wave={waveId > 0 ? "active" : "idle"}
      viewBox={`0 0 ${size} ${size}`}
      className={className}
    >
      <path d={baseDotsPath} fill="currentColor" />
      <path d={finderPath} fill="currentColor" fillRule="evenodd" />
      {waveId > 0 ? (
        <g key={waveId}>
          {rings.map((ring) => (
            <path key={ring.delay} d={ring.d} fill="var(--qr-wave-color)" style={{ ...waveOverlayStyle(ring.delay), fill: "var(--qr-wave-color)" }} />
          ))}
          <path d={finderPath} fill="var(--qr-wave-color)" fillRule="evenodd" style={{ ...waveOverlayStyle(MAX_RING_DELAY_MS), fill: "var(--qr-wave-color)" }} />
        </g>
      ) : null}
    </svg>
  );
}
