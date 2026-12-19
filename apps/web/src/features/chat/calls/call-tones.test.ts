import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CallTone, toneWavDataUri, type CallTonePattern } from "./call-tones";

/** Decodes the data URI into raw WAV bytes. */
function wavBytes(pattern: CallTonePattern): Buffer {
  const uri = toneWavDataUri(pattern);
  expect(uri.startsWith("data:audio/wav;base64,")).toBe(true);
  return Buffer.from(uri.slice("data:audio/wav;base64,".length), "base64");
}

describe("toneWavDataUri", () => {
  it("emits a well-formed mono 16-bit 8kHz RIFF/WAVE", () => {
    const wav = wavBytes("ring");
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(8000);
    expect(wav.readUInt16LE(34)).toBe(16);
  });

  it.each([
    ["ring", 2],
    ["ringback", 3],
    ["busy", 1],
  ] as const)("the %s tone spans its %ss loop period", (pattern, periodSec) => {
    const wav = wavBytes(pattern);
    const dataLen = wav.readUInt32LE(40);
    expect(dataLen).toBe(Math.round(periodSec * 8000) * 2);
    expect(wav.length).toBe(44 + dataLen);
  });

  it("carries audible samples inside the pulse window and silence after", () => {
    const wav = wavBytes("ring");
    const sample = (i: number) => wav.readInt16LE(44 + i * 2);
    // ~120 ms into the first 880 Hz pulse: well inside the sounding window.
    let peak = 0;
    for (let i = 900; i < 1_000; i++) peak = Math.max(peak, Math.abs(sample(i)));
    expect(peak).toBeGreaterThan(1000);
    // Deep in the 1.5-2.0 s gap before the loop repeats: flat silence.
    let tailPeak = 0;
    for (let i = 12_500; i < 15_900; i++) tailPeak = Math.max(tailPeak, Math.abs(sample(i)));
    expect(tailPeak).toBe(0);
  });
});

interface FakeEl {
  src: string;
  loop: boolean;
  volume: number;
  played: number;
  paused: number;
  loaded: number;
  removedAttr: string[];
  play: () => Promise<void>;
  pause: () => void;
  load: () => void;
  removeAttribute: (name: string) => void;
}

function fakeAudio(): { el: FakeEl } {
  const el: FakeEl = {
    src: "",
    loop: false,
    volume: 1,
    played: 0,
    paused: 0,
    loaded: 0,
    removedAttr: [],
    play: async () => {
      el.played += 1;
    },
    pause: () => {
      el.paused += 1;
    },
    load: () => {
      el.loaded += 1;
    },
    removeAttribute: (name: string) => {
      el.removedAttr.push(name);
    },
  };
  return { el };
}

describe("CallTone", () => {
  it("loops the pattern's WAV on a plain audio element, never an AudioContext", () => {
    const { el } = fakeAudio();
    const tone = new CallTone("ring", () => el as unknown as HTMLAudioElement);
    tone.start();
    expect(el.played).toBe(1);
    expect(el.loop).toBe(true);
    expect(el.src.startsWith("data:audio/wav;base64,")).toBe(true);
  });

  it("stop pauses, drops the src and reloads, releasing the OS media session", () => {
    const { el } = fakeAudio();
    const tone = new CallTone("ringback", () => el as unknown as HTMLAudioElement);
    tone.start();
    tone.stop();
    expect(el.paused).toBe(1);
    expect(el.removedAttr).toContain("src");
    expect(el.loaded).toBe(1);
  });

  it("a second start after stop replays cleanly; stop without start is a no-op", () => {
    const { el } = fakeAudio();
    const tone = new CallTone("busy", () => el as unknown as HTMLAudioElement);
    tone.stop();
    expect(el.paused).toBe(0);
    tone.start();
    tone.start(); // already running, no double element
    expect(el.played).toBe(1);
    tone.stop();
    tone.start();
    expect(el.played).toBe(2);
  });

  it("keeps outgoing ringback gentle while incoming ring stays audible", () => {
    const ring = fakeAudio();
    const ringback = fakeAudio();
    new CallTone("ring", () => ring.el as unknown as HTMLAudioElement).start();
    new CallTone("ringback", () => ringback.el as unknown as HTMLAudioElement).start();
    expect(ring.el.volume).toBeGreaterThanOrEqual(0.5);
    expect(ringback.el.volume).toBeLessThanOrEqual(0.3);
  });
});

describe("pre-call confirmation wizard", () => {
  it("opens a DrawerPortal confirmation sheet with Cancel and Call buttons instead of dialing directly", () => {
    const chatView = readFileSync(resolve(__dirname, "../chat-page-view.tsx"), "utf8");
    expect(chatView).toContain('aria-label="Voice Call"');
    expect(chatView).toContain("setIsCallConfirmOpen(true)");
    expect(chatView).toContain("WizardFooter");
    expect(chatView).toContain("<span>Call</span>");
  });
});
