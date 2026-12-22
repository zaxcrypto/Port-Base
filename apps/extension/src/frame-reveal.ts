import { isReady } from "./messages.ts";

/** How long the splash may show if the website never says it's ready (an older site, or a slow network). */
const FALLBACK_MS = 3_500;
/** Short grace window after iframe load for non-strict frames when fazer/ready is delayed or suppressed. */
export const LOAD_GRACE_MS = 450;
export const FRAME_SLOW_MS = 3_500;
export const FRAME_LOAD_TIMEOUT_MS = 12_000;

/**
 * The popup and the side panel open on a Fazer splash and fade the website in over it once the site says it
 * has something to show ({ type: "fazer/ready" }), so nobody sees a blank frame or loading skeletons. The
 * page's body carries `ready` while the site shows. Returns the way to load a page into the frame: each
 * load shows the splash again.
 */
export function revealWhenReady(
  frame: HTMLIFrameElement,
  webOrigin: string,
  waitForReady = false,
  onReady?: () => void,
  onError?: () => void,
  onSlow?: () => void,
): (src: string) => void {
  let fallback: ReturnType<typeof setTimeout> | undefined;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;

  function clearTimers(): void {
    clearTimeout(fallback);
    clearTimeout(loadTimer);
    clearTimeout(slowTimer);
    fallback = undefined;
    loadTimer = undefined;
    slowTimer = undefined;
  }

  function reveal(): void {
    clearTimers();
    document.body.classList.add("ready");
    onReady?.();
  }

  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.origin !== webOrigin) return;
    if (isReady(event.data)) reveal();
  });

  if (typeof frame.addEventListener === "function") {
    frame.addEventListener("load", () => {
      if (waitForReady || onError || document.body.classList.contains("ready")) return;
      clearTimeout(loadTimer);
      loadTimer = setTimeout(reveal, LOAD_GRACE_MS);
    });
    frame.addEventListener("error", () => {
      clearTimers();
      if (!document.body.classList.contains("ready")) onError?.();
    });
  }

  return (src: string) => {
    document.body.classList.remove("ready");
    clearTimers();
    if (onError) {
      if (onSlow) {
        slowTimer = setTimeout(() => {
          if (!document.body.classList.contains("ready")) onSlow();
        }, FRAME_SLOW_MS);
      }
      fallback = setTimeout(() => {
        if (!document.body.classList.contains("ready")) onError();
      }, FRAME_LOAD_TIMEOUT_MS);
    } else if (!waitForReady) {
      fallback = setTimeout(reveal, FALLBACK_MS);
    }
    frame.src = src;
  };
}
