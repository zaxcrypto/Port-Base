import { Outfit } from "next/font/google";
import { cn } from "@/lib/utils";

const wordmarkFont = Outfit({
  subsets: ["latin"],
  weight: ["600", "700"],
});

/**
 * Fazer's mark: an F of two swept blades, flat, in one color (the text color, unless a class sets one).
 * Cropped to the mark, so it sizes by its height. The 3D version, for large places, is in public/brand.
 */
export function FazerMark({ className }: { className?: string }) {
  return (
    <svg viewBox="96 180 832 664" aria-hidden="true" className={cn("h-[1em] w-auto shrink-0 fill-current", className)}>
      <path d="M205.802 836.233 L438.256 620.612 L659.488 574.923 L478.334 550.876 L476.731 548.471 L699.566 522.02 L824.611 418.618 L459.097 475.529 L353.29 615.803 L274.737 711.189 L288.363 683.134 L338.06 598.97 L404.59 493.965 L451.883 425.03 L804.571 349.683 L921.6 256.701 L402.186 272.733 L133.661 194.179 L102.4 187.767 L301.188 366.516 L499.977 345.675 L548.872 343.27 L322.831 406.594Z" />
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
        "inline-flex items-center gap-[0.28em] text-[22px] leading-none font-semibold tracking-[-0.03em] antialiased",
        className,
      )}
    >
      <FazerMark
        className={cn(
          "h-[1.32em] text-foreground",
          markClassName,
        )}
      />
      <span>Fazer</span>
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
