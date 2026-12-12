"use client";

/**
 * Cross-hook dedupe flag shared by `use-live-wallet` (the unread-count probe) and
 * `use-notifications` (the open drawer's page fetch): while a page fetch is running its response
 * refreshes the shared unread count, so the cheap probe skips that cycle. A separate module keeps
 * the two hooks import-cycle-free.
 */

let depth = 0;

export function beginNotificationsListFetch(): () => void {
  depth += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    depth = Math.max(0, depth - 1);
  };
}

export function isNotificationsListInflight(): boolean {
  return depth > 0;
}

export function resetNotificationsInflightForTests(): void {
  depth = 0;
}
