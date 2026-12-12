import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "./settings";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("DEFAULT_SETTINGS.selectedNetworkMode", () => {
  it("is mainnet when NEXT_PUBLIC_DEFAULT_NETWORK_MODE is unset or malformed", () => {
    expect(DEFAULT_SETTINGS.selectedNetworkMode).toBe("mainnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "Testnet");
    expect(DEFAULT_SETTINGS.selectedNetworkMode).toBe("mainnet");
  });

  it("follows the configured testnet default for users with no saved preference", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK_MODE", "testnet");
    expect(DEFAULT_SETTINGS.selectedNetworkMode).toBe("testnet");
    // Spreading the defaults (what getSettings does for a rowless user) evaluates it lazily.
    expect({ ...DEFAULT_SETTINGS }.selectedNetworkMode).toBe("testnet");
  });
});
