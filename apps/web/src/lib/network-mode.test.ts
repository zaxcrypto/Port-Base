import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultNetworkMode, networkModeFromHeaders, networkModeFromRequest, NETWORK_MODE_HEADER, parseNetworkMode } from "./network-mode";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("defaultNetworkMode", () => {
  it("is mainnet when the flag is unset", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "");
    expect(defaultNetworkMode()).toBe("mainnet");
    delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE;
    expect(defaultNetworkMode()).toBe("mainnet");
  });

  it("is testnet only for the exact lowercase value", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(defaultNetworkMode()).toBe("testnet");
  });

  it("fails safe to mainnet for malformed or mixed-case input", () => {
    for (const bad of ["Testnet", "TESTNET", " testnet", "testnet ", "1", "true", "mainnet", "yes"]) {
      vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", bad);
      expect(defaultNetworkMode()).toBe("mainnet");
    }
  });
});

describe("parseNetworkMode", () => {
  it("always honors exact testnet input regardless of the flag", () => {
    expect(parseNetworkMode("testnet")).toBe("testnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(parseNetworkMode("testnet")).toBe("testnet");
  });

  it("falls back to mainnet for missing or malformed input when the flag is unset", () => {
    delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE;
    expect(parseNetworkMode(undefined)).toBe("mainnet");
    expect(parseNetworkMode(null)).toBe("mainnet");
    expect(parseNetworkMode("")).toBe("mainnet");
    expect(parseNetworkMode("MAINNET")).toBe("mainnet");
    expect(parseNetworkMode("Testnet")).toBe("mainnet");
    expect(parseNetworkMode(0)).toBe("mainnet");
  });

  it("falls back to the configured default when the flag opts into testnet", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(parseNetworkMode(undefined)).toBe("testnet");
    expect(parseNetworkMode(null)).toBe("testnet");
    expect(parseNetworkMode("mainnet")).toBe("mainnet");
    expect(parseNetworkMode("garbage")).toBe("testnet");
  });

  it("explicit mainnet input stays mainnet even under a testnet default", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(parseNetworkMode("mainnet")).toBe("mainnet");
  });
});

describe("request and header derivation", () => {
  it("uses the exact header value when present", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(networkModeFromHeaders(new Headers({ [NETWORK_MODE_HEADER]: "mainnet" }))).toBe("mainnet");
    expect(networkModeFromHeaders(new Headers({ [NETWORK_MODE_HEADER]: "testnet" }))).toBe("testnet");
  });

  it("missing headers mean the configured default, not a hardcoded mode", () => {
    expect(networkModeFromHeaders(new Headers())).toBe("mainnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(networkModeFromHeaders(new Headers())).toBe("testnet");
  });

  it("reads the SSE query fallback and fails over to the configured default", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(networkModeFromRequest(new Request("https://fazer.example/api/x?networkMode=mainnet"))).toBe("mainnet");
    expect(networkModeFromRequest(new Request("https://fazer.example/api/x?networkMode=testnet"))).toBe("testnet");
    expect(networkModeFromRequest(new Request("https://fazer.example/api/x"))).toBe("testnet");
  });
});
