import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Guards the swap review auto-pause: the 15s silent quote refresh loop must stop after 10
 * gesture-less rounds (upstream quotes cost rate-limited API calls), the friendly continue
 * sheet must follow the canonical bottom-sheet pattern, and resuming must restart the loop.
 */
const src = readFileSync("src/components/swap-view.tsx", "utf8");

describe("swap review AFK auto-pause", () => {
  it("pauses exactly after 10 silent refreshes without a user gesture", () => {
    expect(src).toContain("SWAP_IDLE_REFRESH_LIMIT = 10");
    expect(src).toContain("idleRoundsRef.current >= SWAP_IDLE_REFRESH_LIMIT");
    // The in-flight quote/fee fetch is aborted the moment the loop pauses.
    expect(src).toContain("abortRef.current?.abort();");
    expect(src).toContain("setQuotePaused(true)");
  });

  it("counts only real user gestures as activity, never the ticking countdown", () => {
    expect(src).toContain('window.addEventListener("pointerdown", resetIdle, { capture: true })');
    expect(src).toContain('window.addEventListener("keydown", resetIdle, { capture: true })');
    expect(src).toContain("idleRoundsRef.current = 0");
  });

  it("halts the refresh and countdown intervals entirely while paused", () => {
    expect(src).toContain('if (step !== "review" || !quote || quotePaused) return;');
  });

  it("resumes with a fresh quote and a reset counter on Continue", () => {
    const resumeStart = src.indexOf("const resumeQuotes = useCallback");
    const resumeEnd = src.indexOf("}, [fetchQuote]);", resumeStart);
    const body = src.slice(resumeStart, resumeEnd);
    expect(body).toContain("idleRoundsRef.current = 0");
    expect(body).toContain("setQuotePaused(false)");
    expect(body).toContain("void fetchQuote(true)");
  });

  it("renders the pause as a canonical bottom sheet with the Fazer mark and a Continue button", () => {
    expect(src).toContain("<DrawerPortal isOpen={quotePaused} onClose={resumeQuotes}");
    expect(src).toContain('rounded-t-[28px] border-t border-border bg-card shadow-2xl');
    expect(src).toContain("<FazerMark");
    expect(src).toMatch(/>\s*Continue\s*<\/button>/);
    // The friendly one-liner: no em/en dashes, no grammar slips.
    expect(src).toContain("Looks like you stepped away - your quotes dozed off too.");
    expect(src).not.toContain("Okey");
    expect(src).not.toContain("u went");
  });

  it("clears any stale pause on every user-driven entry back into the review step", () => {
    const reviewStart = src.indexOf("const review = async");
    const reviewBody = src.slice(reviewStart, reviewStart + 500);
    expect(reviewBody).toContain("idleRoundsRef.current = 0");
    expect(reviewBody).toContain("setQuotePaused(false)");
    // The execute-error path back into review resets it too, so a pause can never go stale.
    const errorStart = src.indexOf('setStep("review");', src.indexOf("toast.error(message)"));
    expect(src.slice(errorStart - 200, errorStart)).toContain("setQuotePaused(false)");
  });
});
