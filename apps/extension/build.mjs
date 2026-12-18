import { build } from "esbuild";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/**
 * node build.mjs                     dist/, unminified, pointing at the deployed site
 * node build.mjs --production        dist/ for the store, minified, pointing at the deployed site
 * node build.mjs --origin http://localhost:3000   dist/ for local development against a dev server
 *
 * The site comes from --origin <url> or FAZER_WEB_ORIGIN. A production build refuses anything but an
 * https origin that isn't local, so a store build can never send people to a dev server.
 */

const PRODUCTION_WEB_ORIGIN = "https://fazer.pro";
const args = process.argv.slice(2);
const production = args.includes("--production");
const originArg = args.includes("--origin") ? args[args.indexOf("--origin") + 1] : undefined;

function fail(message) {
  console.error(`build: ${message}`);
  process.exit(1);
}

// Every build defaults to the production site, not just --production ones: a plain `node build.mjs`
// (including the test pretest) must never leave dist/ pointing at a dev server, because that is the
// exact build people load unpacked. Local dev still works, but only when asked for explicitly.
const raw = originArg ?? process.env.FAZER_WEB_ORIGIN ?? process.env.DOTS_WEB_ORIGIN ?? PRODUCTION_WEB_ORIGIN;
if (!raw) fail("a production build needs the site, e.g. --origin https://fazer.pro or FAZER_WEB_ORIGIN");
let webOrigin;
try {
  webOrigin = new URL(raw).origin;
} catch {
  fail(`"${raw}" isn't a URL`);
}
if (production) {
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/i.test(webOrigin)) {
    fail(`a production build refuses local origins like ${webOrigin}`);
  }
  if (webOrigin !== PRODUCTION_WEB_ORIGIN) {
    fail(`a production build must lock to ${PRODUCTION_WEB_ORIGIN}, got ${webOrigin}`);
  }
}

const { version } = JSON.parse(readFileSync("package.json", "utf8"));

rmSync("dist", { recursive: true, force: true });
// Inline token icons for the orb pill are regenerated from the web app's token set on every build.
const { execFileSync } = await import("node:child_process");
execFileSync(process.execPath, ["scripts/gen-orb-token-icons.mjs"], { stdio: "inherit" });
await build({
  entryPoints: ["src/content.ts", "src/farcaster.ts", "src/github.ts", "src/discord.ts", "src/gmail.ts", "src/background.ts", "src/panel.ts", "src/popup.ts", "src/float.ts", "src/fazer-sync.ts", "src/offscreen.ts", "src/mic-permission.ts", "src/options.ts"],
  bundle: true,
  format: "iife",
  target: "chrome120",
  outdir: "dist",
  define: {
    WEB_ORIGIN: JSON.stringify(webOrigin),
    IS_PRODUCTION: JSON.stringify(production),
  },
  minify: production,
  legalComments: "none",
});
cpSync("public", "dist", { recursive: true });
// The framed shells preconnect to the site while their own script still loads, so the iframe's
// document fetch starts with a warm connection instead of paying the handshake up front.
for (const html of ["popup.html", "panel.html", "float.html"]) {
  writeFileSync(`dist/${html}`, readFileSync(`dist/${html}`, "utf8").replaceAll("__WEB_ORIGIN__", webOrigin));
}
cpSync("src/offscreen.html", "dist/offscreen.html");
cpSync("src/mic-permission.html", "dist/mic-permission.html");
cpSync("../web/public/brand/fazer-icon-3d.svg", "dist/fazer-icon-3d.svg");
for (const name of ["x.svg", "farcaster.svg", "github.svg", "discord.svg", "google.svg"]) {
  cpSync(`../web/public/brand/${name}`, `dist/brand/${name}`);
}

// One version for the package and the manifest, and the store's "website" link is the site itself.
const manifest = JSON.parse(readFileSync("public/manifest.json", "utf8"));
// The side panel frames the site, and the site's session only reaches that frame with access to the site.
// Discord carries the profile Pay button, so the host permission makes that integration explicit.
const host_permissions = [`${webOrigin}/*`, "https://discord.com/*", "https://mail.google.com/*"];
const content_scripts = [...manifest.content_scripts, { matches: [`${webOrigin}/*`], js: ["fazer-sync.js"], run_at: "document_idle", all_frames: true }];
writeFileSync("dist/manifest.json", `${JSON.stringify({ ...manifest, version, homepage_url: webOrigin, host_permissions, content_scripts }, null, 2)}\n`);

console.log(
  production
    ? `Built dist/ v${version} for ${webOrigin}. Run "pnpm package" to zip it for the Chrome Web Store.`
    : `Built dist/ for ${webOrigin}. Load it from chrome://extensions with "Load unpacked".`,
);
