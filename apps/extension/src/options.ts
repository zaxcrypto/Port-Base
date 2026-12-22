import { MIKA_KEY, MIKA_SIZE_KEY, mikaSize } from "./mika.ts";
import { BRAND_PALETTES, sphereGradient } from "./brand.ts";
import { asSyncHint, SYNC_KEY } from "./messages.ts";
import {
  ALL_SITES_ORIGINS,
  asOrbSitesPrefs,
  DEFAULT_ORB_MATCHES,
  domainToMatchPatterns,
  MAX_CUSTOM_ORB_DOMAINS,
  normalizeCustomDomain,
  ORB_SITES_KEY,
  ORB_SITES_SYNC_MESSAGE,
  type OrbSitesPrefs,
} from "./orb-sites.ts";
import { addStorageChangedListener, readLocalStorage, sendRuntimeMessage, writeLocalStorage } from "./extension-context.ts";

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

const mika = document.getElementById("mika") as HTMLInputElement;
const sizing = document.getElementById("mika-sizing")!;
const slider = document.getElementById("mika-size") as HTMLInputElement;
const percent = document.getElementById("mika-percent") as HTMLOutputElement;
function showSize(value: unknown) {
  slider.value = String(mikaSize(value));
  percent.value = slider.value + "%";
  slider.setAttribute("aria-valuetext", percent.value);
}
slider.addEventListener("input", () => showSize(slider.valueAsNumber));
slider.addEventListener("change", () => void writeLocalStorage({ [MIKA_SIZE_KEY]: slider.valueAsNumber }));
mika.addEventListener("change", () => {
  sizing.hidden = !mika.checked;
  void writeLocalStorage({ [MIKA_KEY]: mika.checked });
});

let prefs: OrbSitesPrefs = { customDomains: [], allSites: false };

const BUILT_IN_LABELS: [pattern: string, label: string][] = [
  ["https://x.com/*", "X"],
  ["https://www.youtube.com/*", "YouTube"],
  ["https://www.twitch.tv/*", "Twitch"],
  ["https://kick.com/*", "Kick"],
  ["https://discord.com/*", "Discord"],
  ["https://github.com/*", "GitHub"],
  ["https://farcaster.xyz/*", "Farcaster"],
  ["https://warpcast.com/*", "Warpcast"],
  ["https://mail.google.com/*", "Gmail"],
];

function applySyncTheme(raw: unknown): void {
  const sync = asSyncHint(raw);
  document.documentElement.dataset.theme = sync.theme;
  document.documentElement.style.setProperty("--fazer-brand", BRAND_PALETTES[sync.palette].base);
  document.documentElement.style.setProperty("--fazer-sphere", sphereGradient(sync.palette));
}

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
    remove.className = "remove-btn";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => void removeDomain(domain));
    item.append(name, remove);
    customListEl.append(item);
  }
  allSitesEl.checked = prefs.allSites;
}

function showError(message: string): void {
  errorEl.textContent = message;
  errorEl.hidden = !message;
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
    showError("Enter a valid domain like tradingview.com.");
    return;
  }
  if (prefs.customDomains.includes(domain)) {
    showError("Already added.");
    return;
  }
  if (prefs.customDomains.length >= MAX_CUSTOM_ORB_DOMAINS) {
    showError(`You can add up to ${MAX_CUSTOM_ORB_DOMAINS} websites.`);
    return;
  }
  showError("");
  const origins = domainToMatchPatterns(domain);
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  if (!granted) {
    showError("Permission not granted.");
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
      showError("Permission not granted.");
      return;
    }
  } else {
    await chrome.permissions.remove({ origins: [...ALL_SITES_ORIGINS] }).catch(() => {});
  }
  showError("");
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

addStorageChangedListener((changes, area) => {
  if (area !== "local") return;
  if (MIKA_KEY in changes) {
    mika.checked = changes[MIKA_KEY].newValue === true;
    sizing.hidden = !mika.checked;
  }
  if (MIKA_SIZE_KEY in changes) showSize(changes[MIKA_SIZE_KEY].newValue);
  if (SYNC_KEY in changes) applySyncTheme(changes[SYNC_KEY].newValue);
  if (ORB_SITES_KEY in changes) {
    prefs = asOrbSitesPrefs(changes[ORB_SITES_KEY].newValue);
    render();
  }
});

renderDefaults();
void readLocalStorage([ORB_SITES_KEY, SYNC_KEY, MIKA_KEY, MIKA_SIZE_KEY]).then((stored) => {
  mika.checked = stored[MIKA_KEY] === true;
  sizing.hidden = !mika.checked;
  showSize(stored[MIKA_SIZE_KEY]);
  applySyncTheme(stored[SYNC_KEY]);
  prefs = asOrbSitesPrefs(stored[ORB_SITES_KEY]);
  render();
});
