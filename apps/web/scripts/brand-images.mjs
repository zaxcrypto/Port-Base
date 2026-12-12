// Renders the images that can't be vectors: the Apple touch icon (the 3D tile) and the link preview
// (the 3D mark beside "Fazer" in the site's font). Run with `node scripts/brand-images.mjs` after changing
// public/brand; the PNGs in src/app are committed. Fetches Instrument Sans from Google Fonts while it runs.
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const asset = (name) => `data:image/svg+xml;base64,${readFileSync(new URL(`../public/brand/${name}`, import.meta.url)).toString("base64")}`;
const out = (name) => new URL(`../src/app/${name}`, import.meta.url);

// Locally, the installed Chrome, as the end-to-end tests use; in CI, Playwright's own Chromium.
const browser = await chromium.launch({ channel: process.env.CI ? undefined : "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 180, height: 180 } });
  await page.setContent(`<body style="margin:0"><img src="${asset("fazer-icon-3d.svg")}" style="display:block;width:180px;height:180px"></body>`);
  await page.waitForLoadState("load");
  writeFileSync(out("apple-icon.png"), await page.screenshot());

  await page.setViewportSize({ width: 1200, height: 630 });
  await page.setContent(`<!doctype html>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@600&display=block">
<body style="margin:0;width:1200px;height:630px;display:grid;place-items:center;background:#0b0b0f;overflow:hidden">
  <div style="position:absolute;width:900px;height:900px;border-radius:50%;background:radial-gradient(closest-side,rgb(49 92 255 / 0.22),transparent)"></div>
  <div style="position:relative;display:flex;align-items:center;gap:36px">
    <img src="${asset("fazer-mark-3d-dark.svg")}" style="width:300px;height:300px;margin:-46px -40px -46px -50px">
    <span style="font:600 168px/1 'Instrument Sans',sans-serif;letter-spacing:-0.045em;color:#fff">Fazer</span>
  </div>
</body>`);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot();
  writeFileSync(out("opengraph-image.png"), png);
  writeFileSync(out("twitter-image.png"), png);
} finally {
  await browser.close();
}
console.log("Wrote src/app/apple-icon.png, opengraph-image.png and twitter-image.png");
