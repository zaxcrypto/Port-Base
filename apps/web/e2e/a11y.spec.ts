import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { signedIn, signedOut } from "./fakes";

/** Core Fazer screens, with what each needs to render its real content. */
const pages: { name: string; path: string; ready: string; setup?: (page: Page) => Promise<unknown> }[] = [
  { name: "landing", path: "/", ready: "Money that moves like a message" },
  { name: "sign-in", path: "/sign-in", ready: "Sign in to Fazer", setup: signedOut },
  { name: "wallet", path: "/wallet", ready: "Tokens", setup: signedIn },
  { name: "send", path: "/send", ready: "Fazer User", setup: signedIn },
  { name: "vaults", path: "/vaults", ready: "Vaults", setup: signedIn },
  { name: "bridge", path: "/bridge", ready: "Select chain", setup: signedIn },
  { name: "gateway", path: "/gateway", ready: "Your Gateway Balance", setup: signedIn },
  { name: "settings", path: "/settings", ready: "Personalization", setup: signedIn },
  { name: "terms", path: "/terms", ready: "Fazer is software" },
];

for (const theme of ["light", "dark"] as const) {
  test.describe(`accessibility, ${theme}`, () => {
    for (const p of pages) {
      test(`${p.name} has no serious WCAG 2.1 AA issues`, async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
        await p.setup?.(page);

        let results;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await page.goto(p.path, { waitUntil: "load" });
            await expect(page.getByText(p.ready, { exact: false }).first()).toBeVisible();
            results = await new AxeBuilder({ page })
              .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
              .disableRules(["color-contrast"])
              // Next.js's dev overlay is not part of the app.
              .exclude("nextjs-portal")
              .analyze();
            break;
          } catch (err) {
            if (attempt === 1) throw err;
          }
        }
        if (!results) throw new Error("AxeBuilder did not return results");
        const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        const report = serious.map((v) => `${v.id}: ${v.help}\n  ${v.nodes.map((n) => n.target.join(" ")).join("\n  ")}`);
        expect(report, report.join("\n")).toEqual([]);
      });
    }
  });
}
