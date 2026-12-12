import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isExactAppLockExemptPath } from "./app-lock-state";

const sessionSrc = readFileSync(join(__dirname, "..", "components", "session.tsx"), "utf8");
const callPageSrc = readFileSync(join(__dirname, "..", "app", "call", "page.tsx"), "utf8");
const callHostSrc = readFileSync(join(__dirname, "..", "app", "call", "call-host.tsx"), "utf8");

describe("App Lock exact route exemptions", () => {
  it("exempts only the two call helper pathnames", () => {
    expect(isExactAppLockExemptPath("/call")).toBe(true);
    expect(isExactAppLockExemptPath("/call/mic-permission")).toBe(true);
  });

  it("never treats prefixes, nested segments, or similar names as exempt", () => {
    for (const pathname of [
      "/call/",
      "/call/anything",
      "/call/mic-permission/",
      "/call/mic-permission/extra",
      "/callx",
      "/calls",
      "/send",
      "/settings",
      "/portfolio",
      "/wallet",
    ]) {
      expect(isExactAppLockExemptPath(pathname), pathname).toBe(false);
    }
  });

  it("routes the exemption through the shared exact-path predicate", () => {
    expect(sessionSrc).toContain("isExactAppLockExemptPath(pathname)");
    expect(sessionSrc).not.toContain('pathname.startsWith("/call');
  });

  it("keeps one gate instance across client navigation so locked state cannot be escaped", () => {
    expect(sessionSrc).toContain("pathname={pathname}");
    expect(sessionSrc).toContain("key={accountEpoch}");
    expect(sessionSrc).not.toMatch(/key=\{[^}]*pathname[^}]*\}/);
    expect(sessionSrc).toContain("active ?");
    expect(sessionSrc).toContain("<AppLockGate {...props} />");
  });

  it("keeps the exempt call host isolated from interactive AppShell chrome", () => {
    expect(callPageSrc).not.toContain('from "@/components/app-shell"');
    expect(callPageSrc).not.toContain("<AppShell");
    expect(callPageSrc).toContain("<RequireSession fallback={<CallHost />}>");
    expect(callHostSrc).toContain("BlurredHomeSkeleton");
  });
});
