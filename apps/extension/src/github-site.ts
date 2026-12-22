import { githubUsernameFromPath } from "./handle.ts";
import { applyNativePayButtonTheme, type PaySite } from "./pay-button.ts";

const GAP_PX = 8;

/**
 * The row with a profile's Follow button (and Sponsor, where there is one), if that username's profile is
 * on screen. Your own profile offers Edit profile instead, and paying yourself makes no sense.
 */
function followRow(username: string): HTMLElement | null {
  const nickname = document.querySelector(".vcard-names .vcard-username");
  if (nickname?.textContent?.trim().toLowerCase() !== username.toLowerCase()) return null;
  const card = nickname.closest(".js-profile-editable-replace");
  if (!card || card.querySelector(".js-profile-editable-edit-button")) return null;
  return card.querySelector<HTMLElement>(".js-user-profile-follow-button")?.closest<HTMLElement>(".d-flex") ?? null;
}

/** GitHub: the Pay button goes at the end of the Follow row in a profile's sidebar, as tall as Follow. */
export const GITHUB_SITE: PaySite = {
  platform: "github",
  usernameFromPath: githubUsernameFromPath,
  place(username, host) {
    const row = followRow(username);
    if (!row) return false;
    if (row.lastElementChild !== host) row.append(host);
    const follow = row.querySelector(".btn");
    host.style.margin = `0 0 0 ${GAP_PX}px`;
    host.style.alignSelf = "flex-start";
    if (follow) host.style.setProperty("--dots-size", `${Math.round(follow.getBoundingClientRect().height) || 32}px`);
    applyNativePayButtonTheme(host, follow, { surfaceFrom: row, fallback: "surface" });
    return true;
  },
  label: (username) => `Pay @${username} on GitHub with Fazer`,
};
