import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The wallet sync banner must never mask auth or lock states: 423 means App Lock
// is correctly engaged (ShellAppLockGate owns that UX) and 401 means re-auth is
// needed - retrying /api/wallet fixes neither. Only genuine network/RPC/5xx
// failures may show the retryable "Couldn't sync wallet" banner.

const overview = readFileSync(join(__dirname, "..", "app", "(app)", "wallet", "wallet-overview.tsx"), "utf8");

describe("wallet sync banner is status-driven", () => {
  it("excludes 423 and 401 from the retryable sync failure state", () => {
    expect(overview).toContain("remote.error?.status === 423");
    expect(overview).toContain("remote.error?.status === 401");
    expect(overview).toContain("syncBannerFailed");
  });

  it("never renders the banner from the raw failed status alone", () => {
    expect(overview).not.toContain(`) : remote.status === "failed" && !isAutoRetrying ? (`);
  });

  it("stamps a structured diagnostic code on genuine sync failures", () => {
    expect(overview).toContain("syncDiagCode");
    expect(overview).toContain("WALLET_SYNC_");
    // Network-level failures (no HTTP status) fall back to the NETWORK class.
    expect(overview).toContain("`WALLET_SYNC_${remote.status === \"failed\" && remote.error?.status ? remote.error.status : \"NETWORK\"}`");
  });
});
