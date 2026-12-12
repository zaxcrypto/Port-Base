/**
 * Pure user-agent → device label parser ("Chrome on Windows").
 * Used by the session-list API; no server-only imports so tests and UI can share it.
 */

export interface DeviceInfo {
  device: string;
  mobile: boolean;
}

function browserName(ua: string): string {
  if (/Edg(e|A|iOS)?\//i.test(ua)) return "Edge";
  if (/OPR\/|Opera/i.test(ua)) return "Opera";
  if (/CriOS\//i.test(ua)) return "Chrome";
  if (/Chrome\//i.test(ua)) return "Chrome";
  if (/FxiOS\//i.test(ua)) return "Firefox";
  if (/Firefox\//i.test(ua)) return "Firefox";
  if (/Safari\//i.test(ua)) return "Safari";
  return "Browser";
}

function osName(ua: string): { os: string; mobile: boolean } {
  if (/iPhone/i.test(ua)) return { os: "iPhone", mobile: true };
  if (/iPad/i.test(ua)) return { os: "iPad", mobile: true };
  if (/Android/i.test(ua)) return { os: "Android", mobile: true };
  if (/Windows NT/i.test(ua)) return { os: "Windows", mobile: false };
  if (/Mac OS X|Macintosh/i.test(ua)) return { os: "macOS", mobile: false };
  if (/CrOS/i.test(ua)) return { os: "ChromeOS", mobile: false };
  if (/Linux/i.test(ua)) return { os: "Linux", mobile: false };
  return { os: "Unknown device", mobile: false };
}

export function deviceLabel(userAgent: string | null | undefined): DeviceInfo {
  const ua = (userAgent ?? "").trim();
  if (!ua) return { device: "Unknown device", mobile: false };
  const { os, mobile } = osName(ua);
  if (os === "Unknown device") return { device: browserName(ua) === "Browser" ? "Unknown device" : browserName(ua), mobile };
  return { device: `${browserName(ua)} on ${os}`, mobile };
}
