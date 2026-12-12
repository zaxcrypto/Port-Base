import type { ColorPalette } from "./personalization";
import type { ExtensionSurface } from "./extension-surface";

export interface LockMascotTheme {
  id: ColorPalette;
  label: string;
  hi: string;
  mid: string;
  base: string;
  deep: string;
  accentLight: string;
  accentDark: string;
}

export const LOCK_MASCOT_THEMES: LockMascotTheme[] = [
  { id: "base-blue", label: "Base Blue", hi: "#dbdbfe", mid: "#4d4dff", base: "#0000ff", deep: "#0000a8", accentLight: "#0000ff", accentDark: "#4d4dff" },
  { id: "cyan", label: "Arc Cyan", hi: "#e0f7fe", mid: "#67d0ee", base: "#33b7dd", deep: "#16708b", accentLight: "#33b7dd", accentDark: "#33b7dd" },
  { id: "purple", label: "Dark Purple", hi: "#f3e8ff", mid: "#b87aff", base: "#8b3dff", deep: "#3b0a6e", accentLight: "#8b3dff", accentDark: "#b87aff" },
  { id: "blue", label: "Dark Blue", hi: "#a9baff", mid: "#4f74ff", base: "#315cff", deep: "#1d3bc4", accentLight: "#315cff", accentDark: "#8ea7ff" },
  { id: "red", label: "Dark Red", hi: "#fca5a5", mid: "#f87171", base: "#e61937", deep: "#7d0d1e", accentLight: "#e61937", accentDark: "#f87171" },
  { id: "green", label: "Dark Green", hi: "#a7f3d0", mid: "#34d399", base: "#10b981", deep: "#054023", accentLight: "#10b981", accentDark: "#34d399" },
  { id: "brown", label: "Dark Brown", hi: "#fde68a", mid: "#f59e0b", base: "#c2672b", deep: "#3d1d0c", accentLight: "#c2672b", accentDark: "#f59e0b" },
  { id: "mono", label: "Black & White", hi: "#f4f4f5", mid: "#d4d4d8", base: "#71717a", deep: "#18181b", accentLight: "#18181b", accentDark: "#f4f4f5" },
];

export const LOCK_MASCOT_CYCLE_MS = 2000;

export function nextMascotThemeIndex(currentIndex: number): number {
  return (currentIndex + 1) % LOCK_MASCOT_THEMES.length;
}

export function mascotThemeIndexForPalette(palette: ColorPalette): number {
  const index = LOCK_MASCOT_THEMES.findIndex((theme) => theme.id === palette);
  return index < 0 ? 0 : index;
}

export function mascotSphereBackground(theme: LockMascotTheme): string {
  return `radial-gradient(circle at 32% 28%, ${theme.hi} 0%, ${theme.mid} 24%, ${theme.base} 52%, ${theme.deep} 100%)`;
}

export function isCompactLockSurfaceEnv(opts: {
  extensionSurface: ExtensionSurface | null;
  isTma: boolean;
  isCapacitor: boolean;
  isMobileViewport: boolean;
}): boolean {
  return Boolean(opts.extensionSurface) || opts.isTma || opts.isCapacitor || opts.isMobileViewport;
}
