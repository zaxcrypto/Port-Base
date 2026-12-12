/**
 * Stacking order for portaled overlays (drawers, wizard sheets, floating approval cards). A portal
 * opened from inside another overlay must always land above it, so every portal registers itself while
 * open and new ones stack on top of the highest live z, whatever their static `z-*` class says. Capped
 * below the toast (9999) and call island (10000) layers, which stay on top of everything.
 */
export const PORTAL_Z_CAP = 9000;

const active = new Map<number, number>();

/** Parses `z-50` / `z-[110]` into a number; anything else falls back (drawers default to 100). */
export function parseZIndexClass(zIndex: string | undefined, fallback = 100): number {
  const match = zIndex?.match(/^z-(?:\[(\d+)\]|(\d+))$/);
  const parsed = match ? Number(match[1] ?? match[2]) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

const highest = () => {
  let top = 0;
  for (const z of active.keys()) if (z > top) top = z;
  return top;
};

/** The z a newly opened portal should take: at least its own base, always above whatever is open. */
export function computePortalZ(zIndex: string | undefined): number {
  return Math.min(Math.max(parseZIndexClass(zIndex), highest() + 1), PORTAL_Z_CAP);
}

/** Claim a computed z while the portal is open; ref-counted so StrictMode/remounts stay consistent. */
export function registerPortalZ(z: number): () => void {
  active.set(z, (active.get(z) ?? 0) + 1);
  return () => {
    const count = (active.get(z) ?? 0) - 1;
    if (count <= 0) active.delete(z);
    else active.set(z, count);
  };
}
