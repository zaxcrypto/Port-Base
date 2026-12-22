import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { nativeButtonThemeVars } from "./pay-button.ts";

test("nativeButtonThemeVars uses translucent dark fallback when Discord banner button style is unavailable", () => {
  const vars = nativeButtonThemeVars({ fallback: "translucent-dark" });
  assert.equal(vars["--fazer-btn-bg"], "rgba(17, 18, 20, 0.62)");
  assert.equal(vars["--fazer-btn-ink"], "rgb(255, 255, 255)");
  assert.equal(vars["--fazer-btn-shadow"], "none");
  assert.equal(vars["--fazer-btn-hover-filter"], "none");
});

test("nativeButtonThemeVars preserves sibling translucent dark button colors on Discord popouts", () => {
  const vars = nativeButtonThemeVars({
    backgroundColor: "rgba(0, 0, 0, 0.45)",
    inkColor: "rgb(255, 255, 255)",
    fallback: "translucent-dark",
  });
  assert.equal(vars["--fazer-btn-bg"], "rgba(0, 0, 0, 0.45)");
  assert.equal(vars["--fazer-btn-ink"], "rgb(255, 255, 255)");
  assert.ok(vars["--fazer-btn-hover-bg"].startsWith("rgba("));
});

test("nativeButtonThemeVars matches light and dark sibling buttons on GitHub, Farcaster, and Discord modals", () => {
  const light = nativeButtonThemeVars({
    backgroundColor: "rgb(246, 248, 250)",
    inkColor: "rgb(36, 41, 47)",
    borderColor: "rgb(208, 215, 222)",
    borderWidth: "1px",
    borderStyle: "solid",
    fallback: "surface",
  });
  assert.equal(light["--fazer-btn-bg"], "rgb(246, 248, 250)");
  assert.equal(light["--fazer-btn-ink"], "rgb(36, 41, 47)");
  assert.equal(light["--fazer-btn-border"], "1px solid rgb(208, 215, 222)");

  const dark = nativeButtonThemeVars({
    backgroundColor: "rgb(33, 38, 45)",
    inkColor: "rgb(201, 209, 217)",
    borderColor: "rgb(48, 54, 61)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderRadius: "8px",
    fallback: "surface",
  });
  assert.equal(dark["--fazer-btn-bg"], "rgb(33, 38, 45)");
  assert.equal(dark["--fazer-btn-ink"], "rgb(201, 209, 217)");
  assert.equal(dark["--fazer-btn-border"], "1px solid rgb(48, 54, 61)");
  assert.equal(dark["--fazer-btn-radius"], "8px");
});

test("nativeButtonThemeVars adapts cleanly from page surface when no sibling button exists (Gmail / signed-out Farcaster)", () => {
  const light = nativeButtonThemeVars({
    backgroundColor: "rgba(0, 0, 0, 0)",
    surfaceColor: "rgb(255, 255, 255)",
    inkColor: "rgb(32, 33, 36)",
    fallback: "surface",
  });
  assert.notEqual(light["--fazer-btn-bg"], "");
  assert.equal(light["--fazer-btn-ink"], "rgb(32, 33, 36)");

  const dark = nativeButtonThemeVars({
    backgroundColor: "rgba(0, 0, 0, 0)",
    surfaceColor: "rgb(18, 18, 18)",
    inkColor: "rgb(232, 234, 237)",
    fallback: "surface",
  });
  assert.notEqual(dark["--fazer-btn-bg"], "");
  assert.equal(dark["--fazer-btn-ink"], "rgb(232, 234, 237)");
});

test("Discord, GitHub, Farcaster, and Gmail site adapters all apply native Pay button theming", () => {
  for (const file of ["./discord-site.ts", "./github-site.ts", "./farcaster-site.ts", "./gmail-site.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(src.includes("applyNativePayButtonTheme("), `${file} must call applyNativePayButtonTheme`);
  }
});
