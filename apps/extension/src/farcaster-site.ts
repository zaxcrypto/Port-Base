import { farcasterUsernameFromPath } from "./handle.ts";
import { applyNativePayButtonTheme, type PaySite } from "./pay-button.ts";

/**
 * Farcaster's pages carry no test IDs, so the profile header is found by what any profile shows: the link
 * to the account's followers, and the profile photo in the row above the account's name.
 */

/** Smaller pictures in a header are other people's, like the followers you know in common. */
const PHOTO_MIN_PX = 40;
const GAP_PX = 8;

/** The row with this username's profile photo, if that profile's header is on screen. */
function photoRow(username: string): HTMLElement | null {
  const followers = document.querySelector(`a[href="/${username}/followers"]`);
  for (let node = followers?.parentElement; node && node !== document.body; node = node.parentElement) {
    const before = node.previousElementSibling;
    if (before instanceof HTMLElement && Array.from(before.querySelectorAll("img")).some((img) => img.getBoundingClientRect().width >= PHOTO_MIN_PX)) {
      return before;
    }
  }
  return null;
}

/** Your own profile offers Edit profile instead of Follow, and paying yourself makes no sense. */
function isOwnProfile(row: HTMLElement): boolean {
  return Array.from(row.querySelectorAll("button, a")).some((control) => /^edit profile$/i.test(control.textContent?.trim() ?? ""));
}

/**
 * Farcaster: signed in, its buttons (Follow and the rest) sit at the end of the photo row, and Pay goes
 * first among them, their height. Signed out the row has only the photo, and Pay sits at its end.
 */
export const FARCASTER_SITE: PaySite = {
  platform: "farcaster",
  usernameFromPath: farcasterUsernameFromPath,
  place(username, host) {
    const row = photoRow(username);
    if (!row || isOwnProfile(row)) return false;
    const actions = Array.from(row.children).find((child) => child !== host && !child.querySelector("img") && child.querySelector("button"));
    const buttons = actions ? Array.from(actions.querySelectorAll("button")).filter((b) => !host.contains(b)) : [];
    const beside = buttons[buttons.length - 1] ?? buttons[0] ?? null;
    if (actions) {
      if (actions.firstElementChild !== host) actions.prepend(host);
    } else if (row.lastElementChild !== host) {
      row.append(host);
    }
    host.style.margin = `0 ${GAP_PX}px 0 0`;
    if (beside) host.style.setProperty("--dots-size", `${Math.round(beside.getBoundingClientRect().height) || 36}px`);
    else host.style.removeProperty("--dots-size");
    applyNativePayButtonTheme(host, beside, { surfaceFrom: row, fallback: "surface" });
    return true;
  },
  label: (username) => `Pay @${username} on Farcaster with Fazer`,
};
