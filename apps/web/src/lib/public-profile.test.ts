import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const profilesSrc = readFileSync(join(__dirname, "profiles.ts"), "utf8");
const publicProfileRouteSrc = readFileSync(
  join(__dirname, "..", "app", "api", "public-profile", "[username]", "route.ts"),
  "utf8",
);
const userRouteSrc = readFileSync(
  join(__dirname, "..", "app", "api", "users", "[username]", "route.ts"),
  "utf8",
);
const handlePageSrc = readFileSync(join(__dirname, "..", "app", "[handle]", "page.tsx"), "utf8");
const userPageSrc = readFileSync(join(__dirname, "..", "app", "u", "[username]", "page.tsx"), "utf8");
const viewSrc = readFileSync(join(__dirname, "..", "components", "public-profile-view.tsx"), "utf8");
const sendWizardSrc = readFileSync(join(__dirname, "..", "app", "(app)", "send", "send-wizard.tsx"), "utf8");
const payLinkSrc = readFileSync(join(__dirname, "..", "features", "profile", "pay-link.ts"), "utf8");

describe("canonical /@<fazer_id> and /u/<fazer_id> profile routes", () => {
  it("share link builder emits /@<username>, never the old /send?fazer= link", () => {
    expect(payLinkSrc).toContain("/@${encodeURIComponent(normalized)}");
    expect(payLinkSrc).not.toContain("/send?fazer=");
  });

  it("the @[handle] route only accepts @-prefixed segments and 404s everything else", () => {
    expect(handlePageSrc).toContain('decoded.startsWith("@")');
    expect(handlePageSrc).toContain("notFound()");
    expect(handlePageSrc).toContain("FAZER_USERNAME_REGEX");
    expect(handlePageSrc).toContain("PublicProfileView");
  });

  it("the /u/[username] alias renders the same PublicProfileView", () => {
    expect(userPageSrc).toContain("PublicProfileView");
    expect(userPageSrc).toContain("FAZER_USERNAME_REGEX");
    expect(userPageSrc).toContain("notFound()");
  });
});

describe("public profile page", () => {
  it("renders the public card with Pay CTA and the private/not-found states", () => {
    expect(viewSrc).toContain("Pay {state.profile.handle}");
    expect(viewSrc).toContain("/send?fazer=");
    expect(viewSrc).toContain("This profile is private");
    expect(viewSrc).toContain("User not found");
    expect(viewSrc).toContain("/api/public-profile/");
  });

  it("never exposes wallet addresses, email, balances or activity fields", () => {
    // Assert on actual JSX/field access - the doc comment may mention these words.
    expect(viewSrc).not.toMatch(/\.(walletAddress|email|balance|balances|activity)\b/);
    expect(viewSrc).not.toContain("wallet");
  });
});

describe("public-profile API sanitization", () => {
  it("returns a minimal private payload - name, avatar and bio never leave the server", () => {
    expect(publicProfileRouteSrc).toContain('visibility: "private"');
    const privateStart = publicProfileRouteSrc.indexOf("if (profile.isPrivate)");
    const privateEnd = publicProfileRouteSrc.indexOf("});", privateStart);
    const privateBranch = publicProfileRouteSrc.slice(privateStart, privateEnd);
    expect(privateBranch).not.toContain("displayName");
    expect(privateBranch).not.toContain("avatarUrl");
    expect(privateBranch).not.toContain("bio");
    expect(privateBranch).toContain("username");
  });

  it("rate-limits by IP and needs no session for public profile reads", () => {
    expect(publicProfileRouteSrc).toContain("clientIp");
    expect(publicProfileRouteSrc).toContain("limitRequest");
    expect(publicProfileRouteSrc).not.toContain("requireUser");
  });
});

describe("privacy enforcement across search and lookup", () => {
  it("open search excludes private profiles at the query level", () => {
    const searchIdx = profilesSrc.indexOf("searchPublicProfiles");
    const searchBody = profilesSrc.slice(searchIdx, searchIdx + 2000);
    expect(searchBody).toContain("eq(profiles.isPrivate, false)");
  });

  it("the signed-in user lookup strips personal fields for private profiles", () => {
    expect(userRouteSrc).toContain("profile.isPrivate && profile.userId !== user.id");
    const privateIdx = userRouteSrc.indexOf("profile.isPrivate && profile.userId !== user.id");
    const privateBranch = userRouteSrc.slice(privateIdx, privateIdx + 600);
    expect(privateBranch).toContain("displayName: null");
    expect(privateBranch).toContain("avatarUrl: null");
    expect(privateBranch).toContain("bio: null");
  });
});

describe("/send?fazer=<id> auto-select", () => {
  it("watches the fazer param reactively and resolves into the fazer-chain step", () => {
    expect(sendWizardSrc).toContain("SendPrefillWatcher");
    expect(sendWizardSrc).toContain("useSearchParams");
    expect(sendWizardSrc).toContain('searchParams.get("fazer")');
    expect(sendWizardSrc).toContain('setStep("fazer-chain")');
    expect(sendWizardSrc).toContain("Fazer user not found");
    expect(sendWizardSrc).toContain("<Suspense");
  });
});
