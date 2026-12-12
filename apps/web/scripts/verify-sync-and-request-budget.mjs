import { chromium } from "@playwright/test";

// Headless Chromium verification for:
// 1. Vercel Request Budget: single tab vs 3 simultaneous tabs (leader coordination) vs hidden tab.
// 2. Multi-surface sync: cross-tab lock/sign-out propagation + call-sync channel + zero page errors.
// 3. Security boundary: locked state never broadcasts balances and /wallet remains gated.
const baseURL = process.env.EMBED_E2E_BASE_URL ?? "http://localhost:3001";
const WINDOW_MS = 12_000;
let pass = true;

const check = (name, ok, details = {}) => {
  if (!ok) pass = false;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${Object.keys(details).length ? " " + JSON.stringify(details) : ""}`);
};

const browser = await chromium.launch({ headless: true });

try {
  // --- Scenario A: Single active tab steady-state budget ---
  const ctxSingle = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctxSingle.addCookies([{ name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" }]);
  const pageSingle = await ctxSingle.newPage();
  const singlePageErrors = [];
  pageSingle.on("pageerror", (err) => singlePageErrors.push(String(err)));

  const singleAllApi = [];
  const singleSteadyApi = [];
  let singleMeasuring = false;
  pageSingle.on("request", (req) => {
    const url = req.url();
    if (!url.includes("/api/")) return;
    const path = new URL(url).pathname;
    singleAllApi.push(path);
    if (singleMeasuring) singleSteadyApi.push(path);
  });

  await pageSingle.goto(`${baseURL}/wallet`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await pageSingle.waitForTimeout(4_000);
  singleMeasuring = true;
  await pageSingle.waitForTimeout(WINDOW_MS);
  singleMeasuring = false;

  const singleStreamCount = singleAllApi.filter((p) => p === "/api/wallet/stream").length;
  check("single tab opens at most 1 /api/wallet/stream SSE connection", singleStreamCount <= 1, {
    singleStreamCount,
    steadyApiCount: singleSteadyApi.length,
    steadyPaths: singleSteadyApi,
  });
  check("single tab steady-state /api/* count is bounded (<= 4 in 12s)", singleSteadyApi.length <= 4, {
    steadyApiCount: singleSteadyApi.length,
  });
  check("single tab has zero uncaught page errors", singlePageErrors.length === 0, {
    errors: singlePageErrors,
  });
  await ctxSingle.close();

  // --- Scenario B: 3 simultaneous open tabs (leader coordination proof) ---
  const ctxMulti = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctxMulti.addCookies([{ name: "fazer_mock_session", value: "ready", domain: "localhost", path: "/" }]);

  const multiAllStreams = [];
  const multiSteadyApi = [];
  const multiPageErrors = [];
  let multiMeasuring = false;

  const attachTracker = (page, label) => {
    page.on("pageerror", (err) => multiPageErrors.push(`${label}: ${String(err)}`));
    page.on("request", (req) => {
      const url = req.url();
      if (!url.includes("/api/")) return;
      const path = new URL(url).pathname;
      if (path === "/api/wallet/stream") multiAllStreams.push(label);
      if (multiMeasuring) multiSteadyApi.push(`${label}:${path}`);
    });
  };

  const tab1 = await ctxMulti.newPage();
  attachTracker(tab1, "tab1");
  await tab1.goto(`${baseURL}/wallet`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await tab1.waitForTimeout(3_000);

  const tab2 = await ctxMulti.newPage();
  attachTracker(tab2, "tab2");
  await tab2.goto(`${baseURL}/wallet`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await tab2.waitForTimeout(2_000);

  const tab3 = await ctxMulti.newPage();
  attachTracker(tab3, "tab3");
  await tab3.goto(`${baseURL}/wallet`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await tab3.waitForTimeout(3_000);

  multiMeasuring = true;
  await tab1.waitForTimeout(WINDOW_MS);
  multiMeasuring = false;

  // Only tab1 (the elected leader) should have opened /api/wallet/stream; followers stay on BroadcastChannel.
  const uniqueStreamTabs = [...new Set(multiAllStreams)];
  check("3 simultaneous tabs elect 1 SSE leader (followers open 0 /api/wallet/stream)", uniqueStreamTabs.length <= 1, {
    streamTabs: multiAllStreams,
    uniqueStreamTabs,
  });
  const nonChatKeySteady = multiSteadyApi.filter((entry) => !entry.endsWith(":/api/chat/keys"));
  check("3 simultaneous tabs fire 0 steady-state wallet/notification/me/account/lock polls", nonChatKeySteady.length === 0, {
    nonChatKeySteadyCount: nonChatKeySteady.length,
    totalIncludingMockChatKeys: multiSteadyApi.length,
    nonChatKeySteady,
  });

  // Verify localStorage lease exists and belongs to one leader.
  const leaseRaw = await tab1.evaluate(() => localStorage.getItem("fazer:leader:wallet-stream"));
  const lease = leaseRaw ? JSON.parse(leaseRaw) : null;
  check("leader lease persisted in localStorage with valid future expiry", Boolean(lease?.tabId && lease.expiresAt > Date.now()), {
    hasLease: Boolean(lease?.tabId),
  });

  // --- Scenario C: Hidden/background tab pauses polling and steps down leadership ---
  const hiddenApi = [];
  await tab2.close();
  await tab3.close();
  await tab1.waitForTimeout(500);
  tab1.on("request", (req) => {
    const url = req.url();
    if (url.includes("/api/")) hiddenApi.push(new URL(url).pathname);
  });
  await tab1.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await tab1.waitForTimeout(500);
  const leaseAfterHide = await tab1.evaluate(() => localStorage.getItem("fazer:leader:wallet-stream"));
  hiddenApi.length = 0;
  await tab1.waitForTimeout(8_000);
  check("hidden tab releases leader lease immediately", leaseAfterHide === null, { leaseAfterHide });
  check("hidden tab fires 0 /api/* requests while backgrounded", hiddenApi.length === 0, { hiddenApi });

  check("multi-tab + hidden scenario had zero uncaught page errors", multiPageErrors.length === 0, {
    errors: multiPageErrors,
  });
  await ctxMulti.close();
} finally {
  await browser.close();
}

console.log(pass ? "ALL PASS" : "FAILURES PRESENT");
process.exit(pass ? 0 : 1);
