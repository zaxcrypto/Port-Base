import { cn } from "@/lib/utils";

/** Hashes a name to a stable pair of hues, so an example person always gets the same avatar. */
function hues(seed: string): [number, number] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const a = h % 360;
  return [a, (a + 50 + (h % 70)) % 360];
}

/**
 * A soft gradient avatar with an initial, for the example people in the landing story, so no real
 * person's photo stands in for them. Pastel, so the ultramarine dot stays the loudest color.
 */
export function GradientAvatar({ seed, size = 36, className }: { seed: string; size?: number; className?: string }) {
  const [a, b] = hues(seed);
  return (
    <span
      aria-hidden="true"
      className={cn("grid shrink-0 place-items-center rounded-full font-semibold", className)}
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.4),
        color: `hsl(${a} 45% 22%)`,
        background: `linear-gradient(135deg, hsl(${a} 75% 86%), hsl(${b} 70% 74%))`,
      }}
    >
      {seed.replace(/^@/, "").slice(0, 1).toUpperCase()}
    </span>
  );
}
