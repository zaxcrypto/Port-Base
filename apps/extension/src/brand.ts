export const EXTENSION_PALETTES = ["base-blue", "cyan", "purple", "blue", "red", "green", "brown", "mono"] as const;
export type ExtensionPalette = (typeof EXTENSION_PALETTES)[number];
export type ExtensionTheme = "light" | "dark";

/** Canonical flat Fazer Blue (#0000FF) for the Fazer app logo mark. */
export const FAZER_BRAND_BLUE = "#0000FF";

/** Fixed pure Fazer Blue palette matching the official Fazer logo tile (#0000FF). */
export const FAZER_LOGO_PALETTE: ExtensionPalette = "base-blue";

/** Canonical Fazer two-blade F SVG path matching apps/web/src/components/wordmark.tsx. */
export const FAZER_MARK_PATH =
  "M205.802 836.233 L438.256 620.612 L659.488 574.923 L478.334 550.876 L476.731 548.471 L699.566 522.02 L824.611 418.618 L459.097 475.529 L353.29 615.803 L274.737 711.189 L288.363 683.134 L338.06 598.97 L404.59 493.965 L451.883 425.03 L804.571 349.683 L921.6 256.701 L402.186 272.733 L133.661 194.179 L102.4 187.767 L301.188 366.516 L499.977 345.675 L548.872 343.27 L322.831 406.594Z";

export const FAZER_MARK_SVG =
  `<svg viewBox="96 180 832 664" aria-hidden="true" focusable="false"><path fill="currentColor" d="${FAZER_MARK_PATH}" /></svg>`;

export const BRAND_PALETTES: Record<ExtensionPalette, { hi: string; mid: string; base: string; deep: string; ring: string; rgb: string }> = {
  "base-blue": { hi: "#dbdbfe", mid: "#4d4dff", base: "#0000ff", deep: "#0000a8", ring: "#0000ff", rgb: "0 0 255" },
  cyan: { hi: "#e0f7fe", mid: "#67d0ee", base: "#33b7dd", deep: "#16708b", ring: "#33b7dd", rgb: "51 183 221" },
  purple: { hi: "#f3e8ff", mid: "#b87aff", base: "#8b3dff", deep: "#3b0a6e", ring: "#9b4dff", rgb: "139 61 255" },
  blue: { hi: "#a9baff", mid: "#4f74ff", base: "#315cff", deep: "#1d3bc4", ring: "#315cff", rgb: "49 92 255" },
  red: { hi: "#fca5a5", mid: "#f87171", base: "#e61937", deep: "#7d0d1e", ring: "#f87171", rgb: "230 25 55" },
  green: { hi: "#a7f3d0", mid: "#34d399", base: "#10b981", deep: "#054023", ring: "#34d399", rgb: "16 185 129" },
  brown: { hi: "#fde68a", mid: "#f59e0b", base: "#c2672b", deep: "#3d1d0c", ring: "#f59e0b", rgb: "194 103 43" },
  mono: { hi: "#f4f4f5", mid: "#d4d4d8", base: "#71717a", deep: "#18181b", ring: "#a1a1aa", rgb: "113 113 122" },
};

export const SURFACE_THEMES: Record<ExtensionTheme, { bg: string; card: string; edge: string; grip: string; hover: string; ink: string; muted: string }> = {
  light: { bg: "#f4f5f7", card: "#ffffff", edge: "rgba(13, 16, 23, 0.1)", grip: "rgba(13, 16, 23, 0.3)", hover: "rgba(13, 16, 23, 0.06)", ink: "#0d1017", muted: "#5e6573" },
  dark: { bg: "#0b0c10", card: "#14161b", edge: "rgba(255, 255, 255, 0.14)", grip: "rgba(245, 247, 250, 0.36)", hover: "rgba(255, 255, 255, 0.08)", ink: "#f5f7fa", muted: "#949ba8" },
};

export function asExtensionPalette(value: unknown, fallback: ExtensionPalette = "cyan"): ExtensionPalette {
  return (EXTENSION_PALETTES as readonly unknown[]).includes(value) ? (value as ExtensionPalette) : fallback;
}

export function asExtensionTheme(value: unknown): ExtensionTheme {
  return value === "dark" ? "dark" : "light";
}

export function sphereGradient(palette: ExtensionPalette): string {
  const p = BRAND_PALETTES[palette];
  return `radial-gradient(circle at 32% 28%, ${p.hi} 0%, ${p.mid} 24%, ${p.base} 52%, ${p.deep} 100%)`;
}

export function applyBrandVars(target: HTMLElement, palette: ExtensionPalette, theme: ExtensionTheme): void {
  const p = BRAND_PALETTES[palette];
  const surface = SURFACE_THEMES[theme];
  target.style.setProperty("--fazer-sphere", sphereGradient(palette));
  target.style.setProperty("--fazer-accent", p.base);
  target.style.setProperty("--fazer-accent-rgb", p.rgb);
  target.style.setProperty("--fazer-ring", p.ring);
  target.style.setProperty("--fazer-surface-bg", surface.bg);
  target.style.setProperty("--fazer-surface-card", surface.card);
  target.style.setProperty("--fazer-surface-edge", surface.edge);
  target.style.setProperty("--fazer-surface-grip", surface.grip);
  target.style.setProperty("--fazer-surface-hover", surface.hover);
  target.style.setProperty("--fazer-surface-ink", surface.ink);
  target.style.setProperty("--fazer-surface-muted", surface.muted);
}
