import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "./settings";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("DEFAULT_SETTINGS.selectedNetworkMode", () => {
  it("is testnet when NEXT_PUBLIC_DEFAULT_NETWORK_MODE is unset or malformed", () => {
    // Testnet is the product default and the safe failure direction: a rowless user lands on
    // valueless coins unless the deployment explicitly opts into a mainnet default.
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "");
    expect(DEFAULT_SETTINGS.selectedNetworkMode).toBe("testnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "Mainnet");
    expect(DEFAULT_SETTINGS.selectedNetworkMode).toBe("testnet");
  });

  it("is mainnet only for the exact lowercase opt-in value", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "mainnet");
    expect(DEFAULT_SETTINGS.selectedNetworkMode).toBe("mainnet");
    // Spreading the defaults (what getSettings does for a rowless user) evaluates it lazily.
    expect({ ...DEFAULT_SETTINGS }.selectedNetworkMode).toBe("mainnet");
  });
});
