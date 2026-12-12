"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useReducedMotion } from "@/lib/use-reduced-motion";

/**
 * The demo documents' playback runtime: a scripted timeline that pauses while the frame is off
 * screen or the tab is hidden, a touch indicator that shows where each tap lands, and keypad input
 * delivered as real keydown events so the real PinPad and NumericKeypad handle it themselves.
 */

const USER_INPUT_EVENTS = [
  "click",
  "auxclick",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "touchstart",
  "touchend",
  "keydown",
  "keypress",
  "keyup",
  "beforeinput",
  "input",
  "paste",
  "change",
  "submit",
  "drop",
  "dragstart",
  "contextmenu",
] as const;

/**
 * Makes a demo document inert to real visitors while leaving its scripted playback intact. Browser
 * input events are trusted; the scenes' own `element.click()` calls and KeyboardEvents are not, so
 * trusted input can be stopped in the capture phase without freezing the autoplay.
 */
export function DemoInteractionLock() {
  useEffect(() => {
    const block = (event: Event) => {
      if (!event.isTrusted) return;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of USER_INPUT_EVENTS) document.addEventListener(type, block, true);
    return () => {
      for (const type of USER_INPUT_EVENTS) document.removeEventListener(type, block, true);
    };
  }, []);
  return null;
}

export const DEMO_MESSAGE = "fazer-landing-demo";
export type DemoControlMessage = { type: typeof DEMO_MESSAGE; playing: boolean };

export const DEMO_STATUS = "fazer-landing-demo-status";
export type DemoStatusMessage = {
  type: typeof DEMO_STATUS;
  /** Which demo recipient this loop pays (index into DEMO_RECIPIENTS). */
  index: number;
  phase: "ready" | "confirming" | "sent";
  platform: "x" | "telegram" | "discord";
  amount: string;
  handle: string;
  total: number;
  /** The send wizard's full state, so a mirrored desktop frame replays the same payment step for step. */
  scene?: {
    open: boolean;
    step: "mode" | "social-select" | "social-handle" | "amount" | "review" | "status";
    typed: string;
    lookup: "idle" | "loading" | "found";
    typedAmount: string;
    sending: boolean;
    pin: "idle" | "enter" | "verifying";
  };
};

/** Posts the demo's payment state to the embedding landing page, same origin only. */
export function postDemoStatus(status: Omit<DemoStatusMessage, "type">) {
  if (typeof window === "undefined" || window.parent === window) return;
  window.parent.postMessage({ type: DEMO_STATUS, ...status }, window.location.origin);
}

/** Thrown inside a script when the scene unmounts, so the loop stops wherever it is. */
class SceneStopped extends Error {}

export type SceneContext = {
  /** Resolves after `ms` of playing time; pauses while the frame is off screen. */
  wait: (ms: number) => Promise<void>;
  /**
   * Shows a tap on the element (finger indicator + press). The scene applies what the tap does;
   * `click` also clicks it, for real components whose state the scene doesn't own.
   */
  tap: (target: Element | null | undefined, options?: { click?: boolean; fast?: boolean }) => Promise<void>;
  /** Sends keys one by one as keydown events on window, `gap` ms apart. */
  type: (keys: string, gap?: number) => Promise<void>;
  /** Waits until `find()` returns an element, for up to `timeout` ms. */
  find: <T extends Element>(find: () => T | null | undefined, timeout?: number) => Promise<T>;
};

/** Parent-controlled playback: the landing page posts `playing` as the frame enters or leaves view. */
function usePlaying(): boolean {
  const [framePlaying, setFramePlaying] = useState(true);
  const visible = useSyncExternalStore(
    (cb) => {
      document.addEventListener("visibilitychange", cb);
      return () => document.removeEventListener("visibilitychange", cb);
    },
    () => document.visibilityState === "visible",
    () => true,
  );
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      const data = event.data as Partial<DemoControlMessage> | null;
      if (data?.type === DEMO_MESSAGE && typeof data.playing === "boolean") setFramePlaying(data.playing);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return framePlaying && visible;
}

type TouchState = { x: number; y: number; visible: boolean; pressing: boolean; id: number };
let touchState: TouchState = { x: 0, y: 0, visible: false, pressing: false, id: 0 };
const touchListeners = new Set<() => void>();
function setTouch(next: Partial<TouchState>) {
  touchState = { ...touchState, ...next };
  touchListeners.forEach((l) => l());
}

/** The finger indicator: a soft disc that glides to each target and presses. Decorative. */
export function DemoTouch() {
  const state = useSyncExternalStore(
    (cb) => {
      touchListeners.add(cb);
      return () => touchListeners.delete(cb);
    },
    () => touchState,
    () => touchState,
  );
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none fixed left-0 top-0 z-[10000] size-11 rounded-full border border-white/70 bg-foreground/15 shadow-[0_6px_18px_rgba(13,16,23,0.18)] backdrop-blur-[2px] dark:border-white/40 dark:bg-white/25"
      style={{
        transform: `translate3d(${state.x - 22}px, ${state.y - 22}px, 0) scale(${state.pressing ? 0.82 : 1})`,
        opacity: state.visible ? 1 : 0,
        transition:
          "transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out",
      }}
    />
  );
}

/**
 * Runs `script` in a loop for as long as the scene is mounted. Reduced motion skips the loop: the
 * scene renders its resting state instead.
 */
export function useSceneLoop(script: (ctx: SceneContext) => Promise<void>) {
  const playing = usePlaying();
  const reduce = useReducedMotion();
  const playingRef = useRef(playing);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  const scriptRef = useRef(script);
  useEffect(() => {
    scriptRef.current = script;
  });

  useEffect(() => {
    if (reduce) return;
    let alive = true;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          timers.delete(t);
          resolve();
        }, ms);
        timers.add(t);
      });
    const check = () => {
      if (!alive) throw new SceneStopped();
    };
    const wait = async (ms: number) => {
      let left = ms;
      while (left > 0) {
        check();
        const step = Math.min(left, 100);
        await later(step);
        check();
        if (playingRef.current) left -= step;
      }
    };
    const tap = async (target: Element | null | undefined, options?: { click?: boolean; fast?: boolean }) => {
      check();
      if (!target) return;
      const box = target.getBoundingClientRect();
      setTouch({ x: box.left + box.width / 2, y: box.top + box.height / 2, visible: true, pressing: false });
      if (options?.fast) {
        await wait(110);
        setTouch({ pressing: true });
        await wait(70);
        if (options.click && target instanceof HTMLButtonElement) target.click();
        setTouch({ pressing: false });
        await wait(40);
        setTouch({ visible: false });
        return;
      }
      await wait(560);
      setTouch({ pressing: true });
      await wait(150);
      if (options?.click && target instanceof HTMLButtonElement) target.click();
      setTouch({ pressing: false });
      await wait(220);
      setTouch({ visible: false });
    };
    const type = async (keys: string, gap = 170) => {
      for (const key of keys) {
        await wait(gap);
        window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      }
    };
    const find = async <T extends Element>(get: () => T | null | undefined, timeout = 4000) => {
      let spent = 0;
      for (;;) {
        check();
        const el = get();
        if (el) return el;
        if (spent >= timeout) throw new SceneStopped();
        await later(60);
        spent += 60;
      }
    };
    const ctx: SceneContext = { wait, tap, type, find };
    void (async () => {
      while (alive) {
        try {
          await scriptRef.current(ctx);
        } catch (error) {
          if (!(error instanceof SceneStopped)) throw error;
          if (alive) await later(400);
        }
      }
    })();
    return () => {
      alive = false;
      timers.forEach(clearTimeout);
      setTouch({ visible: false, pressing: false });
    };
  }, [reduce]);

  return { reduce };
}

/** One-off tap flash outside a scene loop, for mirrored frames re-enacting the master's taps. */
export async function demoTapFlash(target: Element | null | undefined) {
  if (!target) return;
  const box = target.getBoundingClientRect();
  setTouch({ x: box.left + box.width / 2, y: box.top + box.height / 2, visible: true, pressing: false });
  await new Promise((resolve) => setTimeout(resolve, 180));
  setTouch({ pressing: true });
  await new Promise((resolve) => setTimeout(resolve, 110));
  setTouch({ pressing: false });
  await new Promise((resolve) => setTimeout(resolve, 60));
  setTouch({ visible: false });
}

/** The first button (or link) under `root` whose text or aria-label contains `text`. */
export function findControl(text: string, root: ParentNode = document): HTMLElement | null {
  const wanted = text.toLowerCase();
  for (const el of root.querySelectorAll<HTMLElement>("button, a, [role=button]")) {
    const label = `${el.getAttribute("aria-label") ?? ""} ${el.textContent ?? ""}`.toLowerCase();
    if (label.includes(wanted)) return el;
  }
  return null;
}
