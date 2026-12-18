import {
  ALL_SITES_ORIGINS,
  asOrbSitesPrefs,
  DEFAULT_ORB_MATCHES,
  domainToMatchPatterns,
  normalizeCustomDomain,
  ORB_SITES_KEY,
  ORB_SITES_SYNC_MESSAGE,
  type OrbSitesPrefs,
} from "./orb-sites.ts";
import { readLocalStorage, sendRuntimeMessage, writeLocalStorage } from "./extension-context.ts";

/**
 * The Orb Websites settings page (options.html): lists the built-in sites, lets the user add or
 * remove custom domains, and exposes the all-websites opt-in. Every add/remove asks Chrome for
 * the matching optional host permission inside the click's user gesture, then saves the prefs
 * and pings the worker to re-register the dynamic content script.
 */

const defaultSitesEl = document.getElementById("default-sites") as HTMLUListElement;
const customListEl = document.getElementById("custom-list") as HTMLUListElement;
const emptyEl = document.getElementById("empty") as HTMLParagraphElement;
const errorEl = document.getElementById("error") as HTMLParagraphElement;
const formEl = document.getElementById("add-form") as HTMLFormElement;
const inputEl = document.getElementById("domain-input") as HTMLInputElement;
const allSitesEl = document.getElementById("all-sites") as HTMLInputElement;

let prefs: OrbSitesPrefs = { customDomains: [], allSites: false };

const BUILT_IN_LABELS: [pattern: string, label: string][] = [
  ["https://x.com/*", "X (Twitter)"],
  ["https://www.youtube.com/*", "YouTube"],
  ["https://www.twitch.tv/*", "Twitch"],
  ["https://kick.com/*", "Kick"],
  ["https://discord.com/*", "Discord"],
  ["https://github.com/*", "GitHub"],
  ["https://farcaster.xyz/*", "Farcaster"],
  ["https://warpcast.com/*", "Warpcast"],
  ["https://mail.google.com/*", "Gmail"],
];

function renderDefaults(): void {
  defaultSitesEl.replaceChildren();
  for (const [pattern, label] of BUILT_IN_LABELS) {
    if (!DEFAULT_ORB_MATCHES.includes(pattern as (typeof DEFAULT_ORB_MATCHES)[number])) continue;
    const item = document.createElement("li");
    item.textContent = label;
    defaultSitesEl.append(item);
  }
}

function render(): void {
  customListEl.replaceChildren();
  emptyEl.hidden = prefs.customDomains.length > 0;
  for (const domain of prefs.customDomains) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = domain;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "ghost";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => void removeDomain(domain));
    item.append(name, remove);
    customListEl.append(item);
  }
  allSitesEl.checked = prefs.allSites;
}

function showError(message: string): void {
  errorEl.textContent = message;
}

async function savePrefs(next: OrbSitesPrefs): Promise<void> {
  prefs = next;
  await writeLocalStorage({ [ORB_SITES_KEY]: prefs });
  void sendRuntimeMessage({ type: ORB_SITES_SYNC_MESSAGE });
  render();
}

async function addDomain(input: string): Promise<void> {
  const domain = normalizeCustomDomain(input);
  if (!domain) {
    showError("Enter a valid domain like tradingview.com or notion.so.");
    return;
  }
  if (prefs.customDomains.includes(domain)) {
    showError("That website is already on the list.");
    return;
  }
  showError("");
  const origins = domainToMatchPatterns(domain);
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  if (!granted) {
    showError("Chrome did not grant access to that site, so it was not added.");
    return;
  }
  await savePrefs({ ...prefs, customDomains: [...prefs.customDomains, domain] });
}

async function removeDomain(domain: string): Promise<void> {
  const next = { ...prefs, customDomains: prefs.customDomains.filter((entry) => entry !== domain) };
  await savePrefs(next);
  if (!next.allSites) {
    void chrome.permissions.remove({ origins: domainToMatchPatterns(domain) }).catch(() => {});
  }
}

async function toggleAllSites(checked: boolean): Promise<void> {
  if (checked) {
    const granted = await chrome.permissions.request({ origins: [...ALL_SITES_ORIGINS] }).catch(() => false);
    if (!granted) {
      allSitesEl.checked = false;
      showError("Chrome did not grant all-websites access.");
      return;
    }
  } else {
    await chrome.permissions.remove({ origins: [...ALL_SITES_ORIGINS] }).catch(() => {});
  }
  await savePrefs({ ...prefs, allSites: checked });
}

formEl.addEventListener("submit", (event) => {
  event.preventDefault();
  const value = inputEl.value;
  inputEl.value = "";
  void addDomain(value);
});

allSitesEl.addEventListener("change", () => {
  const checked = allSitesEl.checked;
  allSitesEl.checked = prefs.allSites;
  void toggleAllSites(checked);
});

renderDefaults();
void readLocalStorage(ORB_SITES_KEY).then((stored) => {
  prefs = asOrbSitesPrefs(stored[ORB_SITES_KEY]);
  render();
});
