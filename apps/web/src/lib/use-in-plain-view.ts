"use client";

import { useEffect, useState } from "react";

/** How long a button must have been in plain view before it works, so it can't be slid under a click. */
const SETTLED_MS = 500;
/** How long it has to stay out of plain view before that's worth telling the person. */
const COVERED_MS = 1_200;

/** IntersectionObserver v2, which TypeScript's DOM types don't describe yet. */
type VisibilityInit = IntersectionObserverInit & { trackVisibility: boolean; delay: number };
type VisibilityEntry = IntersectionObserverEntry & { isVisible?: boolean };
const VISIBILITY: VisibilityInit = { threshold: [0, 0.99, 1], trackVisibility: true, delay: 100 };

type PlainViewState = { plain: boolean; covered: boolean; unsupported: boolean };

/**
 * `unsupported` is true when the browser cannot report occlusion at all: entries never carry
 * IntersectionObserver v2's `isVisible` (Firefox, Safari, WKWebView). That is not the same as
 * being covered - nothing may be over the element, the browser just cannot prove it - so the
 * state stays fail-closed (`plain` never grants) while letting the interface explain what is
 * actually wrong and offer a top-level escape instead of a permanent dead end.
 */
export function observePlainView(element: Element, update: (state: PlainViewState) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: IntersectionObserver | undefined;
  let lastKey: "visible" | "hidden" | "unsupported" | null = null;
  let active = true;
  const report = (visible: boolean, v2: boolean) => {
    if (!active) return;
    const key = !v2 ? "unsupported" : visible ? "visible" : "hidden";
    if (key === lastKey) return;
    lastKey = key;
    clearTimeout(timer);
    if (!v2) {
      update({ plain: false, covered: false, unsupported: true });
      return;
    }
    update({ plain: false, covered: false, unsupported: false });
    timer = setTimeout(() => {
      if (active) update({ plain: visible, covered: !visible, unsupported: false });
    }, visible ? SETTLED_MS : COVERED_MS);
  };
  try {
    observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1] as VisibilityEntry | undefined;
      // With trackVisibility a v2 browser always answers isVisible; its absence in the entry
      // means the browser does not implement it, no matter how the ratios look.
      report(entry?.isVisible === true && entry.intersectionRatio >= 0.99, typeof entry?.isVisible === "boolean");
    }, VISIBILITY);
    observer.observe(element);
  } catch {
    report(false, false);
  }
  return () => { active = false; observer?.disconnect(); clearTimeout(timer); };
}

/**
 * Whether `element` is in plain view, as the browser itself reports it (IntersectionObserver v2): wholly on
 * screen, nothing drawn over it, at full opacity, and not stretched or filtered, for half a second now. A
 * page that frames Fazer can't fake that, so the wallet drawn on another site's page only moves money while
 * it holds. `covered` turns true once it has been out of plain view for a while. Without `enabled` it is
 * always plain. A browser that can't tell counts as unsupported: still never plain, but honestly
 * distinct from covered so the interface can say what is actually wrong.
 */
export function useInPlainView(element: Element | null, enabled: boolean): { plain: boolean; covered: boolean; unsupported: boolean } {
  const [plainFor, setPlainFor] = useState<Element | null>(null);
  const [coveredFor, setCoveredFor] = useState<Element | null>(null);
  const [unsupportedFor, setUnsupportedFor] = useState<Element | null>(null);

  const [previous, setPrevious] = useState({ element, enabled });
  if (previous.element !== element || previous.enabled !== enabled) {
    setPrevious({ element, enabled });
    setPlainFor(null);
    setCoveredFor(null);
    setUnsupportedFor(null);
  }

  useEffect(() => {
    if (!enabled || !element) return;
    return observePlainView(element, (state) => {
      setPlainFor(state.plain ? element : null);
      setCoveredFor(state.covered ? element : null);
      setUnsupportedFor(state.unsupported ? element : null);
    });
  }, [element, enabled]);

  if (!enabled) return { plain: true, covered: false, unsupported: false };
  return {
    plain: element !== null && plainFor === element,
    covered: element !== null && coveredFor === element,
    unsupported: element !== null && unsupportedFor === element,
  };
}
