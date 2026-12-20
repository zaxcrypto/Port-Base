import { cn } from "@/lib/utils";

/**
 * Animated mini Fazer Orb matching the floating extension orb (glossy theme sphere with gentle
 * bobbing and periodic blinking eyes), so users immediately recognize what "Orb" refers to.
 */
export function FazerOrbIcon({
  size = "sm",
  className,
}: {
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "fazer-orb-float relative inline-flex shrink-0 items-center justify-center rounded-full select-none",
        size === "md" ? "size-11" : "size-8",
        className,
      )}
      style={{
        background:
          "radial-gradient(circle at 32% 26%, rgba(255,255,255,0.58) 0%, rgba(255,255,255,0.14) 22%, transparent 48%), linear-gradient(155deg, var(--hero-grad-from) 0%, var(--hero-grad-via) 52%, var(--hero-grad-to) 100%)",
        boxShadow:
          "inset 0 -3px 6px rgba(0,0,0,0.22), inset 0 2px 3px rgba(255,255,255,0.34), 0 4px 10px -2px rgba(13,16,23,0.24)",
      }}
    >
      <span className="flex h-full w-full items-center justify-center gap-[17%]">
        <span className="fazer-orb-eye-blink h-[28%] w-[13%] rounded-full bg-white shadow-[0_1px_1.5px_rgba(0,0,0,0.22)]" />
        <span className="fazer-orb-eye-blink h-[28%] w-[13%] rounded-full bg-white shadow-[0_1px_1.5px_rgba(0,0,0,0.22)]" />
      </span>
    </span>
  );
}
