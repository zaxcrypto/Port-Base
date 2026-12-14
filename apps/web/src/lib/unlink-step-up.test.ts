import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actionHash, stepUpActionFromRequest } from "./step-up";

const read = (rel: string) => readFileSync(join(__dirname, rel), "utf8");

describe("account_unlink step-up action", () => {
  it("serializes bound to the exact platform", () => {
    const xHash = actionHash({ type: "account_unlink", platform: "x" });
    const ghHash = actionHash({ type: "account_unlink", platform: "github" });
    expect(xHash).not.toBe(ghHash);
    expect(xHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("round-trips from the client-facing request shape without drift", () => {
    const action = stepUpActionFromRequest({ type: "account_unlink", platform: "discord" }, "mainnet");
    expect(action).toEqual({ type: "account_unlink", platform: "discord" });
    expect(actionHash(action)).toBe(actionHash({ type: "account_unlink", platform: "discord" }));
  });
});

describe("DELETE /api/accounts/[platform] requires a platform-bound approval", () => {
  it("verifies an approval for the exact platform before unlinking", () => {
    const route = read("../app/api/accounts/[platform]/route.ts");
    expect(route).toContain('action: { type: "account_unlink", platform }');
    expect(route).toContain("verifyApproval");
    // unlinkIdentity may only run after the approval check passes.
    const approveAt = route.indexOf("verifyApproval(db()");
    const unlinkAt = route.indexOf("unlinkIdentity(db()");
    expect(approveAt).toBeGreaterThan(-1);
    expect(unlinkAt).toBeGreaterThan(approveAt);
  });

  it("treats unlinking as security posture so a bare TOTP step-up never approves it", () => {
    const approvals = read("approvals.ts");
    const postureBlock = approvals.slice(approvals.indexOf("isSecurityPosture"), approvals.indexOf("isSecurityPosture") + 400);
    expect(postureBlock).toContain('"account_unlink"');
  });

  it("the client binds the approval to the platform being unlinked", () => {
    const client = read("../app/(app)/settings/oauth-account.tsx");
    expect(client).toContain('type: "account_unlink", platform');
    expect(client).toContain("FloatingApprovalSheet");
  });
});
