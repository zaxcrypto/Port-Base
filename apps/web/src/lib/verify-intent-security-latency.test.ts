import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = resolve(__dirname, "..", "..");

function readWeb(relPath: string): string {
  return readFileSync(resolve(WEB_ROOT, relPath), "utf8");
}

describe("Verification intent security and latency invariants", () => {
  it("parallelizes pre-checks in POST /api/verify/intents/[intentId]/passkey", () => {
    const src = readWeb("src/app/api/verify/intents/[intentId]/passkey/route.ts");
    expect(src).toMatch(/Promise\.all\(\[requireUser\(\), params\]\)/);
    expect(src).toMatch(/Promise\.all\(\[\s*limitRequest\(`verify-intent-options:\$\{user\.id\}`, 20\),\s*getVerificationIntentForOwner\(database, \{ intentId, userId: user\.id \}\),?\s*\]\)/);
  });

  it("parallelizes pre-checks and enforces server-side PIN/Passkey verification before atomic intent claim in execute route", () => {
    const src = readWeb("src/app/api/verify/intents/[intentId]/execute/route.ts");
    expect(src).toMatch(/Promise\.all\(\[\s*requireSession\(\),\s*limitRequest\(`verify-intent-exec-ip:/);
    expect(src).toMatch(/Promise\.all\(\[\s*limitRequest\(`verify-intent-exec:\$\{user\.id\}`/);
    expect(src).toMatch(/Promise\.all\(\[\s*refreshSessionFreshness\(database, authSession\.session\.id\)/);

    const pinIdx = src.indexOf("verifyCurrentPin(database");
    const passkeyIdx = src.indexOf("verifyMfaPasskeyAssertion(database");
    const claimIdx = src.indexOf("claimPendingIntentAtomically(database");
    expect(pinIdx).toBeGreaterThan(-1);
    expect(passkeyIdx).toBeGreaterThan(-1);
    expect(claimIdx).toBeGreaterThan(pinIdx);
    expect(claimIdx).toBeGreaterThan(passkeyIdx);
  });

  it("renders live receipt status, fees, Passkey loading label, and fast verifying poll in VerifyIntentView", () => {
    const src = readWeb("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(src).toContain('status={executed.txHash || executed.explorerUrl ? "confirmed" : "pending"}');
    expect(src).toContain("fazerFee={feeLabels.fazer}");
    expect(src).toContain('pendingLabel: "Verifying on-chain..."');
    expect(src).toContain('{verifying ? "Verifying..." : "Verify with Passkey"}');
    expect(src).toMatch(/setTimeout\(\(\) => void check\(\), 900\)/);
  });

  it("locks verification but offers a top-level escape when the browser cannot report occlusion", () => {
    const observer = readWeb("src/lib/use-in-plain-view.ts");
    // Unsupported is detected from the entry itself, never inferred from ratios or timers.
    expect(observer).toContain('typeof entry?.isVisible === "boolean"');
    expect(observer).toContain("unsupported: true");
    // Fail-closed holds: unsupported never flips plain true.
    expect(observer).not.toMatch(/plain:\s*true,\s*covered:\s*false,\s*unsupported:\s*true/);

    const view = readWeb("src/app/verify/[intentId]/verify-intent-view.tsx");
    expect(view).toContain("unsupported");
    expect(view).toContain("Continue on Fazer");
    expect(view).toContain('target="_blank"');
    expect(view).toContain('rel="noopener"');
    expect(view).toContain("/verify/${encodeURIComponent(intentId)}");
  });

  it("serializes an account's claims on a transaction-scoped advisory lock before counting the daily cap", () => {
    const src = readWeb("src/lib/claims.ts");
    const lockIdx = src.indexOf("pg_advisory_xact_lock");
    const countIdx = src.indexOf("recent >= policy.maxClaimsPerDay");
    expect(lockIdx).toBeGreaterThan(-1);
    expect(countIdx).toBeGreaterThan(-1);
    expect(lockIdx).toBeLessThan(countIdx);
    expect(src).toContain("claim-cap:");
    expect(src).toContain("hashtext");
  });
});
