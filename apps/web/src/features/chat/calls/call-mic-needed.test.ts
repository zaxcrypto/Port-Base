import { describe, expect, it } from "vitest";
import { callIslandSnapshot } from "./call-log";

const call = { id: "c1" };
const peer = { name: "dev", handle: "dev", avatar: "" };

describe("mic-needed island snapshot", () => {
  it("surfaces a mic-needed pill when a failed accept re-rings the call", () => {
    const snap = callIslandSnapshot({ phase: "incoming", call, peer, connectedAtMs: null, muted: false, micNeeded: true });
    expect(snap).not.toBeNull();
    expect(snap?.micNeeded).toBe(true);
    expect(snap?.phase).toBe("incoming");
  });

  it("keeps plain incoming rings visible on the orb across reload", () => {
    expect(callIslandSnapshot({ phase: "incoming", call, peer, connectedAtMs: null, muted: false })?.phase).toBe("incoming");
  });

  it("never emits mic-needed once the notice clears", () => {
    const snap = callIslandSnapshot({ phase: "connecting", call, peer, connectedAtMs: null, muted: false, micNeeded: false });
    expect(snap?.micNeeded).toBeUndefined();
  });
});

describe("microphone permission recovery wiring", () => {
  it("keeps clean call copy in the island and never overwrites status with media notices", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("./call-island.tsx", import.meta.url), "utf8"),
    );
    expect(source).not.toContain("Allow mic");
    expect(source).not.toContain("mediaNotice");
    expect(source).toContain('text-white/50">Incoming call</span>');
    expect(source).toContain("islandStatusText({");
  });

  it("listens for popup permission grants and keeps prompt-state rings quiet", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("./call-context.tsx", import.meta.url), "utf8"),
    );
    expect(source).toContain('navigator.permissions.query({ name: "microphone" as PermissionName })');
    expect(source).toContain("new BroadcastChannel(CALL_MIC_PERMISSION_CHANNEL)");
    expect(source).toContain('data?.type !== "MIC_GRANTED"');
    expect(source).toContain("void answerIncomingCallById(callId);");
    expect(source).toContain("acquireMic: acquireMicrophone");
    expect(source).toContain('if (mediaNotice === "Please turn on mic access") setMediaNotice(null);');
    expect(source).toContain('setPhase(live.status === "ringing" ? "incoming" : "connecting");');
    expect(source).not.toContain('micPermissionState === "prompt"');
    expect(source).not.toContain("beforeunload");
  });

  it("uses the compact helper route to invoke Chrome's native microphone prompt", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("../../../app/call/mic-permission/mic-permission-client.tsx", import.meta.url), "utf8"),
    );
    expect(source).toContain("navigator.mediaDevices.getUserMedia({ audio: true })");
    expect(source).toContain('navigator.permissions.query({ name: "microphone" as PermissionName })');
    expect(source).toContain("permission.onchange = readState");
    expect(source).toContain("new BroadcastChannel(CALL_MIC_PERMISSION_CHANNEL)");
    expect(source).toContain("new CustomEvent(CALL_MIC_PERMISSION_EVENT");
    expect(source).toContain("window.close()");
    expect(source).toContain("closeHelper: true");
    expect(source).toContain("void requestMic();");
    expect(source).toContain("NotAllowedError");
    expect(source).toContain("SecurityError");
    expect(source).toContain("Enable microphone");
    expect(source).not.toContain("Allow mic");
    expect(source).toContain("Microphone blocked");
    expect(source).toContain("address bar");
    expect(source).not.toContain("amber");
  });
});
