import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultNetworkMode, networkModeFromHeaders, networkModeFromRequest, NETWORK_MODE_HEADER, parseNetworkMode } from "./network-mode";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("defaultNetworkMode", () => {
  it("is testnet when the flag is unset, because testnet is the safe failure direction", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "");
    expect(defaultNetworkMode()).toBe("testnet");
    delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE;
    expect(defaultNetworkMode()).toBe("testnet");
  });

  it("is mainnet only for the exact lowercase opt-in value", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    expect(defaultNetworkMode()).toBe("mainnet");
  });

  it("falls back to testnet for malformed or mixed-case input", () => {
    for (const bad of ["Mainnet", "MAINNET", " mainnet", "mainnet ", "1", "true", "testnet", "yes"]) {
      vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", bad);
      expect(defaultNetworkMode()).toBe("testnet");
    }
  });
});

describe("parseNetworkMode", () => {
  it("always honors exact testnet input regardless of the flag", () => {
    expect(parseNetworkMode("testnet")).toBe("testnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    expect(parseNetworkMode("testnet")).toBe("testnet");
  });

  it("falls back to testnet for missing or malformed input when the flag is unset", () => {
    delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE;
    expect(parseNetworkMode(undefined)).toBe("testnet");
    expect(parseNetworkMode(null)).toBe("testnet");
    expect(parseNetworkMode("")).toBe("testnet");
    expect(parseNetworkMode("MAINNET")).toBe("testnet");
    expect(parseNetworkMode("Mainnet")).toBe("testnet");
    expect(parseNetworkMode(0)).toBe("testnet");
  });

  it("falls back to the configured default when the flag opts into mainnet", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    expect(parseNetworkMode(undefined)).toBe("mainnet");
    expect(parseNetworkMode(null)).toBe("mainnet");
    expect(parseNetworkMode("testnet")).toBe("testnet");
    expect(parseNetworkMode("garbage")).toBe("mainnet");
  });

  it("explicit mainnet input stays mainnet even under a testnet default", () => {
    expect(parseNetworkMode("mainnet")).toBe("mainnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    expect(parseNetworkMode("mainnet")).toBe("mainnet");
  });
});

describe("request and header derivation", () => {
  it("uses the exact header value when present", () => {
    expect(networkModeFromHeaders(new Headers({ [NETWORK_MODE_HEADER]: "mainnet" }))).toBe("mainnet");
    expect(networkModeFromHeaders(new Headers({ [NETWORK_MODE_HEADER]: "testnet" }))).toBe("testnet");
  });

  it("missing headers mean the configured default, not a hardcoded mode", () => {
    expect(networkModeFromHeaders(new Headers())).toBe("testnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    expect(networkModeFromHeaders(new Headers())).toBe("mainnet");
  });

  it("reads the SSE query fallback and fails over to the configured default", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    expect(networkModeFromRequest(new Request("https://fazer.example/api/x?networkMode=mainnet"))).toBe("mainnet");
    expect(networkModeFromRequest(new Request("https://fazer.example/api/x?networkMode=testnet"))).toBe("testnet");
    expect(networkModeFromRequest(new Request("https://fazer.example/api/x"))).toBe("mainnet");
  });
});
