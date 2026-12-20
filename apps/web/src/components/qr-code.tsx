import { useMemo, useState } from "react";
import { encode } from "uqr";
import { cn } from "@/lib/utils";

/**
 * A QR code, drawn as one SVG path. Always dark on white, with a quiet zone around it, so phone cameras
 * read it in either theme.
 */
export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  const { size, path } = useMemo(() => {
    const qr = encode(value, { ecc: "M", border: 2 });
    let d = "";
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { size: qr.size, path: d };
  }, [value]);

  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className={cn("rounded-2xl bg-white", className)}>
      <path d={path} fill="#0f1419" />
    </svg>
  );
}

function roundedRectPath(x: number, y: number, w: number, h: number, r: number) {
  return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
}

/**
 * A premium dotted QR code: circular modules with rounded finder patterns, drawn with
 * `currentColor` so the surrounding card controls the ink. Uses the highest error
 * correction level since a brand emblem overlaps the center. When `active` is set (copy
 * feedback), each dot ripples to the theme color with a delay proportional to its distance
 * from the center, so the tint travels as an even wave out to all four corners and back.
 * The color lives strictly inside the dots - no glow filters, since hundreds of overlapping
 * dot shadows merge into a wash that tints the empty space, which must stay black-on-white.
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
  const { size, dots, finderPath } = useMemo(() => {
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
    const maxDist = Math.hypot(center, center);
    const dots: Array<{ cx: number; cy: number; delay: number }> = [];
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (!dark || inFinder(x, y)) return;
        const delay = Math.round((Math.hypot(x - center, y - center) / maxDist) * 250);
        dots.push({ cx: x + 0.5, cy: y + 0.5, delay });
      }),
    );

    // One path per full finder: outer ring + inner cutout + center square, combined with
    // evenodd so the ring annulus and center fill while the gap between them stays empty.
    let finder = "";
    for (const [fx, fy] of finders) {
      finder += roundedRectPath(fx, fy, 7, 7, 2.2);
      finder += roundedRectPath(fx + 1, fy + 1, 5, 5, 1.3);
      finder += roundedRectPath(fx + 2, fy + 2, 3, 3, 0.8);
    }
    return { size, dots, finderPath: finder };
  }, [value]);

  // Copy pulse wave: incrementing `pulseKey` (or a rising edge on `active` when `pulseKey` is
  // omitted) remounts the dot group with a fresh CSS keyframe wave from center to corners and
  // back to `currentColor`, so every tap plays reliably on iOS WebKit and repeated taps replay.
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

  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} className={className}>
      <g key={waveId}>
        {dots.map((dot, i) => (
          <circle
            key={i}
            cx={dot.cx}
            cy={dot.cy}
            r={0.5}
            style={
              waveId > 0
                ? {
                    fill: "currentColor",
                    animationName: "fazer-qr-dot-wave",
                    animationDuration: "680ms",
                    animationDelay: `${dot.delay}ms`,
                    animationTimingFunction: "ease-in-out",
                    animationFillMode: "both",
                  }
                : { fill: "currentColor" }
            }
          />
        ))}
      </g>
      <path d={finderPath} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
