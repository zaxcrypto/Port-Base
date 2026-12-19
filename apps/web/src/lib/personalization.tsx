"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useExtensionBootstrapState } from "@/lib/extension-bridge";
import { readNetworkMode, useNetworkMode } from "@/lib/network-mode-client";
import type { NetworkMode } from "@/lib/network-mode";

export type ColorPalette = "base-blue" | "purple" | "blue" | "red" | "green" | "mono" | "brown" | "cyan";

export interface ColorPaletteOption {
  id: ColorPalette;
  label: string;
  dotColor: string; // Preview dot color
  circleStyle: string; // Borderless circle background (diagonal split or solid)
  previewGradient: string;
  description: string;
}

export const COLOR_PALETTES: ColorPaletteOption[] = [
  {
    id: "base-blue",
    label: "Base Blue",
    dotColor: "#0000FF",
    circleStyle: "#0000FF",
    previewGradient: "from-[#0000ff] via-[#0000ff] to-[#0000ff]",
    description: "Electric Base Blue",
  },
  {
    id: "cyan",
    label: "Arc Cyan",
    dotColor: "#33b7dd",
    circleStyle: "#33b7dd",
    previewGradient: "from-[#33b7dd] via-[#2ba6c9] to-[#2192b3]",
    description: "Pure Vivid Sky Blue / Turquoise Cyan",
  },
  {
    id: "purple",
    label: "Dark Purple",
    dotColor: "#8b3dff",
    circleStyle: "#8b3dff",
    previewGradient: "from-[#06030a] via-[#2a0a4c] to-[#681cb3]",
    description: "Deep Obsidian & Rich Violet",
  },
  {
    id: "blue",
    label: "Dark Blue",
    dotColor: "#315cff",
    circleStyle: "#315cff",
    previewGradient: "from-[#020512] via-[#081d59] to-[#0f348e]",
    description: "Classic Royal Blue & Midnight",
  },
  {
    id: "red",
    label: "Dark Red",
    dotColor: "#e63946",
    circleStyle: "#e63946",
    previewGradient: "from-[#150204] via-[#5c0d16] to-[#8a1422]",
    description: "Crimson & Dark Burgundy",
  },
  {
    id: "green",
    label: "Dark Green",
    dotColor: "#2a9d8f",
    circleStyle: "#2a9d8f",
    previewGradient: "from-[#02120b] via-[#0a422a] to-[#126340]",
    description: "Emerald & Deep Forest",
  },
  {
    id: "brown",
    label: "Dark Brown",
    dotColor: "#c68b59",
    circleStyle: "#c68b59",
    previewGradient: "from-[#140a05] via-[#4a2612] to-[#753d1d]",
    description: "Espresso & Warm Bronze",
  },
  {
    id: "mono",
    label: "Black & White",
    dotColor: "#71717a",
    circleStyle: "#71717a",
    previewGradient: "from-[#050505] via-[#1c1c1f] to-[#333338]",
    description: "Monochrome & Slate",
  },
];

export const VALID_PALETTES: ColorPalette[] = ["base-blue", "cyan", "purple", "blue", "red", "green", "mono", "brown"];

/**
 * Mode-scoped palettes: Base Blue is the mainnet default and Arc Cyan the testnet default,
 * but every palette is a valid pick in both modes. The picks are stored per mode, so a
 * palette chosen in one mode can never leak across the network switch.
 */
const PALETTE_STORAGE_KEYS: Record<NetworkMode, string> = {
  mainnet: "fazer-palette-mainnet-v1",
  testnet: "fazer-palette-testnet-v1",
};
const LEGACY_PALETTE_STORAGE_KEY = "fazer-palette-v3";

/** True for every storage key that feeds palette resolution, mode-scoped or legacy. */
export function isPaletteStorageKey(key: string): boolean {
  return key === LEGACY_PALETTE_STORAGE_KEY || key === PALETTE_STORAGE_KEYS.mainnet || key === PALETTE_STORAGE_KEYS.testnet;
}

export function defaultPaletteForMode(mode: NetworkMode): ColorPalette {
  return mode === "testnet" ? "cyan" : "base-blue";
}

export function palettesForMode(mode: NetworkMode): ColorPaletteOption[] {
  void mode;
  return COLOR_PALETTES;
}

export function resolveStoredPaletteForMode(
  mode: NetworkMode,
  read: (key: string) => string | null = (key) => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
): ColorPalette {
  const valid = palettesForMode(mode).map((p) => p.id);
  const scoped = read(PALETTE_STORAGE_KEYS[mode]) as ColorPalette | null;
  if (scoped && valid.includes(scoped)) return scoped;
  if (mode === "testnet") {
    const legacy = read(LEGACY_PALETTE_STORAGE_KEY) as ColorPalette | null;
    if (legacy && valid.includes(legacy)) return legacy;
  }
  return defaultPaletteForMode(mode);
}

/**
 * Whether the worker-mirrored palette may be adopted for the active mode inside an extension
 * frame, and if so which palette. The mirror carries no mode tag of its own, so adoption is only
 * meaningful when the worker's mode agrees with the frame's (handled by the caller): under
 * agreement the mirror was necessarily reported by a surface in this same mode. Anything invalid
 * for the mode or matching the current resolution yields no adoption.
 */
export function resolveMirrorPaletteAdoption(
  mirror: unknown,
  mode: NetworkMode,
  current: ColorPalette,
): ColorPalette | null {
  if (typeof mirror !== "string") return null;
  const valid = palettesForMode(mode).map((p) => p.id) as string[];
  if (!valid.includes(mirror)) return null;
  return mirror === current ? null : (mirror as ColorPalette);
}

export type NotificationPosition =
  | "bottom-right"
  | "top-middle"
  | "bottom-middle"
  | "top-right";

export interface NotificationPositionOption {
  id: NotificationPosition;
  label: string;
  mobileLabel?: string;
  description: string;
}

export const NOTIFICATION_POSITIONS: NotificationPositionOption[] = [
  {
    id: "bottom-right",
    label: "Bottom Right",
    mobileLabel: "Bottom",
    description: "Desktop right panel / Mobile bottom",
  },
  {
    id: "top-middle",
    label: "Top Middle",
    mobileLabel: "Top",
    description: "Header Dynamic Island",
  },
  {
    id: "bottom-middle",
    label: "Bottom Middle",
    mobileLabel: "Bottom (Middle)",
    description: "Centered at the bottom of the main activity column",
  },
  {
    id: "top-right",
    label: "Top Right",
    mobileLabel: "Top (Right)",
    description: "Above right Quick Actions panel",
  },
];

const VALID_POSITIONS: NotificationPosition[] = [
  "bottom-right",
  "top-middle",
  "bottom-middle",
  "top-right",
];

interface PersonalizationContextType {
  palette: ColorPalette;
  setPalette: (palette: ColorPalette) => void;
  toastPosition: NotificationPosition;
  setToastPosition: (pos: NotificationPosition) => void;
}

const PersonalizationContext = createContext<PersonalizationContextType>({
  palette: "cyan",
  setPalette: () => {},
  toastPosition: "bottom-right",
  setToastPosition: () => {},
});

const ForcePaletteContext = createContext<(palette: ColorPalette | undefined) => void>(() => {});

/** Shows a palette in this frame without saving it as the visitor preference. */
export function useForcedPalette(palette: ColorPalette | null) {
  const force = useContext(ForcePaletteContext);
  useLayoutEffect(() => {
    if (!palette) return;
    force(palette);
    return () => force(undefined);
  }, [palette, force]);
}

const POSITION_STORAGE_KEY = "fazer-toast-position";

/**
 * Mode-scoping rule for shell-forced palettes: a force applies only under the network mode it
 * arrived in. The extension shell stamps the force from whatever palette the sync mirror carried
 * when the frame booted, so after a network switch it is by construction the OTHER mode's value -
 * and pinning it across the switch is what kept the side panel hero on Base Blue until reopen.
 */
export function resolveModeScopedForce(
  force: { palette: ColorPalette; mode: NetworkMode } | undefined,
  networkMode: NetworkMode,
): ColorPalette | undefined {
  return force && force.mode === networkMode ? force.palette : undefined;
}

export function PersonalizationProvider({ children }: { children: React.ReactNode }) {
  const [networkMode] = useNetworkMode();
  const [palette, setPaletteState] = useState<ColorPalette>(() => {
    if (typeof window === "undefined") return defaultPaletteForMode("mainnet");
    return resolveStoredPaletteForMode(readNetworkMode());
  });

  // A forced palette is mode-scoped: the extension shell stamps it from whatever palette the sync
  // mirror carried when the frame booted, so on a network switch it is by construction the OTHER
  // mode's value. Pinning it across the switch is what kept the side panel hero on Base Blue until
  // reopen. Keying the force to the mode it arrived under lets the reactive mode-scoped resolution
  // below own the new mode immediately, while the force re-applies if the shell re-pushes or the
  // user flips back.
  const [forcedPaletteState, setForcedPaletteState] = useState<{ palette: ColorPalette; mode: NetworkMode } | undefined>(undefined);
  const forcedPalette = resolveModeScopedForce(forcedPaletteState, networkMode);
  const activePalette = forcedPalette ?? palette;

  const [toastPosition, setToastPositionState] = useState<NotificationPosition>(() => {
    if (typeof window === "undefined") return "bottom-right";
    try {
      const stored = localStorage.getItem(POSITION_STORAGE_KEY) as NotificationPosition | null;
      if (stored && VALID_POSITIONS.includes(stored)) return stored;

      // Default: desktop -> bottom-right, mobile -> top-middle (Apple Dynamic Island)
      const isMobile = window.matchMedia("(max-width: 767px)").matches;
      return isMobile ? "top-middle" : "bottom-right";
    } catch {
      // ignored
    }
    return "bottom-right";
  });

  // Network switch: load the other mode's own stored palette (Base Blue default on
  // mainnet, Arc Cyan on testnet) without touching its saved preference. Adjusted
  // during render so the data-palette attribute never lags a frame behind.
  const [resolvedMode, setResolvedMode] = useState(networkMode);
  if (resolvedMode !== networkMode) {
    setResolvedMode(networkMode);
    setPaletteState(resolveStoredPaletteForMode(networkMode));
  }

  // Partitioned frame convergence: inside the extension's float/popup/panel frames, localStorage
  // is partitioned per embedding site, so a palette picked on the website never reaches this
  // document through storage events. The worker's mirror is the only cross-surface channel, and
  // it is untagged - so adopt it exactly once per mode per page load, and only while the worker's
  // mode agrees with the frame's, which is the proof the mirror was reported under this same mode
  // and not carried over a network flip. Live re-adoption on every push is deliberately absent:
  // the echo re-pushes that re-pin stale cross-mode values are indistinguishable from truth
  // untagged, and the next mount re-converges regardless. Adjusted during render - the same
  // pattern the network-switch resolution above uses - so the corrected palette never lags a
  // frame behind; the key write rides the passive flush below.
  const extensionBootstrap = useExtensionBootstrapState();
  const [mirrorCheckedForMode, setMirrorCheckedForMode] = useState<NetworkMode | null>(null);
  const [mirrorAdoption, setMirrorAdoption] = useState<{ mode: NetworkMode; palette: ColorPalette } | null>(null);
  const inIframe = typeof window !== "undefined" && window.top !== window.self;
  if (
    inIframe &&
    extensionBootstrap &&
    extensionBootstrap.networkMode === networkMode &&
    mirrorCheckedForMode !== networkMode
  ) {
    setMirrorCheckedForMode(networkMode);
    const adoption = resolveMirrorPaletteAdoption(extensionBootstrap.theme?.palette, networkMode, palette);
    if (adoption) {
      setPaletteState(adoption);
      setMirrorAdoption({ mode: networkMode, palette: adoption });
    }
  }

  // Passive flush for the mirror adoption's partition write, keyed on the adoption state itself
  // so nothing outside a commit ever touches storage.
  useEffect(() => {
    if (!mirrorAdoption) return;
    try {
      window.localStorage.setItem(PALETTE_STORAGE_KEYS[mirrorAdoption.mode], mirrorAdoption.palette);
    } catch {
      // Partitioned storage can refuse writes; the in-memory adoption above still converged this frame.
    }
  }, [mirrorAdoption]);

  // Cross-surface fidelity without any shell echo in the path: every palette pick in any Fazer
  // document writes the mode-scoped key, and storage events reach every OTHER same-origin
  // document - the side panel frame included - so legitimate changes propagate truthfully while
  // the extension shell's untagged mirror pushes never enter the resolution at all.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && !isPaletteStorageKey(event.key)) return;
      setPaletteState(resolveStoredPaletteForMode(readNetworkMode()));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Single source of truth: the provider is the only post-hydration writer of
  // data-palette. Stamping is a layout effect (pre-paint, so the attribute can
  // never lag the palette state a frame behind), and a MutationObserver repairs
  // any drift left by a non-React writer or a write between equal-valued commits.
  const activePaletteRef = useRef(activePalette);
  useLayoutEffect(() => {
    activePaletteRef.current = activePalette;
    const root = document.documentElement;
    try {
      root.setAttribute("data-palette", activePalette);
      const heal = () => {
        if (root.getAttribute("data-palette") !== activePaletteRef.current) {
          root.setAttribute("data-palette", activePaletteRef.current);
        }
      };
      const observer = new MutationObserver(heal);
      observer.observe(root, { attributes: true, attributeFilter: ["data-palette"] });
      return () => observer.disconnect();
    } catch {
      // ignored
    }
  }, [activePalette]);

  const setPalette = (newPalette: ColorPalette) => {
    setPaletteState(newPalette);
    try {
      localStorage.setItem(PALETTE_STORAGE_KEYS[networkMode], newPalette);
      if (!forcedPalette) document.documentElement.setAttribute("data-palette", newPalette);
    } catch {
      // ignored
    }
  };

  const setToastPosition = (pos: NotificationPosition) => {
    setToastPositionState(pos);
    try {
      localStorage.setItem(POSITION_STORAGE_KEY, pos);
    } catch {
      // ignored
    }
  };

  // Stable identity is load-bearing: if the setter changed every time the mode did, a forcing
  // consumer's effect would re-fire on the switch itself and re-pin the stale palette under the
  // new mode, defeating the mode scoping above. Reading the live mode imperatively at push time
  // keeps the callback stable while stamping whichever mode is current when the shell actually
  // pushes a palette.
  const forcePalette = useCallback((next: ColorPalette | undefined) => {
    setForcedPaletteState(next ? { palette: next, mode: readNetworkMode() } : undefined);
  }, []);

  return (
    <PersonalizationContext.Provider
      value={{ palette: activePalette, setPalette, toastPosition, setToastPosition }}
    >
      <ForcePaletteContext.Provider value={forcePalette}>{children}</ForcePaletteContext.Provider>
    </PersonalizationContext.Provider>
  );
}

export function usePersonalization() {
  return useContext(PersonalizationContext);
}
