import { describe, expect, it } from "vitest";
import { deviceLabel } from "./device-label";

const CHROME_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const SAFARI_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";
const CHROME_ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const EDGE_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0";
const FIREFOX_LINUX =
  "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";

describe("deviceLabel", () => {
  it("labels common desktop browsers", () => {
    expect(deviceLabel(CHROME_WIN)).toEqual({ device: "Chrome on Windows", mobile: false });
    expect(deviceLabel(SAFARI_MAC)).toEqual({ device: "Safari on macOS", mobile: false });
    expect(deviceLabel(EDGE_WIN)).toEqual({ device: "Edge on Windows", mobile: false });
    expect(deviceLabel(FIREFOX_LINUX)).toEqual({ device: "Firefox on Linux", mobile: false });
  });

  it("labels mobile devices", () => {
    expect(deviceLabel(SAFARI_IPHONE)).toEqual({ device: "Safari on iPhone", mobile: true });
    expect(deviceLabel(CHROME_ANDROID)).toEqual({ device: "Chrome on Android", mobile: true });
  });

  it("handles missing or unknown agents safely", () => {
    expect(deviceLabel(null)).toEqual({ device: "Unknown device", mobile: false });
    expect(deviceLabel(undefined)).toEqual({ device: "Unknown device", mobile: false });
    expect(deviceLabel("")).toEqual({ device: "Unknown device", mobile: false });
    expect(deviceLabel("curl/8.0").device).toBe("Unknown device");
  });
});
