import { useEffect, useMemo, useState } from "react";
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
export function DottedQrCode({ value, label, className, active }: { value: string; label: string; className?: string; active?: boolean }) {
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

  // A copy pulse: the tint chases itself through the dots - the leading edge tints them
  // center-out while the trailing edge follows 300ms behind, so the whole wave passes in
  // about a second even though the copied state (button, address expansion) lives longer.
  const [pulse, setPulse] = useState(false);
  // Derived-state-during-render: the rising edge of `active` starts the wave synchronously
  // without an effect-time setState cascade; the effect only schedules the trailing edge.
  const [prevActive, setPrevActive] = useState(active);
  if (active !== prevActive) {
    setPrevActive(active);
    if (active) setPulse(true);
  }
  useEffect(() => {
    if (!pulse) return;
    const timer = setTimeout(() => setPulse(false), 350);
    return () => clearTimeout(timer);
  }, [pulse]);

  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} className={className}>
      <g>
        {dots.map((dot, i) => (
          <circle
            key={i}
            cx={dot.cx}
            cy={dot.cy}
            r={0.5}
            style={{
              fill: pulse ? "var(--hero-grad-from)" : "currentColor",
              transition: "fill 200ms ease",
              transitionDelay: `${dot.delay}ms`,
            }}
          />
        ))}
      </g>
      <path d={finderPath} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
