import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isAllowedProxyRequest } from "./sync-store.ts";
import { isProfile } from "./messages.ts";

const srcDir = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(srcDir, name), "utf8");

test("RED TEAM E: extension API proxy keeps a strict endpoint allowlist and rejects traversal", () => {
  assert.equal(isAllowedProxyRequest("GET", "/api/wallet"), true);
  assert.equal(isAllowedProxyRequest("POST", "/api/verify/intents"), true);
  for (const hostile of [
    ["GET", "/api/settings"],
    ["POST", "/api/pin/set"],
    ["GET", "/api/../api/settings"],
    ["GET", "/api/%2e%2e/settings"],
    ["GET", "/api/%2fsettings"],
    ["GET", "/api\\settings"],
    ["GET", "https://evil.example/api/wallet"],
    ["GET", "//evil.example/api/wallet"],
    ["DELETE", "/api/account"],
    ["POST", "/api/verify/intents/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/execute/evil"],
  ] as const) {
    assert.equal(isAllowedProxyRequest(hostile[0], hostile[1]), false, `${hostile[0]} ${hostile[1]}`);
  }
  const bg = read("background.ts");
  assert.match(bg, /sender\.url\.startsWith\(chrome\.runtime\.getURL\(""\)\)/);
});

test("RED TEAM E: privileged background listener has a hard same-runtime gate before dispatch", () => {
  const bg = read("background.ts");
  const listenerStart = bg.indexOf("chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse)");
  const gate = bg.indexOf("if (sender.id !== chrome.runtime.id) return;");
  const firstPrivilegedDispatch = bg.indexOf("if (type === ORB_OPEN_URL_MESSAGE", gate);
  assert.ok(listenerStart >= 0);
  assert.ok(gate > listenerStart);
  assert.ok(firstPrivilegedDispatch > gate);
});

test("RED TEAM E: website-origin checks are exact URL origins and do not trust host prefixes", () => {
  const bg = read("background.ts");
  assert.match(bg, /\.origin === EXPECTED_WEB_ORIGIN/);
  assert.doesNotMatch(bg, /origin\.startsWith\(EXPECTED_WEB_ORIGIN\)/);
  assert.doesNotMatch(bg, /startsWith\(EXPECTED_WEB_ORIGIN\)/);
});

test("RED TEAM E: internal open-url messages reject external, protocol-relative, and backslash paths", () => {
  const bg = read("background.ts");
  assert.match(bg, /route\.startsWith\("\/"\)/);
  assert.match(bg, /!route\.startsWith\("\/\/"\)/);
  assert.match(bg, /!route\.includes\("\\\\"\)/);
  assert.match(bg, /new URL\(route, WEB_ORIGIN\)\.origin === EXPECTED_WEB_ORIGIN/);
});

test("RED TEAM E: iframe bridge messages require both exact event source and exact Fazer origin", () => {
  for (const file of ["float.ts", "frame-reveal.ts"]) {
    const src = read(file);
    assert.match(src, /event\.source !== frame\.contentWindow/);
    assert.match(src, /event\.origin !== (?:WEB_ORIGIN|webOrigin)/);
  }
  const bridge = read("iframe-bridge.ts");
  assert.match(bridge, /event\.source !== frame\.contentWindow/);
  assert.match(bridge, /event\.origin !== webOrigin/);
});

test("RED TEAM F: production extension DOM rendering has no attacker-controlled innerHTML sink", () => {
  const offenders: string[] = [];
  for (const file of readdirSync(srcDir)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file === "build.ts") continue;
    const source = read(file);
    for (const match of source.matchAll(/[^\n;]*\.innerHTML\s*=[^;]+;/g)) {
      const assignment = match[0].trim();
      if (assignment !== "splashBadge.innerHTML = FAZER_MARK_SVG;") offenders.push(`${file}: ${assignment}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("RED TEAM F: social profile identity validation rejects XSS-shaped handles and IDs", () => {
  for (const hostile of [
    { platform: "x", handle: "<img src=x onerror=alert(1)>" },
    { platform: "github", handle: "octocat<script>alert(1)</script>" },
    { platform: "x", handle: "javascript:alert(1)" },
    { platform: "x", handle: "@valid_but_toolooooooooooooooooooooooooooooooooong" },
  ]) {
    assert.equal(isProfile(hostile), false, JSON.stringify(hostile));
  }
  assert.equal(isProfile({ platform: "x", id: "783214", handle: "alice" }), true);
});

test("RED TEAM F: notification and peer labels are assigned as text, not HTML", () => {
  const payButton = read("pay-button.ts");
  const content = read("content.ts");
  const orb = read("orb-notifications.ts");
  assert.match(content, /walletLabel\.textContent = "Your Fazer wallet"/);
  assert.match(orb, /label\.textContent = presentation\.primaryText/);
  assert.match(orb, /label\.textContent = who/);
  assert.doesNotMatch(`${payButton}\n${content}\n${orb}`, /(?:title|body|name|handle|label|who|summary)\.innerHTML\s*=/s);
});

test("RED TEAM H: test backdoor triggers are compiled out in production", () => {
  const bg = read("background.ts");
  assert.match(bg, /const isProd = typeof IS_PRODUCTION !== "undefined" && IS_PRODUCTION/);
  assert.match(bg, /if \(!isProd\) \{[\s\S]{0,500}__fazerTestOrbNotify/);
  assert.match(bg, /!isProd && isTestOrbNotifyTrigger\(message\)/);
});
