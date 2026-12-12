import { describe, expect, it } from "vitest";
import { pushBannerAllowedOn } from "./push-banner-paths";

describe("pushBannerAllowedOn", () => {
  it("suppresses the banner throughout the setup wizard", () => {
    // Regression: a signed-in user mid-onboarding saw the prompt cover the wallet/PIN/passkey
    // wizard before the account was even fully created. The prompt is for the real app only.
    expect(pushBannerAllowedOn("/setup")).toBe(false);
    expect(pushBannerAllowedOn("/setup/pin")).toBe(false);
  });

  it("suppresses the banner on framed landing demos", () => {
    expect(pushBannerAllowedOn("/demo/wallet")).toBe(false);
  });

  it("allows the banner inside the real app", () => {
    expect(pushBannerAllowedOn("/")).toBe(true);
    expect(pushBannerAllowedOn("/wallet")).toBe(true);
    expect(pushBannerAllowedOn("/settings")).toBe(true);
    // "/setup-complete" style siblings must not be caught by the prefix check.
    expect(pushBannerAllowedOn("/setupcomplete")).toBe(true);
  });
});
