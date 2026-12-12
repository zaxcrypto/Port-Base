import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { asExtensionPalette, FAZER_LOGO_PALETTE, sphereGradient } from "./brand.ts";
import { farcasterUsernameFromPath, githubUsernameFromPath, handleFromPath, handleFromUrl } from "./handle.ts";
import {
  ALLOWED_EMBED_ORIGINS,
  asFloatingPrefs,
  asSyncHint,
  DEFAULT_SYNC_HINT,
  FAZER_CLOSE,
  FAZER_READY,
  asSheetSpot,
  isClose,
  isFloatingGet,
  isFloatingSet,
  isFreshOpenRequest,
  isPay,
  isProfile,
  isReady,
  isSyncMessage,
  isVerifyResult,
  panelUrl,
} from "./messages.ts";

test("reads the handle from profile and post URLs", () => {
  assert.equal(handleFromPath("/jack"), "jack");
  assert.equal(handleFromPath("/jack/status/20"), "jack");
  assert.equal(handleFromPath("/jack/with_replies"), "jack");
});

test("ignores X app pages", () => {
  for (const path of ["/home", "/i/grok", "/", "/explore", "/intent/post", "/hashtag/usdc", "/search", "/settings/account"]) {
    assert.equal(handleFromPath(path), null, path);
  }
  assert.equal(handleFromPath("/not-a-handle!"), null);
  assert.equal(handleFromPath("/sixteen_chars_xx"), null);
});

test("reads a full tab URL only on X", () => {
  assert.equal(handleFromUrl("https://x.com/jack/status/20?s=20"), "jack");
  assert.equal(handleFromUrl("https://twitter.com/jack"), "jack");
  assert.equal(handleFromUrl("https://example.com/jack"), null);
  assert.equal(handleFromUrl("http://x.com/jack"), null);
  assert.equal(handleFromUrl("chrome://extensions"), null);
  assert.equal(handleFromUrl("not a url"), null);
});

test("reads the username from Farcaster profile and cast URLs", () => {
  assert.equal(farcasterUsernameFromPath("/dwr"), "dwr");
  assert.equal(farcasterUsernameFromPath("/dwr/0x3f2a9b1c"), "dwr");
  assert.equal(farcasterUsernameFromPath("/dwr/followers"), "dwr");
  assert.equal(farcasterUsernameFromPath("/DWR"), "dwr");
  assert.equal(farcasterUsernameFromPath("/alice-b"), "alice-b");
});

test("ignores Farcaster app pages and names it can't pay", () => {
  for (const path of ["/", "/~/notifications", "/~/channel/base", "/miniapps", "/explore", "/-dash", "/vitalik.eth", "/seventeen-chars-x"]) {
    assert.equal(farcasterUsernameFromPath(path), null, path);
  }
});

test("reads the username from GitHub profiles and the repositories under them", () => {
  assert.equal(githubUsernameFromPath("/octocat"), "octocat");
  assert.equal(githubUsernameFromPath("/Octo-Cat/hello-world"), "Octo-Cat");
  for (const path of ["/", "/settings/profile", "/orgs/github", "/pulls", "/Marketplace", "/-octo", "/octo--cat", "/octo-", "/" + "a".repeat(40)]) {
    assert.equal(githubUsernameFromPath(path), null, path);
  }
});

test("accepts only a handle that's valid on its platform", () => {
  assert.equal(isProfile({ platform: "github", handle: "Octo-Cat" }), true);
  assert.equal(isProfile({ platform: "github", handle: "octo_cat" }), false);
  assert.equal(isProfile({ platform: "x", handle: "Jack_1" }), true);
  assert.equal(isProfile({ platform: "farcaster", handle: "alice-b" }), true);
  assert.equal(isProfile({ platform: "farcaster", handle: "Jack_1" }), false);
  assert.equal(isProfile({ platform: "x", handle: "alice-b" }), false);
  assert.equal(isProfile({ platform: "lens", handle: "alice" }), false);
  assert.equal(isProfile({ handle: "jack" }), false);
  assert.equal(isProfile(null), false);
});

test("accepts only the pay message shape", () => {
  assert.equal(isPay({ type: "fazer/pay", platform: "x", handle: "jack" }), true);
  assert.equal(isPay({ type: "fazer/pay", platform: "farcaster", handle: "dwr" }), true);
  assert.equal(isPay({ type: "fazer/pay", handle: "jack" }), false);
  assert.equal(isPay({ type: "fazer/pay", platform: "x", handle: null }), false);
  assert.equal(isPay({ type: "fazer/pay", platform: "x", handle: "<script>" }), false);
  assert.equal(isPay({ type: "fazer/pay", platform: "farcaster", handle: "Not_A_Name" }), false);
  assert.equal(isPay({ type: "fazer/pay", platform: "x", handle: "jack", amount: "25" }), false);
  assert.equal(isPay({ type: "other", platform: "x", handle: "jack" }), false);
  assert.equal(isPay(null), false);
});

test("only a press from the last few seconds opens the panel on its view", () => {
  const now = 1_000_000;
  assert.equal(isFreshOpenRequest({ view: "pay", platform: "x", handle: "jack", at: now - 2_000 }, now), true);
  assert.equal(isFreshOpenRequest({ view: "pay", platform: "farcaster", handle: "dwr", at: now - 2_000 }, now), true);
  assert.equal(isFreshOpenRequest({ view: "pay", handle: "jack", at: now - 2_000 }, now), false);
  assert.equal(isFreshOpenRequest({ view: "wallet", at: now - 2_000 }, now), true);
  assert.equal(isFreshOpenRequest({ view: "pay", platform: "x", handle: "jack", at: now - 60_000 }, now), false);
  assert.equal(isFreshOpenRequest({ view: "wallet", at: now + 5_000 }, now), false);
  assert.equal(isFreshOpenRequest({ view: "pay", platform: "x", handle: "not a handle", at: now }, now), false);
  assert.equal(isFreshOpenRequest({ view: "pay", at: now }, now), false);
  assert.equal(isFreshOpenRequest({ view: "settings", at: now }, now), false);
  assert.equal(isFreshOpenRequest(undefined, now), false);
});

test("builds the website's side-panel URL", () => {
  assert.equal(panelUrl("https://fazer.pro", { view: "pay", platform: "x", handle: "jack" }, "dark"), "https://fazer.pro/panel?to=jack&theme=dark");
  assert.equal(
    panelUrl("https://fazer.pro", { view: "pay", platform: "farcaster", handle: "dwr" }, "light"),
    "https://fazer.pro/panel?to=dwr&platform=farcaster&theme=light",
  );
  assert.equal(panelUrl("https://fazer.pro", { view: "wallet" }, "light"), "https://fazer.pro/panel?view=wallet&theme=light");
  assert.equal(
    panelUrl("https://fazer.pro", { view: "pay", platform: "github", handle: "octocat" }, "dark", { modal: true }),
    "https://fazer.pro/panel?to=octocat&platform=github&theme=dark&modal=1",
  );
});

test("reads the floating button's settings back defensively", () => {
  assert.deepEqual(asFloatingPrefs(undefined), {});
  assert.deepEqual(asFloatingPrefs({ hidden: true }), { hidden: true });
  assert.deepEqual(asFloatingPrefs({ hidden: "yes" }), {});
  assert.deepEqual(asFloatingPrefs({ spot: { side: "left", y: 0.4 } }), { spot: { side: "left", y: 0.4 } });
  assert.deepEqual(asFloatingPrefs({ spot: { side: "top", y: 0.4 } }), {});
  assert.deepEqual(asFloatingPrefs({ spot: { side: "right", y: 3 } }), {});
  assert.deepEqual(asFloatingPrefs({ hidden: true, spot: { side: "right", y: 0 } }), { hidden: true, spot: { side: "right", y: 0 } });
});

test("accepts only the floating setting's message shapes from the website", () => {
  assert.equal(isFloatingGet({ type: "fazer/floating/get" }), true);
  assert.equal(isFloatingGet({ type: "fazer/floating/get", visible: true }), false);
  assert.equal(isFloatingSet({ type: "fazer/floating/set", visible: false }), true);
  assert.equal(isFloatingSet({ type: "fazer/floating/set", visible: "false" }), false);
  assert.equal(isFloatingSet({ type: "fazer/floating/set" }), false);
  assert.equal(isFloatingSet({ type: "fazer/floating/set", visible: true, spot: {} }), false);
  assert.equal(isFloatingSet(null), false);
});

test("reads the wallet card's spot on X back defensively", () => {
  assert.deepEqual(asSheetSpot({ x: 0, y: 1 }), { x: 0, y: 1 });
  assert.deepEqual(asSheetSpot({ x: 0.25, y: 0.5, extra: true }), { x: 0.25, y: 0.5 });
  for (const value of [undefined, null, {}, { x: 0.5 }, { x: -0.1, y: 0.5 }, { x: 0.5, y: 1.2 }, { x: "0.5", y: 0.5 }]) {
    assert.equal(asSheetSpot(value), null);
  }
});

test("the extension protocol names ready and close messages exactly", () => {
  assert.equal(FAZER_READY, "fazer/ready");
  assert.equal(FAZER_CLOSE, "fazer/close");
  assert.equal(isClose({ type: "fazer/close" }), true);
  assert.equal(isClose({ type: "fazer/close", extra: true }), false);
  assert.equal(isClose({ type: "dots/close" }), false);
  assert.equal(isClose({}), false);
  assert.equal(isClose(null), false);
});

test("reads the sync hint defensively and strips sensitive extras", () => {
  assert.deepEqual(asSyncHint({ signedIn: true, theme: "dark", palette: "purple", updatedAt: 12, token: "secret", userId: "u1" }), {
    signedIn: true,
    networkMode: "mainnet",
    theme: "dark",
    palette: "purple",
    updatedAt: 12,
  });
  assert.deepEqual(asSyncHint(undefined), DEFAULT_SYNC_HINT);
  assert.deepEqual(asSyncHint({ signedIn: "yes", theme: "blue", palette: "other", updatedAt: -1 }), DEFAULT_SYNC_HINT);
  assert.deepEqual(asSyncHint({ updatedAt: Number.POSITIVE_INFINITY }), DEFAULT_SYNC_HINT);
  assert.equal(asSyncHint({ networkMode: "mainnet", palette: "other" }).palette, "base-blue");
  assert.equal(asSyncHint({ networkMode: "testnet", palette: "other" }).palette, "cyan");
  assert.equal(asSyncHint({ networkMode: "testnet" }).palette, "cyan");
  assert.equal(asSyncHint({ networkMode: "mainnet" }).palette, "base-blue");
});

test("accepts only the exact sync message shape", () => {
  assert.equal(isSyncMessage({ type: "fazer/sync", networkMode: "mainnet", theme: "dark", palette: "cyan" }), true);
  assert.equal(isSyncMessage({ type: "fazer/sync", signedIn: false, networkMode: "testnet", theme: "light", palette: "brown" }), true);
  assert.equal(isSyncMessage({ type: "fazer/sync", networkMode: "mainnet", theme: "dark", palette: "base-blue" }), true);
  assert.equal(isSyncMessage({ type: "fazer/sync", networkMode: "mainnet", theme: "dark", palette: "cyan", token: "secret" }), false);
  assert.equal(isSyncMessage({ type: "fazer/sync", networkMode: "mainnet", theme: "system", palette: "cyan" }), false);
  assert.equal(isSyncMessage({ type: "fazer/sync", networkMode: "mainnet", theme: "dark", palette: "cobalt" }), false);
  assert.equal(isSyncMessage({ type: "fazer/sync", signedIn: "true", networkMode: "mainnet", theme: "dark", palette: "cyan" }), false);
  assert.equal(isSyncMessage(null), false);
});

test("accepts only exact ready messages", () => {
  assert.equal(isReady({ type: "fazer/ready" }), true);
  assert.equal(isReady({ type: "dots/ready" }), true);
  assert.equal(isReady({ type: "fazer/ready", extra: true }), false);
  assert.equal(isReady({ type: "other" }), false);
  assert.equal(isReady(null), false);
});

test("builds panel URLs with palette and signed-in hints", () => {
  assert.equal(
    panelUrl("https://fazer.pro", { view: "wallet" }, "dark", { surface: "float", palette: "purple", signedInHint: true }),
    "https://fazer.pro/panel?view=wallet&theme=dark&surface=float&palette=purple&hint=signed-in",
  );
  assert.equal(panelUrl("https://fazer.pro", { view: "wallet" }, "dark", { signedInHint: false }), "https://fazer.pro/panel?view=wallet&theme=dark");
  assert.equal(panelUrl("https://fazer.pro", { view: "wallet" }, undefined, { surface: "popup" }), "https://fazer.pro/panel?view=wallet&surface=popup");
});

test("brand defaults and embed origins are exact", () => {
  assert.equal(asExtensionPalette("base-blue"), "base-blue");
  assert.equal(asExtensionPalette("green"), "green");
  assert.equal(asExtensionPalette("other"), "cyan");
  assert.equal(FAZER_LOGO_PALETTE, "base-blue");
  assert.equal(sphereGradient("cyan"), "radial-gradient(circle at 32% 28%, #e0f7fe 0%, #67d0ee 24%, #33b7dd 52%, #16708b 100%)");
  assert.equal(sphereGradient(FAZER_LOGO_PALETTE), "radial-gradient(circle at 32% 28%, #dbdbfe 0%, #4d4dff 24%, #0000ff 52%, #0000a8 100%)");
  assert.equal(ALLOWED_EMBED_ORIGINS.has("https://x.com"), true);
  assert.equal(ALLOWED_EMBED_ORIGINS.has("https://farcaster.xyz"), true);
  assert.equal(ALLOWED_EMBED_ORIGINS.has("https://github.com"), true);
  assert.equal(ALLOWED_EMBED_ORIGINS.has("https://evil.example"), false);
});

test("floating wallet and profile pay button lock to Fazer logo blue, replace $ with Fazer mark, and refine header brand", () => {
  const content = readFileSync(new URL("./content.ts", import.meta.url), "utf8");
  assert.ok(content.includes('extensionUrl("fazer-icon-3d.svg")'));
  assert.ok(content.includes('sheetTitle.textContent = "Fazer"'));
  assert.ok(content.includes("sheetBar.append(sheetBrand, sheetGrip, closeButton)"));
  assert.ok(content.includes('sheetBar.addEventListener("pointerdown"'));
  assert.ok(content.includes("closeButton.contains(event.target as Node)"));
  assert.ok(!content.includes('sheetCard.addEventListener("pointerdown"'));
  assert.ok(!content.includes('addEventListener("wheel"'));
  assert.ok(content.includes("min-height: 0; border: 0"));
  assert.ok(content.includes("applyBrandVars(walletHost, FAZER_LOGO_PALETTE, sync.theme)"));
  assert.ok(content.includes("applyBrandVars(sheetHost, FAZER_LOGO_PALETTE, sync.theme)"));
  assert.ok(content.includes("width: 16px; height: 16px; border-radius: 4.5px;"));
  assert.ok(content.includes("letter-spacing: -0.025em;"));
  assert.ok(content.includes("TwitterChirp"));

  const payButton = readFileSync(new URL("./pay-button.ts", import.meta.url), "utf8");
  assert.ok(payButton.includes('viewBox: "96 180 832 664"'));
  assert.ok(payButton.includes("fazerMarkIcon()"));
  assert.ok(!payButton.includes("dollarIcon"));
  assert.ok(!payButton.includes("M17 5H9.5"));
  assert.ok(payButton.includes("applyBrandVars(host, FAZER_LOGO_PALETTE, sync.theme)"));

  const manifest = JSON.parse(readFileSync(new URL("../public/manifest.json", import.meta.url), "utf8"));
  assert.ok(manifest.web_accessible_resources[0].resources.includes("fazer-icon-3d.svg"));

  const floatSource = readFileSync(new URL("./float.ts", import.meta.url), "utf8");
  assert.ok(floatSource.includes("if (isClose(event.data)) tellParentToClose();"));
  assert.ok(!floatSource.includes("isVerifyResult"));
});

test("the in-page pay overlay is a bottom-anchored FAZER_WIZARD sheet with race-free animated close", () => {
  const modal = readFileSync(new URL("./pay-modal.ts", import.meta.url), "utf8");
  for (const expected of [
    "align-items: flex-end",
    "border-radius: 36px 36px 0 0",
    "border-bottom-left-radius: 0",
    "border-bottom-right-radius: 0",
    "translateY(100%)",
    "cubic-bezier(0.22, 1, 0.36, 1)",
    "data-closing",
    "cubic-bezier(0.32, 0.72, 0, 1)",
    "transitionend",
    "setTimeout(cleanupHost, 360)",
    "prefers-reduced-motion: reduce",
    "event.source !== frame.contentWindow",
    "event.origin !== extensionOrigin",
    "isClose(event.data)",
    'event.key !== "Escape"',
    'attachShadow({ mode: "closed" })',
  ]) {
    assert.ok(modal.includes(expected), expected);
  }
});

test("accepts only exact payment verification result messages", () => {
  assert.equal(isVerifyResult({ type: "fazer/verify-result", intentId: "vi_1", status: "executed", txHash: null, explorerUrl: null }), true);
  assert.equal(isVerifyResult({ type: "fazer/verify-result", intentId: "vi_1", status: "pending", txHash: null, explorerUrl: null }), false);
  assert.equal(isVerifyResult({ type: "fazer/verify-result", intentId: "vi_1", status: "executed", txHash: 1, explorerUrl: null }), false);
  assert.equal(isVerifyResult({ type: "other", intentId: "vi_1", status: "executed", txHash: null, explorerUrl: null }), false);
});
