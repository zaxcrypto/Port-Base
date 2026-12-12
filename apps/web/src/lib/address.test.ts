import { describe, expect, it } from "vitest";
import { checkDestination, shortAddress } from "./address";

const GOOD = "0x52908400098527886E0F7030069857D2E4169EE7";

describe("checkDestination", () => {
  it("accepts a single valid address and returns it checksummed", () => {
    expect(checkDestination(GOOD)).toEqual({ ok: true, address: GOOD });
    expect(checkDestination(GOOD.toLowerCase())).toEqual({ ok: true, address: GOOD });
  });

  it("accepts the same address twice and returns it checksummed", () => {
    expect(checkDestination(GOOD, GOOD)).toEqual({ ok: true, address: GOOD });
    expect(checkDestination(GOOD.toLowerCase(), ` ${GOOD.toLowerCase()} `)).toEqual({ ok: true, address: GOOD });
  });

  it("catches a typo through the checksum", () => {
    const typo = "0x52908400098527886e0F7030069857D2E4169EE7";
    expect(checkDestination(typo, typo)).toMatchObject({ ok: false, error: expect.stringContaining("checksum") });
  });

  it("refuses mismatches, malformed input and the zero address", () => {
    expect(checkDestination(GOOD, "0x8617E340B3D01FA5F11F306F4090FD50E238070D")).toMatchObject({ error: "The two addresses don't match." });
    expect(checkDestination(GOOD, "")).toMatchObject({ error: "Enter the address again to confirm it." });
    expect(checkDestination("0x123", "0x123")).toMatchObject({ ok: false });
    const zero = "0x0000000000000000000000000000000000000000";
    expect(checkDestination(zero, zero)).toMatchObject({ error: expect.stringContaining("zero address") });
  });
});

describe("shortAddress", () => {
  it("keeps the start and the end", () => {
    expect(shortAddress(GOOD)).toBe("0x5290…9EE7");
  });
});
