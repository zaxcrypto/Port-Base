#!/usr/bin/env node
/**
 * Real Chromium proof for the unified orb notification stack:
 *
 *  Bug 1 - the "Your Fazer wallet" hover pill never renders while a call pill is active or
 *          any toast is visible; hovering only lifts the orb itself.
 *  Bug 2 - the pinned call row + toast rows share the orb's anchor lifecycle: sampled frames
 *          during a full drag and during the edge-snap spring keep the call pill immediately
 *          adjacent to the orb, flipping sides at the viewport midpoint.
 *  Bug 3 - five notifications during a live call leave the call pinned in row 0, exactly
 *          three toasts stacked beneath it and a `+2 more` pill, then every non-call toast
 *          auto-dismisses while the call row stays.
 *
 * The orb and stack render inside closed shadow roots, so geometry is proven through the
 * data-* probes the content script mirrors onto [data-dots-pay="wallet"] and
 * [data-dots-pay="notify"] plus plain getBoundingClientRect measurements.
 *
 * Build first: FAZER_WEB_ORIGIN=https://fazer.pro node build.mjs --production
 */
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(scriptDir, "..", "dist");
const artifactDir = await mkdtemp(path.join(tmpdir(), "fazer-orb-stack-artifacts-"));

function fail(message, details) {
  const suffix = details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`;
  throw new Error(`${message}${suffix}`);
}
function assert(condition, message, details) {
  if (!condition) fail(message, details);
}

const report = { browser: "real Chromium", headless: process.env.FAZER_CHROMIUM_HEADFUL !== "1" };
const userDataDir = await mkdtemp(path.join(tmpdir(), "fazer-orb-stack-"));
let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chromium",
    headless: report.headless,
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      "--disable-dev-shm-usage",
      "--no-first-run",
    ],
  });

  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent("serviceworker", { timeout: 10_000 }).catch(() => null);
  }
  assert(worker, "extension service worker did not start in real Chromium");

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto("https://example.com/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForFunction(
    () => Boolean(document.querySelector('[data-dots-pay="wallet"]')),
    undefined,
    { timeout: 10_000 },
  );
  await page.waitForTimeout(400);

  const sendToOrb = async (message) =>
    worker.evaluate(async (msg) => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs.find((candidate) => candidate.id !== undefined);
      if (!tab?.id) return { ok: false, reason: "active tab not found" };
      try {
        return { ok: true, response: await chrome.tabs.sendMessage(tab.id, msg) };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    }, message);

  const probe = () =>
    page.evaluate(() => {
      const wallet = document.querySelector('[data-dots-pay="wallet"]');
      const notify = document.querySelector('[data-dots-pay="notify"]');
      const orb = wallet?.getBoundingClientRect();
      let rows = [];
      let anchor = null;
      try {
        rows = JSON.parse(notify?.dataset.rows ?? "[]");
        anchor = JSON.parse(notify?.dataset.anchor ?? "null");
      } catch {
        rows = [];
      }
      return {
        orb: orb ? { x: orb.x, y: orb.y, w: orb.width, h: orb.height, cx: orb.x + orb.width / 2, cy: orb.y + orb.height / 2 } : null,
        anchor,
        frame: notify?.dataset.frame ?? null,
        notifyHidden: notify?.hidden ?? true,
        side: notify?.dataset.side ?? null,
        vdir: notify?.dataset.vdir ?? null,
        stack: wallet?.dataset.stack ?? null,
        notify: wallet?.dataset.notify ?? null,
        pillExpanded: wallet?.dataset.pillExpanded ?? null,
        pillRect: wallet?.dataset.pillRect ?? null,
        overflowCount: notify?.dataset.overflowCount ?? null,
        rows,
      };
    });

  /** Lets one input/frame cycle land so coalesced pointermove handlers have run. */
  const nextFrame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  // Bug 1 baseline: with no stack, hovering the orb does expand the white wallet pill.
  const orbRect = (await probe()).orb;
  assert(orbRect, "orb host missing on example.com");
  await page.mouse.move(orbRect.cx, orbRect.cy);
  await page.waitForTimeout(500);
  const baseline = await probe();
  assert(baseline.pillExpanded === "true", "baseline hover did not expand the wallet pill", baseline);
  report.baselineHover = baseline;
  await page.mouse.move(640, 200);
  await page.waitForTimeout(350);
  const settled = await probe();
  assert(settled.pillExpanded === "false", "wallet pill stayed expanded after hover left", settled);

  // Activate a live call (active phase pill pinned in row 0).
  const callId = `stack-live-${Date.now()}`;
  const callDelivery = await sendToOrb({
    type: "fazer/call-state",
    state: {
      callId,
      phase: "active",
      peerHandle: "@dev",
      peerName: "Dev",
      peerAvatar: "astro-bot",
      startedAtMs: Date.now() - 9_000,
      muted: false,
    },
  });
  assert(callDelivery.ok === true && callDelivery.response?.rendered === true, "live call state was not rendered by the orb", callDelivery);
  await page.waitForFunction(
    () => {
      const host = document.querySelector('[data-dots-pay="notify"]');
      if (!(host instanceof HTMLElement) || host.hidden) return false;
      try {
        return (JSON.parse(host.dataset.rows ?? "[]")).some((row) => row.kind === "call");
      } catch {
        return false;
      }
    },
    undefined,
    { timeout: 5_000 },
  );

  // Bug 1 proof: hovering the orb during a live call must NOT render/reveal the wallet pill.
  const liveOrb = (await probe()).orb;
  await page.mouse.move(liveOrb.cx, liveOrb.cy);
  await page.waitForTimeout(500);
  const callHover = await probe();
  assert(callHover.stack === "", "data-stack suppression flag missing during live call", callHover);
  assert(callHover.pillExpanded === "false", "white wallet hover pill rendered during a live call", callHover);
  report.callHoverSuppression = callHover;
  await page.mouse.move(640, 200);
  await page.waitForTimeout(300);

  // Bug 2: drag the orb from the right edge to the viewport center, then let it snap to the
  // left edge. Sample the orb vs call-pill rectangles at every step; they must stay adjacent.
  const dragSamples = [];
  const sampleAdjacency = (tag, p) => {
    const call = p.rows.find((row) => row.kind === "call");
    // Anchor and rows are written in the same anchor tick, so each sample is one consistent frame.
    const anchor = p.anchor ? { ...p.anchor, cx: p.anchor.x + p.anchor.w / 2, cy: p.anchor.y + p.anchor.h / 2 } : p.orb;
    if (!anchor || !call || call.w === 0) return;
    const side = p.side ?? (anchor.cx > 640 ? "right" : "left");
    const gap = side === "right" ? anchor.x - (call.x + call.w) : call.x - (anchor.x + anchor.w);
    const centerDrift = Math.abs(call.y + call.h / 2 - anchor.cy);
    dragSamples.push({ tag, frame: p.frame, side, gap: Math.round(gap * 10) / 10, centerDrift: Math.round(centerDrift * 10) / 10, orbX: anchor.cx, callX: call.x + call.w / 2 });
    assert(gap > -4 && gap < 30, `call pill detached horizontally during ${tag} (gap ${gap}px)`, p);
    assert(centerDrift < 14, `call pill drifted vertically during ${tag} (${centerDrift}px)`, p);
  };

  const start = (await probe()).orb;
  await page.mouse.move(start.cx, start.cy);
  await page.mouse.down();
  const target = { x: 640, y: 500 };
  for (let i = 1; i <= 12; i += 1) {
    const x = start.cx + ((target.x - start.cx) * i) / 12;
    const y = start.cy + ((target.y - start.cy) * i) / 12;
    await page.mouse.move(x, y, { steps: 2 });
    await nextFrame();
    sampleAdjacency(`drag-${i}`, await probe());
  }
  await nextFrame();
  await page.mouse.up();
  // The 240ms edge-snap transition: keep sampling while the orb springs to its edge.
  for (let i = 0; i < 14; i += 1) {
    await page.waitForTimeout(32);
    sampleAdjacency(`snap-${i}`, await probe());
  }
  await page.waitForTimeout(400);
  sampleAdjacency("settled", await probe());
  assert(dragSamples.length >= 20, "too few drag/snap adjacency samples captured", dragSamples);
  const sidesSeen = new Set(dragSamples.map((sample) => sample.side));
  assert(sidesSeen.has("left"), "orb never snapped to the left edge / left-side anchor", dragSamples);
  const framesSeen = new Set(dragSamples.map((sample) => sample.frame).filter(Boolean));
  report.dragSnapAdjacency = {
    samples: dragSamples,
    distinctAnchorFrames: framesSeen.size,
    maxGap: Math.max(...dragSamples.map((s) => s.gap)),
    maxDrift: Math.max(...dragSamples.map((s) => s.centerDrift)),
  };

  // Bug 3: five notifications while the call is live -> call row 0 pinned, 3 toasts, +2 more.
  const items = Array.from({ length: 5 }, (_, index) => ({
    id: `stack-toast-${index}-${Date.now()}`,
    type: "activity",
    category: "payments",
    title: "USDC received",
    body: `Received ${index + 1}.00 USDC from @alice`,
    summary: `Received ${index + 1}.00 USDC from @alice`,
    handle: "@alice",
    amount: `${index + 1}.00`,
    chain: "Arc",
    createdAt: new Date().toISOString(),
    url: "/activity",
    route: "/activity",
  }));
  const notifyDelivery = await sendToOrb({ type: "fazer/orb-notify", items });
  assert(notifyDelivery.ok === true && notifyDelivery.response?.displayed === true, "toast items were not displayed", notifyDelivery);
  await page.waitForTimeout(450);

  const stacked = await probe();
  const kinds = stacked.rows.map((row) => row.kind);
  assert(kinds[0] === "call", "row 0 is not the pinned call pill", stacked.rows);
  assert(kinds.filter((kind) => kind === "toast").length === 3, "expected exactly 3 visible toasts beneath the call", stacked.rows);
  assert(kinds.includes("overflow"), "+2 more overflow pill missing beneath the third toast", stacked.rows);
  assert(stacked.overflowCount === "2", "overflow pill does not report exactly 2 queued toasts", stacked.rows);
  // Consistent ~8px vertical gaps in stack order, whichever direction the column grows.
  const gaps = [];
  for (let i = 1; i < stacked.rows.length; i += 1) {
    const prev = stacked.rows[i - 1];
    const cur = stacked.rows[i];
    gaps.push(
      Math.round(
        (stacked.vdir === "up" ? prev.y - (cur.y + cur.h) : cur.y - (prev.y + prev.h)) * 10,
      ) / 10,
    );
  }
  report.stackAfterFive = { kinds, gaps, overflowCount: stacked.overflowCount };
  assert(gaps.every((gap) => gap > 3 && gap < 14), "stack rows do not keep a consistent ~8px gap", { gaps, rows: stacked.rows, vdir: stacked.vdir });

  // All five toasts were emitted at once: the first three die at ~4500ms, the promoted pair ~4.5s later.
  await page.waitForTimeout(5_200);
  const promoted = await probe();
  const promotedToasts = promoted.rows.filter((row) => row.kind === "toast");
  assert(promoted.rows[0]?.kind === "call", "call pill displaced or lost after first TTL sweep", promoted.rows);
  assert(promotedToasts.length > 0 && promotedToasts.length <= 2, "queued toasts did not promote after the first dismissals", promoted.rows);
  report.promotedStack = promoted.rows;

  await page.waitForTimeout(5_800);
  const drained = await probe();
  const remainingToasts = drained.rows.filter((row) => row.kind === "toast");
  assert(drained.rows[0]?.kind === "call", "call pill disappeared along with the toasts", drained.rows);
  assert(remainingToasts.length === 0, "non-call toasts stuck on screen past their TTL", drained.rows);
  report.drainedStack = drained.rows;
  await page.screenshot({ path: path.join(artifactDir, "orb-unified-stack-final.png") }).catch(() => undefined);

  report.ok = true;
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (context) await context.close().catch(() => undefined);
  await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
}
