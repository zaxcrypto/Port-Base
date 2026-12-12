/**
 * Measures every network request fired in the first seconds of a cold open of the wallet home
 * (mock session), grouped and counted - the before/after evidence for the request-fanout work.
 */
import { chromium } from "@playwright/test";

const BASE = process.env.BASE_URL ?? "http://localhost:3001";
const WAIT_MS = Number(process.env.WAIT_MS ?? 8000);

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
await context.addCookies([{ name: "fazer_mock_session", value: "ready", url: BASE }]);
const page = await context.newPage();

const requests = [];
page.on("request", (req) => {
  const url = new URL(req.url());
  if (url.origin !== new URL(BASE).origin) return;
  requests.push({ method: req.method(), path: url.pathname, type: req.resourceType() });
});

await page.goto(`${BASE}/wallet`, { waitUntil: "domcontentloaded", timeout: 30_000 });
await page.waitForTimeout(WAIT_MS);

const counts = new Map();
for (const r of requests) {
  const key = `${r.method} ${r.path}`;
  counts.set(key, (counts.get(key) ?? 0) + 1);
}
const api = [...counts.entries()].filter(([k]) => k.includes("/api/"));
const pages = [...counts.entries()].filter(([k]) => !k.includes("/api/") && !k.includes("/_next/") && !k.includes("/brand/") && !k.endsWith(".svg") && !k.endsWith(".png"));
const sorted = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
console.log("=== COLD-OPEN REQUESTS (" + WAIT_MS + "ms window) ===");
for (const [k, n] of sorted) console.log(`${n}x ${k}`);
console.log(`--- TOTAL same-origin: ${requests.length} | api: ${api.reduce((s, [, n]) => s + n, 0)} | page-route hits: ${pages.reduce((s, [, n]) => s + n, 0)}`);
await browser.close();
