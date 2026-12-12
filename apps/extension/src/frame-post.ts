/**
 * Posts a message into an embedded Fazer iframe without ever throwing. Two races make a raw
 * `postMessage(msg, webOrigin)` blow up with "target origin does not match recipient window":
 *  - the popup/state store pushes before the frame's navigation to fazer.pro has committed
 *    (the window is still on the extension origin), and
 *  - the frame starts navigating away (a boot redirect or an in-frame link) while an async
 *    answer to its request is still on the way back.
 * Both are harmless: anything pushed before commit is re-requested by the frame itself once
 * it is up (`fazer/iframe-ready` triggers a forced state push), and an answer lost to a
 * navigation race is irrelevant to the page that just left. Chrome still logs the thrown
 * DOMException onto the extension's error page even when delivery never mattered, so every
 * frame post goes through here.
 */
/**
 * True while the frame's window is still on OUR origin (about:blank inherits it, as does a blocked-load error
 * page): reading its location succeeds only for a same-origin window. Once the navigation to the web origin has
 * committed the read throws a SecurityError. Chrome logs a mismatched `postMessage` onto the extension's error
 * page itself, a try/catch cannot stop that, so the check has to happen before posting.
 */
export function frameStillOnOwnOrigin(win: Window, ownOrigin: string): boolean {
  try {
    return win.location.origin === ownOrigin;
  } catch {
    return false;
  }
}

export function postToFrame(frame: HTMLIFrameElement, webOrigin: string, message: unknown): void {
  if (!frame.contentWindow) return;
  if (frameStillOnOwnOrigin(frame.contentWindow, globalThis.location?.origin ?? "")) return;
  try {
    frame.contentWindow.postMessage(message, webOrigin);
  } catch {
    // Navigation race described above; delivery is best-effort by design.
  }
}
