import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const floatingSrc = readFileSync(join(__dirname, "components/chat-active-thread.tsx"), "utf8");
const pageSrc = readFileSync(join(__dirname, "chat-page-view.tsx"), "utf8");
const contextSrc = readFileSync(join(__dirname, "chat-context.tsx"), "utf8");
const watchdogSrc = readFileSync(join(__dirname, "use-thread-watchdog.ts"), "utf8");

describe("zero infinite skeletons: thread recovery state machine", () => {
  it("both thread surfaces escalate a stalled loading stretch through the shared watchdog", () => {
    expect(floatingSrc).toContain("useWatchdogThreadState(rawThreadState, conversation.id)");
    expect(pageSrc).toContain("useWatchdogThreadState(rawThreadState, activeConversation?.id ?? null)");
    expect(watchdogSrc).toContain("THREAD_LOAD_WATCHDOG_MS");
    // the watchdog error flip must be render-pure: the timer callback flips state, render only reads
    expect(watchdogSrc).not.toMatch(/threadLoadingTimedOut\([^)]*Date\.now\(\)/);
  });

  it("the floating thread surfaces locked keys before skeletons, never hollow bubbles", () => {
    const lockIdx = floatingSrc.indexOf("{isE2eeLocked ? (");
    const skeletonIdx = floatingSrc.indexOf('threadState === "loading" && conversation.messages.length === 0');
    expect(lockIdx).toBeGreaterThan(-1);
    expect(skeletonIdx).toBeGreaterThan(-1);
    expect(lockIdx).toBeLessThan(skeletonIdx);
    // bubbles stay hidden while keys are locked: the message list render is gated too
    expect(floatingSrc).toContain("{!isE2eeLocked && dedupeSecurityNotices(conversation.messages).map(");
  });

  it("the floating thread unlock CTA opens the canonical PIN wizard inline", () => {
    expect(floatingSrc).toContain("ChatE2eePinWizard");
    expect(floatingSrc).toContain('mode={e2eeStatus === "needs_unlock" ? "unlock" : "setup"}');
    expect(floatingSrc).toContain("Unlock chat to read messages");
  });

  it("both retry buttons reset the watchdog window and re-enter the full load pipeline", () => {
    for (const src of [floatingSrc, pageSrc]) {
      const resetIdx = src.indexOf("resetWatchdog();");
      const retryIdx = src.indexOf("retryThreadLoad(");
      expect(resetIdx).toBeGreaterThan(-1);
      expect(retryIdx).toBeGreaterThan(resetIdx);
    }
  });

  it("retryThreadLoad re-runs the bootstrap first so a stranded bootstrap cannot re-strand the retry", () => {
    const fnStart = contextSrc.indexOf("const retryThreadLoad = useCallback(");
    expect(fnStart).toBeGreaterThan(-1);
    const fnBlock = contextSrc.slice(fnStart, fnStart + 600);
    expect(fnBlock).toContain("ensureE2eeBootstrap");
    expect(fnBlock).toContain("loadMessages(conversationId)");
    // bootstrap before messages: a key-less retry would just decrypt-fail again
    expect(fnBlock.indexOf("ensureE2eeBootstrap")).toBeLessThan(fnBlock.indexOf("loadMessages(conversationId)"));
  });

  it("the first-page pipeline is hard-bounded so the dedupe slot always frees for retry", () => {
    const loadStart = contextSrc.indexOf("return dedupeKeyed(messagesInflightRef.current, conversationId");
    expect(loadStart).toBeGreaterThan(-1);
    const block = contextSrc.slice(loadStart, loadStart + 1200);
    expect(block).toContain("withTimeout(");
    expect(block).toContain("MESSAGE_PIPELINE_TIMEOUT_MS");
    // any failure inside the bounded pipeline lands in the catch, which flips the thread
    // to the retryable error state instead of stranding the skeleton
    const catchIdx = contextSrc.indexOf("withThreadLoadError(prev, conversationId, true)");
    expect(catchIdx).toBeGreaterThan(loadStart);
  });

  it("stale loads cannot clobber: one in-flight load per conversation, merged by id", () => {
    // dedupeKeyed serializes per conversation id, and completion writes are functional
    // merges keyed on the conversation id - there is never a newer in-flight load for the
    // same id to overwrite, which is strictly stronger than a request-id counter.
    expect(contextSrc).toContain("dedupeKeyed(messagesInflightRef.current, conversationId");
    expect(contextSrc).toContain("mergeChatMessages(mergeChatMessages(c.messages, decrypted), pendingMsgs)");
  });

  it("locked sessions revalidate undecryptable placeholder threads once keys unlock", () => {
    // the unlock path invalidates exactly the threads holding decryptError placeholders so
    // they re-decrypt for real, while the merged messages stay visible (no skeleton flash)
    const revalidate = contextSrc.slice(
      contextSrc.indexOf("const revalidateUnlockedMessages"),
      contextSrc.indexOf("/** Infinite scroll up"),
    );
    expect(revalidate).toContain("c.messages.some((m) => m.decryptError)");
    expect(revalidate).toContain("messagesLoaded: false");
    const unlock = contextSrc.slice(contextSrc.indexOf("const unlockE2eePin"), contextSrc.indexOf("const changeE2eePin"));
    expect(unlock).toContain('setE2eeStatus("ready")');
    expect(unlock).toContain("await revalidateUnlockedMessages()");
  });
});
