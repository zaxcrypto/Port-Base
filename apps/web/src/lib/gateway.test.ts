import { describe, expect, it } from "vitest";
import { assertGatewayTestnet } from "./gateway";

describe("assertGatewayTestnet", () => {
  it("throws when GATEWAY_ENV points anywhere but testnet", () => {
    expect(() => assertGatewayTestnet({ GATEWAY_ENV: "mainnet" })).toThrow(
      "Circle Gateway mainnet is disabled until the mainnet migration",
    );
    expect(() => assertGatewayTestnet({ GATEWAY_ENV: "production" })).toThrow(
      "Circle Gateway mainnet is disabled until the mainnet migration",
    );
  });

  it("allows an unset or explicit testnet GATEWAY_ENV", () => {
    expect(() => assertGatewayTestnet({})).not.toThrow();
    expect(() => assertGatewayTestnet({ GATEWAY_ENV: "testnet" })).not.toThrow();
  });
});
