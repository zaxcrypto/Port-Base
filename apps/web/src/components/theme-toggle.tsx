"use client";

import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { buttonVariants } from "@/components/ui/button";
import { useReducedMotion } from "@/lib/use-reduced-motion";

const subscribe = () => () => {};

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const reduceMotion = useReducedMotion();
  // The theme is only known in the browser; render a placeholder on the server to avoid a mismatch.
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);

  if (!mounted) return <span className="size-10" aria-hidden="true" />;

  return (
    <AnimatedThemeToggler
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      onThemeChange={setTheme}
      duration={reduceMotion ? 0 : 450}
      aria-label={resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
      className={buttonVariants({ variant: "ghost", size: "icon" })}
    />
  );
}
