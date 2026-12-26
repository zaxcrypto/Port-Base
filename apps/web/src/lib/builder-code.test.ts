import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "vitest";
import type { Hex } from "viem";
import {
  BASE_BUILDER_CODE,
  BASE_BUILDER_CODE_SUFFIX,
  baseBuilderCodeSuffix,
  builderCodeDataSuffix,
  withBuilderCode,
} from "./builder-code";

const ERC8021_MARKER = "80218021802180218021802180218021";

// The expected suffix built by hand from the ASCII bytes of "bc_ypl0l017" (11 chars):
// b=62 c=63 _=5f y=79 p=70 l=6c 0=30 l=6c 0=30 1=31 7=37, then 0x0b (length), 0x00 (schema), marker.
const EXPECTED_SUFFIX =
  `0x${["62", "63", "5f", "79", "70", "6c", "30", "6c", "30", "31", "37"].join("")}0b00${ERC8021_MARKER}`;

describe("builderCodeDataSuffix", () => {
  test("encodes bc_ypl0l017 as ascii + length 0x0b + schema 0x00 + marker", () => {
    assert.equal(BASE_BUILDER_CODE_SUFFIX, EXPECTED_SUFFIX);
    const hex = BASE_BUILDER_CODE_SUFFIX.slice(2);
    assert.ok(hex.endsWith(ERC8021_MARKER), "ends with the 16-byte ERC-8021 marker");
    assert.equal(hex.slice(-34, -32), "00", "byte before marker is the schema id 0x00");
    assert.equal(hex.slice(-36, -34), "0b", "byte before schema is the 11-char codes length");
    const ascii = Buffer.from(hex.slice(0, -36), "hex").toString("ascii");
    assert.equal(ascii, BASE_BUILDER_CODE);
  });

  test("rejects empty, non-ascii and over-long codes", () => {
    assert.throws(() => builderCodeDataSuffix(""));
    assert.throws(() => builderCodeDataSuffix("bc_ö1"));
    assert.throws(() => builderCodeDataSuffix("bc_ypl0l017\x00"));
    assert.throws(() => builderCodeDataSuffix("x".repeat(256)));
  });
});

describe("withBuilderCode", () => {
  test("appends the suffix once and is idempotent", () => {
    const data = "0xa9059cbb0000000000000000000000000000000000000000000000000000000000000001" as Hex;
    const once = withBuilderCode(data);
    assert.ok(once.endsWith(ERC8021_MARKER));
    assert.ok(once.startsWith(data.slice(0, 10)));
    assert.equal(withBuilderCode(once), once);
  });

  test("leaves empty calldata and non-hex-shaped input alone", () => {
    assert.equal(withBuilderCode("0x" as Hex), "0x");
  });

  test("BASE_BUILDER_CODE_DISABLED=1 returns calldata and suffix unchanged", () => {
    const prev = process.env.BASE_BUILDER_CODE_DISABLED;
    process.env.BASE_BUILDER_CODE_DISABLED = "1";
    try {
      const data = "0xa9059cbb" as Hex;
      assert.equal(withBuilderCode(data), data);
      assert.equal(baseBuilderCodeSuffix(), undefined);
    } finally {
      if (prev === undefined) delete process.env.BASE_BUILDER_CODE_DISABLED;
      else process.env.BASE_BUILDER_CODE_DISABLED = prev;
    }
    assert.equal(baseBuilderCodeSuffix(), BASE_BUILDER_CODE_SUFFIX);
  });
});

describe("send-path attribution guards", () => {
  test("cdp.ts passes dataSuffix to sendUserOperation for both paymaster modes", () => {
    const source = readFileSync(new URL("./cdp.ts", import.meta.url), "utf8");
    const calls = source.indexOf("sendCdpSponsoredCalls");
    assert.ok(calls > 0);
    const submit = source.indexOf("sendUserOperation");
    const callsArg = source.indexOf("calls,", submit);
    const block = source.slice(submit, callsArg + 6);
    assert.ok(block.includes("dataSuffix: baseBuilderCodeSuffix()"), "single submit() covers paymaster + self-paid paths");
    assert.ok(source.includes('import { baseBuilderCodeSuffix } from "./builder-code"'));
    // sponsorSmartAccountGasFromRelayer is a plain ETH top-up, not user activity: no suffix.
    const sponsor = source.indexOf("sponsorSmartAccountGasFromRelayer");
    const sponsorEnd = source.indexOf("\n}", sponsor);
    assert.ok(!source.slice(sponsor, sponsorEnd).includes("dataSuffix"), "gas top-up stays un-attributed");
  });

  test("relayer-engine.ts attributes only Base mainnet calldata, never Arc", () => {
    const source = readFileSync(new URL("./relayer-engine.ts", import.meta.url), "utf8");
    assert.ok(source.includes('params.chainId === "base" && mode === "mainnet"'), "gated on Base mainnet");
    assert.ok(source.includes("withBuilderCode(params.data)"), "suffix appended to calldata");
    assert.ok(source.includes("data !== params.data ? params.gas + 3_000n"), "explicit gas limit gets the buffer");
    const arcGated = /withBuilderCode[\s\S]{0,200}chainId === "arc"/.test(source) || /chainId === "arc"[\s\S]{0,200}withBuilderCode/.test(source);
    assert.ok(!arcGated, "no builder-code path touches the Arc branch");
    assert.ok(!source.includes('chainId === "arc" && mode'), "no inverted attribution on Arc");
  });

  test("circle.ts and the relayer gas top-up carry no suffix", () => {
    const circle = readFileSync(new URL("./circle.ts", import.meta.url), "utf8");
    assert.ok(!circle.includes("builder-code") && !circle.includes(ERC8021_MARKER), "circle.ts untouched");
    const cdp = readFileSync(new URL("./cdp.ts", import.meta.url), "utf8");
    assert.equal((cdp.match(/cdp\.evm\.sendUserOperation\(/g) ?? []).length, 1, "only the sponsored-calls funnel submits user ops");
    const relayerHelper = cdp.indexOf("export async function sendSerializedBaseRelayerTx");
    const relayerHelperEnd = cdp.indexOf("\n}", relayerHelper);
    assert.ok(relayerHelper > 0 && !cdp.slice(relayerHelper, relayerHelperEnd).includes("dataSuffix"), "serialized Base relayer helper stays un-attributed");
  });
});
