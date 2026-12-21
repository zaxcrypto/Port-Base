import { Quicksand } from "next/font/google";
import { cn } from "@/lib/utils";

const wordmarkFont = Quicksand({
  subsets: ["latin"],
  weight: ["600", "700"],
});

/**
 * Fazer's mark: an F of two swept blades, flat, in one color (the text color, unless a class sets one).
 * Cropped to the mark, so it sizes by its height. The 3D version, for large places, is in public/brand.
 */
export function FazerMark({ className }: { className?: string }) {
  return (
    <svg viewBox="145 184 735 656" shapeRendering="geometricPrecision" aria-hidden="true" className={cn("h-[1em] w-auto shrink-0 fill-current", className)}>
      <path d="M149.3 187.8 L149.7 190.8 L152.8 196.5 L182.6 231.7 L212.2 262.3 L238.3 286.3 L265.7 308.8 L294.5 329.5 L321.6 346.2 L340.7 355.6 L347.5 357.2 L351.0 357.1 L392.6 348.3 L427.5 342.0 L480.2 334.9 L543.9 329.5 L572.2 328.9 L568.3 330.9 L516.8 343.3 L458.6 359.0 L404.5 376.2 L378.1 386.3 L352.5 398.6 L337.5 408.0 L327.5 417.9 L324.5 424.2 L321.4 434.4 L277.4 602.5 L232.5 777.6 L220.8 825.9 L219.3 836.2 L226.0 830.4 L289.2 753.8 L331.6 706.0 L382.9 652.1 L423.9 612.8 L433.7 609.3 L493.4 601.2 L524.9 595.8 L538.7 592.7 L559.2 586.7 L582.3 577.8 L598.3 570.2 L619.7 557.6 L636.9 545.2 L634.6 544.2 L628.3 544.0 L582.4 548.8 L547.0 550.5 L511.5 550.8 L497.5 550.5 L492.8 549.6 L530.6 540.0 L638.0 516.7 L661.6 509.0 L681.0 500.3 L696.2 491.2 L710.6 480.9 L724.4 469.7 L739.8 455.0 L753.9 439.1 L764.7 425.0 L776.7 407.5 L781.4 398.2 L775.2 398.7 L734.5 410.9 L682.9 423.7 L547.1 449.9 L498.6 460.5 L481.4 465.0 L465.0 471.7 L456.4 477.9 L440.9 492.4 L412.5 524.1 L379.6 565.9 L323.7 643.7 L315.6 652.9 L327.5 623.4 L347.3 581.8 L362.6 553.8 L381.3 523.7 L399.7 497.6 L415.2 478.3 L435.1 458.0 L454.3 442.4 L472.1 430.8 L487.8 422.4 L500.7 416.6 L524.1 408.3 L565.4 398.3 L652.7 382.7 L690.9 374.7 L725.2 365.8 L742.0 360.1 L755.0 354.5 L770.8 346.4 L785.9 337.1 L800.3 326.7 L816.6 313.1 L831.9 298.3 L848.4 279.7 L863.7 260.2 L875.3 242.5 L865.0 242.0 L783.8 250.3 L716.6 255.8 L617.4 261.0 L550.0 262.9 L496.7 263.1 L418.7 260.9 L386.9 257.6 L362.4 253.6 L334.7 247.7 L296.8 238.1 L235.8 219.4 L149.3 187.8 Z" />
    </svg>
  );
}

/** "Fazer" beside its mark, larger icon mark paired with a sleek, geometric display wordmark. */
export function Wordmark({
  className,
  markClassName,
}: {
  className?: string;
  markClassName?: string;
}) {
  return (
    <span
      className={cn(
        wordmarkFont.className,
        "inline-flex items-center gap-[0.28em] text-[22px] leading-none font-bold tracking-[-0.01em] antialiased",
        className,
      )}
    >
      <FazerMark
        className={cn(
          "h-[1.32em] text-foreground",
          markClassName,
        )}
      />
      <span className="-translate-y-[0.065em]">Fazer</span>
    </span>
  );
}

/** The mark on its own, for narrow spaces. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex", className)}>
      <FazerMark className="h-6 text-foreground" />
      <span className="sr-only">Fazer</span>
    </span>
  );
}

/**
 * The 3D mark, for large places: shaded for a light page, or for a dark one, following the theme.
 * Decorative; `className` sizes it by its width.
 */
export function FazerMark3D({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("relative inline-block aspect-square", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- static vector files, nothing to optimize */}
      <img src="/brand/fazer-mark-3d-light.svg" alt="" className="absolute inset-0 size-full dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element -- static vector files, nothing to optimize */}
      <img src="/brand/fazer-mark-3d-dark.svg" alt="" className="absolute inset-0 hidden size-full dark:block" />
    </span>
  );
}
