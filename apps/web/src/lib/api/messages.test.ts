import { describe, expect, it } from "vitest";
import { addressUrl, txUrl } from "../explorer";
import { ApiError } from "./client";
import { errorMessage } from "./messages";

describe("errorMessage", () => {
  const fallback = "Try again in a moment.";

  it("shows the API's own message", () => {
    const error = new ApiError(503, "SERVICE_UNAVAILABLE", "Couldn't load your wallet right now.");
    expect(errorMessage(error, fallback)).toBe("Couldn't load your wallet right now.");
  });

  it("explains a request that never reached Fazer", () => {
    const error = new ApiError(0, "INTERNAL", "Could not reach Fazer. Check your connection and try again.");
    expect(errorMessage(error, fallback)).toBe("Could not reach Fazer. Check your connection and try again.");
  });

  it("hides unexpected failures behind the fallback", () => {
    expect(errorMessage(new ApiError(500, "INTERNAL", "Request failed with HTTP 500"), fallback)).toBe(fallback);
    expect(errorMessage(new Error("boom"), fallback)).toBe(fallback);
  });
});

describe("explorer links", () => {
  it("point at Basescan for mainnet default and ArcScan for explicit testnet", () => {
    expect(addressUrl("0x1111111111111111111111111111111111111111")).toBe(
      "https://basescan.org/address/0x1111111111111111111111111111111111111111",
    );
    expect(txUrl(`0x${"ab".repeat(32)}`)).toBe(`https://basescan.org/tx/0x${"ab".repeat(32)}`);
    expect(addressUrl("0x1111111111111111111111111111111111111111", "testnet")).toBe(
      "https://testnet.arcscan.app/address/0x1111111111111111111111111111111111111111",
    );
    expect(txUrl(`0x${"ab".repeat(32)}`, "arc", "testnet")).toBe(`https://testnet.arcscan.app/tx/0x${"ab".repeat(32)}`);
  });
});
