import { describe, expect, it } from "vitest";
import {
  audioOutputCandidates,
  resetCallAudio,
  routeCallAudio,
  supportsAudioOutputSwitch,
  type AudioOutputDevice,
} from "./call-audio-route";

const DEVICES: AudioOutputDevice[] = [
  { deviceId: "default", kind: "audiooutput", label: "Default" },
  { deviceId: "speaker", kind: "audiooutput", label: "Speakerphone" },
  { deviceId: "communications", kind: "audiooutput", label: "" },
  { deviceId: "mic-1", kind: "audioinput", label: "Mic" },
];

function fakeEl(applied: string[], fail = new Set<string>()) {
  return {
    setSinkId: async (id: string) => {
      if (fail.has(id)) throw new Error("NotFoundError");
      applied.push(id);
    },
  };
}

describe("audioOutputCandidates", () => {
  it("earpiece mode leads with the communications voice device, default last", () => {
    const ids = audioOutputCandidates(DEVICES, false);
    expect(ids[0]).toBe("communications");
    expect(ids[ids.length - 1]).toBe("");
  });

  it("speaker mode prefers a speaker-labelled sink, default last", () => {
    const ids = audioOutputCandidates(DEVICES, true);
    expect(ids[0]).toBe("speaker");
    expect(ids[ids.length - 1]).toBe("");
    expect(ids).not.toContain("communications");
  });

  it("with no enumerable devices still offers the pseudo ids and default", () => {
    expect(audioOutputCandidates([], false)).toEqual(["communications", ""]);
    expect(audioOutputCandidates([], true)).toEqual([""]);
  });
});

describe("routeCallAudio", () => {
  it("binds the earpiece sink when the element supports sinks", async () => {
    const applied: string[] = [];
    const ok = await routeCallAudio(fakeEl(applied), false, {
      enumerate: async () => DEVICES,
    });
    expect(ok).toBe(true);
    expect(applied).toEqual(["communications"]);
  });

  it("binds the speaker sink when toggled on", async () => {
    const applied: string[] = [];
    const ok = await routeCallAudio(fakeEl(applied), true, {
      enumerate: async () => DEVICES,
    });
    expect(ok).toBe(true);
    expect(applied).toEqual(["speaker"]);
  });

  it("skips a sink that rejects and lands on the next candidate", async () => {
    const applied: string[] = [];
    const ok = await routeCallAudio(fakeEl(applied, new Set(["communications"])), false, {
      enumerate: async () => DEVICES,
    });
    expect(ok).toBe(true);
    expect(applied).toEqual([""]);
  });

  it("falls back to the OS output picker when every named sink fails", async () => {
    const applied: string[] = [];
    const ok = await routeCallAudio(
      fakeEl(applied, new Set(["communications", ""])),
      false,
      {
        enumerate: async () => DEVICES,
        selectOutput: async () => ({ deviceId: "bt-earpiece" }),
      },
    );
    expect(ok).toBe(true);
    expect(applied).toEqual(["bt-earpiece"]);
  });

  it("returns false without setSinkId, the honest unsupported path", async () => {
    expect(await routeCallAudio({}, false, { enumerate: async () => DEVICES })).toBe(false);
    expect(await routeCallAudio(null, false, { enumerate: async () => DEVICES })).toBe(false);
  });

  it("returns false when sinks fail and the picker is dismissed", async () => {
    const ok = await routeCallAudio(fakeEl([], new Set(["communications", ""])), false, {
      enumerate: async () => DEVICES,
      selectOutput: async () => {
        throw new Error("dismissed");
      },
    });
    expect(ok).toBe(false);
  });
});

describe("resetCallAudio / supportsAudioOutputSwitch", () => {
  it("reset returns the element to the system default", async () => {
    const applied: string[] = [];
    await resetCallAudio(fakeEl(applied));
    expect(applied).toEqual([""]);
    await expect(resetCallAudio(null)).resolves.toBeUndefined();
  });

  it("support check is a plain boolean off HTMLAudioElement", () => {
    expect(typeof supportsAudioOutputSwitch()).toBe("boolean");
  });
});
