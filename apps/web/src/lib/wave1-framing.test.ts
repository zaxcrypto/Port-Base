import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

/**
 * Wave 1 - H-3 framing + plain-view regression locks.
 */

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("frame-ancestors headers", () => {
  it("admits any https ancestor only for /panel and /verify", async () => {
    const rules = await (nextConfig.headers as () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>>)();
    const cspFor = (source: string) =>
      rules.find((r) => r.source === source)?.headers.find((h) => h.key === "Content-Security-Policy")?.value;

    for (const source of ["/panel/:path*", "/verify/:path*"]) {
      expect(cspFor(source)).toContain("https:");
    }

    const restricted = [
      "/wallet/:path*",
      "/send/:path*",
      "/claim/:path*",
      "/refunds/:path*",
      "/chat/:path*",
      "/settings/:path*",
      "/bridge/:path*",
      "/gateway/:path*",
      "/vaults/:path*",
      "/profile/:path*",
      "/receive/:path*",
    ];
    for (const source of restricted) {
      const csp = cspFor(source);
      expect(csp, source).toContain("frame-ancestors 'self' chrome-extension:");
      expect(csp, source).not.toMatch(/chrome-extension: https:(?!\/)/);
      expect(csp, source).toContain("https://web.telegram.org");
    }
  });
});

describe("plain-view guards on sensitive confirms", () => {
  const guarded = [
    "src/features/vaults/components/vault-deposit-drawer-live.tsx",
    "src/features/vaults/components/vault-withdraw-drawer-live.tsx",
    "src/features/vaults/components/vault-borrow-drawer.tsx",
    "src/features/vaults/components/vault-repay-drawer.tsx",
    "src/components/swap-view.tsx",
    "src/app/(app)/settings/security-settings.tsx",
    "src/app/(app)/settings/password.tsx",
    "src/app/(app)/settings/pin-management-sheet.tsx",
  ];

  it.each(guarded)("%s blocks the confirm while not in plain view", (file) => {
    const src = read(file);
    expect(src).toContain("useInPlainView(");
    expect(src).toContain("useOnAnotherSite()");
    expect(src).toMatch(/Blocked = onAnotherSite && !\w+Plain/);
    expect(src).toContain("Blocked");
  });
});

describe("vault approval wiring", () => {
  it("routes vault actions through the approval sheet", () => {
    const ctx = read("src/features/vaults/vault-context.tsx");
    expect(ctx).toContain("useApproval");
    expect(ctx).toContain("FloatingApprovalSheet approver={vaultApprover}");
    expect(ctx).toContain('kind: "vault"');
    expect(ctx).toContain("idempotencyKey");
  });
});
