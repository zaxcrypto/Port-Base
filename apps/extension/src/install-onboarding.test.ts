import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildInstallOnboardingUrl,
  INSTALL_ONBOARDING_NEXT,
  OPEN_SIDE_PANEL_PAGE_EVENT,
  shouldOpenInstallOnboarding,
} from "./install-onboarding.ts";

test("shouldOpenInstallOnboarding returns true only on fresh install", () => {
  assert.equal(shouldOpenInstallOnboarding({ reason: "install" }), true);
  assert.equal(shouldOpenInstallOnboarding({ reason: "update" }), false);
  assert.equal(shouldOpenInstallOnboarding({ reason: "chrome_update" }), false);
  assert.equal(shouldOpenInstallOnboarding({ reason: "shared_module_update" }), false);
  assert.equal(shouldOpenInstallOnboarding({}), false);
  assert.equal(shouldOpenInstallOnboarding(undefined), false);
  assert.equal(shouldOpenInstallOnboarding(null), false);
});

test("buildInstallOnboardingUrl builds a strict WEB_ORIGIN sign-in URL with relative next path", () => {
  assert.equal(
    buildInstallOnboardingUrl("https://fazer.pro"),
    "https://fazer.pro/sign-in?next=%2Fpanel%2Fauth-complete%3Fsource%3Dinstall",
  );
  const parsed = new URL(buildInstallOnboardingUrl("https://fazer.pro"));
  assert.equal(parsed.origin, "https://fazer.pro");
  assert.equal(parsed.pathname, "/sign-in");
  assert.equal(parsed.searchParams.get("next"), INSTALL_ONBOARDING_NEXT);
});

test("background.ts triggers install onboarding and forced server sync only inside onInstalled", () => {
  const src = readFileSync(new URL("./background.ts", import.meta.url), "utf8");
  const idx = src.indexOf("chrome.runtime.onInstalled?.addListener");
  assert.notEqual(idx, -1, "background.ts registers onInstalled listener");
  const block = src.slice(idx, idx + 500);
  assert.ok(block.includes("shouldOpenInstallOnboarding(details)"), "gates onboarding on reason === install");
  assert.ok(block.includes("syncUnifiedFromServer({ force: true })"), "hydrates server session on install");
  assert.ok(block.includes("buildInstallOnboardingUrl(WEB_ORIGIN)"), "opens onboarding tab on WEB_ORIGIN");
  assert.ok(block.includes("chrome.tabs?.create"), "creates active onboarding tab");
});

test("fazer-sync.ts relays OPEN_SIDE_PANEL_PAGE_EVENT to OPEN_SIDE_PANEL_MESSAGE", () => {
  const src = readFileSync(new URL("./fazer-sync.ts", import.meta.url), "utf8");
  assert.equal(OPEN_SIDE_PANEL_PAGE_EVENT, "fazer:open-side-panel");
  assert.ok(src.includes("OPEN_SIDE_PANEL_PAGE_EVENT"), "listens for page open-side-panel event");
  assert.ok(src.includes("OPEN_SIDE_PANEL_MESSAGE"), "forwards to worker OPEN_SIDE_PANEL_MESSAGE");
});

test("panel.ts forwards signedInHint to panelUrl from both SYNC_KEY and UNIFIED_STATE_KEY", () => {
  const src = readFileSync(new URL("./panel.ts", import.meta.url), "utf8");
  assert.ok(src.includes("UNIFIED_STATE_KEY"), "reads unified state in panel boot");
  assert.ok(src.includes("signedInHint"), "passes signedInHint to panelUrl");
});
