"use client";

/**
 * Voice-call audio routing: which physical output an `<audio>` element's sink should be.
 * Calls default to the earpiece (the "communications" pseudo-device Android exposes for
 * voice); the loudspeaker only engages when the user taps Speaker, matching what every
 * dialer app does. Pure helpers stay testable; the DOM bits inject as dependencies.
 */

export interface AudioOutputDevice {
  deviceId: string;
  kind: string;
  label: string;
}

/**
 * Ordered `setSinkId` deviceId candidates, best first. `""` is the system default, the
 * last resort for both modes (during a voice call Chromium maps it to the voice path).
 */
export function audioOutputCandidates(devices: AudioOutputDevice[], speakerOn: boolean): string[] {
  const outs = devices.filter((d) => d.kind === "audiooutput");
  const byPattern = (re: RegExp) =>
    outs.filter((d) => re.test(`${d.deviceId} ${d.label}`)).map((d) => d.deviceId);

  const seen = new Set<string>();
  const ids: string[] = [];
  const push = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  if (speakerOn) {
    for (const id of byPattern(/speaker/i)) push(id);
  } else {
    // Chromium's voice-communication pseudo-device is the earpiece route on Android.
    push("communications");
    for (const id of byPattern(/earpiece|receiver|communication/i)) push(id);
  }
  push("");
  return ids;
}

/** Whether this WebView lets a page move an element's output between earpiece and speaker. */
export function supportsAudioOutputSwitch(): boolean {
  return (
    typeof HTMLAudioElement !== "undefined" && "setSinkId" in HTMLAudioElement.prototype
  );
}

export interface RouteCallAudioDeps {
  /** Enumerate output devices (labels need an active mic permission). */
  enumerate?: () => Promise<AudioOutputDevice[]>;
  /** Chromium's OS output picker, last resort when no candidate applies. */
  selectOutput?: () => Promise<{ deviceId: string }>;
}

/**
 * Routes `el` to the earpiece (`speakerOn` false) or loudspeaker (`true`). Walks the
 * candidate list until one applies; falls back to the OS picker when every named sink
 * fails. Returns false only when nothing could switch, callers show the honest hint.
 */
export async function routeCallAudio(
  el: { setSinkId?: (deviceId: string) => Promise<void> } | null,
  speakerOn: boolean,
  deps: RouteCallAudioDeps = {},
): Promise<boolean> {
  if (!el?.setSinkId) return false;
  const devices = deps.enumerate ? await deps.enumerate().catch(() => []) : [];
  for (const id of audioOutputCandidates(devices, speakerOn)) {
    try {
      await el.setSinkId(id);
      return true;
    } catch {
      // Named sink missing on this platform, try the next candidate.
    }
  }
  if (deps.selectOutput) {
    try {
      const picked = await deps.selectOutput();
      await el.setSinkId(picked.deviceId);
      return true;
    } catch {
      // Picker dismissed or unsupported.
    }
  }
  return false;
}

/** Returns the element to the system default route, used when a call ends. */
export async function resetCallAudio(el: { setSinkId?: (deviceId: string) => Promise<void> } | null): Promise<void> {
  try {
    await el?.setSinkId?.("");
  } catch {
    // No sink support, nothing to reset.
  }
}
