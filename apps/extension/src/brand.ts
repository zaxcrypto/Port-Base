export const EXTENSION_PALETTES = ["base-blue", "cyan", "purple", "blue", "red", "green", "brown", "mono"] as const;
export type ExtensionPalette = (typeof EXTENSION_PALETTES)[number];
export type ExtensionTheme = "light" | "dark";

/** Canonical flat Fazer Blue (#0000FF) for the Fazer app logo mark. */
export const FAZER_BRAND_BLUE = "#0000FF";

/** Fixed pure Fazer Blue palette matching the official Fazer logo tile (#0000FF). */
export const FAZER_LOGO_PALETTE: ExtensionPalette = "base-blue";

/** Canonical Fazer two-blade F SVG path matching apps/web/src/components/wordmark.tsx. */
export const FAZER_MARK_PATH =
  "M149.3 187.8 L149.7 190.8 L152.8 196.5 L182.6 231.7 L212.2 262.3 L238.3 286.3 L265.7 308.8 L294.5 329.5 L321.6 346.2 L340.7 355.6 L347.5 357.2 L351.0 357.1 L392.6 348.3 L427.5 342.0 L480.2 334.9 L543.9 329.5 L572.2 328.9 L568.3 330.9 L516.8 343.3 L458.6 359.0 L404.5 376.2 L378.1 386.3 L352.5 398.6 L337.5 408.0 L327.5 417.9 L324.5 424.2 L321.4 434.4 L277.4 602.5 L232.5 777.6 L220.8 825.9 L219.3 836.2 L226.0 830.4 L289.2 753.8 L331.6 706.0 L382.9 652.1 L423.9 612.8 L433.7 609.3 L493.4 601.2 L524.9 595.8 L538.7 592.7 L559.2 586.7 L582.3 577.8 L598.3 570.2 L619.7 557.6 L636.9 545.2 L634.6 544.2 L628.3 544.0 L582.4 548.8 L547.0 550.5 L511.5 550.8 L497.5 550.5 L492.8 549.6 L530.6 540.0 L638.0 516.7 L661.6 509.0 L681.0 500.3 L696.2 491.2 L710.6 480.9 L724.4 469.7 L739.8 455.0 L753.9 439.1 L764.7 425.0 L776.7 407.5 L781.4 398.2 L775.2 398.7 L734.5 410.9 L682.9 423.7 L547.1 449.9 L498.6 460.5 L481.4 465.0 L465.0 471.7 L456.4 477.9 L440.9 492.4 L412.5 524.1 L379.6 565.9 L323.7 643.7 L315.6 652.9 L327.5 623.4 L347.3 581.8 L362.6 553.8 L381.3 523.7 L399.7 497.6 L415.2 478.3 L435.1 458.0 L454.3 442.4 L472.1 430.8 L487.8 422.4 L500.7 416.6 L524.1 408.3 L565.4 398.3 L652.7 382.7 L690.9 374.7 L725.2 365.8 L742.0 360.1 L755.0 354.5 L770.8 346.4 L785.9 337.1 L800.3 326.7 L816.6 313.1 L831.9 298.3 L848.4 279.7 L863.7 260.2 L875.3 242.5 L865.0 242.0 L783.8 250.3 L716.6 255.8 L617.4 261.0 L550.0 262.9 L496.7 263.1 L418.7 260.9 L386.9 257.6 L362.4 253.6 L334.7 247.7 L296.8 238.1 L235.8 219.4 L149.3 187.8 Z";

export const FAZER_MARK_SVG =
  `<svg viewBox="145 184 735 656" shape-rendering="geometricPrecision" aria-hidden="true" focusable="false"><path fill="currentColor" d="${FAZER_MARK_PATH}" /></svg>`;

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
