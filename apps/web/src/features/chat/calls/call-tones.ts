"use client";

/**
 * Tiny ringtone/ringback as a looping WAV in a plain <audio> element, no Web Audio
 * AudioContext, because an open AudioContext forces the whole audio session into media
 * mode and pushes WebRTC call audio to the loudspeaker on Android WebView and iOS
 * WKWebView. Start it for an incoming call (ring) or while our outgoing call still rings
 * (ringback); always stop() it on accept/end/unmount so the OS audio session is released
 * back to the voice-communication path for the call itself.
 */

import { routeCallAudio } from "./call-audio-route";

export type CallTonePattern = "ring" | "ringback" | "busy";

const SAMPLE_RATE = 8_000;
const AMPLITUDE = Math.floor(32767 * 0.3);

/** One pulse spec: frequency in Hz, start offset and length in seconds. */
interface Pulse {
  freq: number;
  at: number;
  len: number;
}

function pulsesFor(pattern: CallTonePattern): { pulses: Pulse[]; periodSec: number } {
  if (pattern === "ring") {
    return {
      pulses: [
        { freq: 880, at: 0, len: 0.3 },
        { freq: 660, at: 0.35, len: 0.3 },
      ],
      periodSec: 2,
    };
  }
  if (pattern === "busy") {
    return { pulses: [{ freq: 480, at: 0, len: 0.32 }], periodSec: 1 };
  }
  return {
    pulses: [
      { freq: 440, at: 0, len: 0.3 },
      { freq: 440, at: 0.35, len: 0.3 },
    ],
    periodSec: 3,
  };
}

/** 5 ms ramp up, decay to silence at the pulse tail, matches the old Web Audio envelope. */
function envelope(t: number, len: number): number {
  const attack = 0.05;
  if (t < attack) return t / attack;
  const tail = 0.02;
  if (t > len - tail) return Math.max(0, (len - t) / tail);
  return 1;
}

/** Builds a mono 16-bit PCM WAV for the pattern and returns it as a data URI. */
export function toneWavDataUri(pattern: CallTonePattern): string {
  const { pulses, periodSec } = pulsesFor(pattern);
  const count = Math.round(periodSec * SAMPLE_RATE);
  const pcm = new Int16Array(count);
  for (const pulse of pulses) {
    const from = Math.round(pulse.at * SAMPLE_RATE);
    const len = Math.round(pulse.len * SAMPLE_RATE);
    for (let i = 0; i < len && from + i < count; i++) {
      const t = i / SAMPLE_RATE;
      const sample = Math.sin(2 * Math.PI * pulse.freq * t) * envelope(t, pulse.len) * AMPLITUDE;
      pcm[from + i] = Math.max(-32768, Math.min(32767, Math.round(sample)));
    }
  }

  const byteLen = 44 + count * 2;
  const buf = new ArrayBuffer(byteLen);
  const view = new DataView(buf);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, byteLen - 8, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, pcm[i], true);

  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

const uriCache = new Map<CallTonePattern, string>();
function cachedUri(pattern: CallTonePattern): string {
  let uri = uriCache.get(pattern);
  if (!uri) {
    uri = toneWavDataUri(pattern);
    uriCache.set(pattern, uri);
  }
  return uri;
}

export class CallTone {
  private el: HTMLAudioElement | null = null;

  constructor(
    private readonly pattern: CallTonePattern,
    private readonly createAudio: () => HTMLAudioElement = () => new Audio(),
  ) {}

  start(): void {
    if (this.el) return;
    const el = this.createAudio();
    this.el = el;
    el.src = cachedUri(this.pattern);
    el.loop = true;
    // Keep outgoing ringback/busy gentle so mobile loudspeaker fallback never blasts the room.
    el.volume = this.pattern === "ring" ? 0.7 : 0.22;
    (el as { playsInline?: boolean }).playsInline = true;
    if (this.pattern === "ringback" || this.pattern === "busy") {
      void routeCallAudio(el as unknown as { setSinkId?: (deviceId: string) => Promise<void> }, false);
    }
    void el.play().catch(() => undefined);
  }

  stop(): void {
    const el = this.el;
    this.el = null;
    if (!el) return;
    el.pause();
    el.removeAttribute("src");
    // load() with no src releases the OS media session instead of keeping it parked.
    el.load();
  }
}
