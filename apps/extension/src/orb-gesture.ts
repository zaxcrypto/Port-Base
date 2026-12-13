/**
 * Genuine-user-gesture verification for the floating orb's call controls.
 *
 * The orb renders inside a closed shadow root on pages Fazer does not control, so the host page
 * can never reach the buttons themselves - but it can try to move them under the user's pointer
 * mid-click, or clickjack with overlays. Two independent signals make a press count as genuine:
 *
 * - `isTrusted`: the browser stamps real user input; anything script-dispatched is refused.
 * - the press sequence: a real pointer press is a trusted pointerdown followed by a trusted
 *   pointerup landing inside the same button's bounds within a human time window. Keyboard and
 *   other non-pointer genuine activation arms the button through the trusted keydown path
 *   instead. An attack that slides the button under the cursor mid-press breaks the sequence.
 *
 * All logic here is pure and millisecond-explicit so tests drive it without timers.
 */

export interface TrustednessEvent {
  isTrusted?: boolean;
}

/** Only browser-stamped user input counts; script-dispatched events are never genuine. */
export function isGenuineEvent(event: TrustednessEvent): boolean {
  return event.isTrusted === true;
}

export interface GesturePoint {
  x: number;
  y: number;
}

export interface GestureRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const POINTER_SEQUENCE_WINDOW_MS = 1500;
const ARMED_VALIDITY_MS = 600;

export interface AcceptGestureTracker {
  notePointerDown(point: GesturePoint, nowMs: number): void;
  notePointerUp(point: GesturePoint, rect: GestureRect, nowMs: number): void;
  noteTrustedKeyDown(nowMs: number): void;
  isArmed(nowMs: number): boolean;
  reset(): void;
}

function insideRect(point: GesturePoint, rect: GestureRect): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.left + rect.width &&
    point.y >= rect.top &&
    point.y <= rect.top + rect.height
  );
}

export function createAcceptGestureTracker(): AcceptGestureTracker {
  let downAt: { point: GesturePoint; atMs: number } | null = null;
  let armedUntilMs = -1;
  return {
    notePointerDown(point, nowMs) {
      downAt = { point, atMs: nowMs };
    },
    notePointerUp(point, rect, nowMs) {
      const down = downAt;
      downAt = null;
      if (!down) return;
      if (nowMs - down.atMs > POINTER_SEQUENCE_WINDOW_MS) return;
      // Both the release and the initial press must land inside the button: a press that began
      // elsewhere (the button slid under the cursor mid-click, the heart of a moving clickjack)
      // never arms accept.
      if (!insideRect(point, rect) || !insideRect(down.point, rect)) return;
      armedUntilMs = nowMs + ARMED_VALIDITY_MS;
    },
    noteTrustedKeyDown(nowMs) {
      armedUntilMs = nowMs + ARMED_VALIDITY_MS;
    },
    isArmed(nowMs) {
      return nowMs <= armedUntilMs;
    },
    reset() {
      downAt = null;
      armedUntilMs = -1;
    },
  };
}
