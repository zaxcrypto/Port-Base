import { describe, expect, it } from "vitest";
import { resolveNotificationChainDetails } from "./notifications-drawer";

describe("resolveNotificationChainDetails", () => {
  it("resolves Base mainnet rows to Base instead of Base Sepolia", () => {
    expect(resolveNotificationChainDetails("base", "mainnet")?.name).toBe("Base");
    expect(resolveNotificationChainDetails("Base", "mainnet")?.name).toBe("Base");
  });

  it("resolves Base testnet rows to Base Sepolia", () => {
    expect(resolveNotificationChainDetails("base", "testnet")?.name).toBe("Base Sepolia");
  });

  it("still resolves explicit testnet labels even when viewing mainnet", () => {
    expect(resolveNotificationChainDetails("Base Sepolia", "mainnet")?.name).toBe("Base Sepolia");
  });

  it("returns null for empty or unknown values", () => {
    expect(resolveNotificationChainDetails(null, "mainnet")).toBeNull();
    expect(resolveNotificationChainDetails("", "mainnet")).toBeNull();
    expect(resolveNotificationChainDetails("nonexistent-chain", "mainnet")).toBeNull();
  });
});
