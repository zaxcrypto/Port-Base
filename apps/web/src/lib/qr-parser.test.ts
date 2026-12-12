import { describe, expect, it } from "vitest";
import { parsePaymentQr } from "./qr-parser";

const VALID_EVM = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const VALID_SOLANA = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

describe("parsePaymentQr", () => {
  describe("Fazer links and handles", () => {
    it("parses Fazer /send?fazer=<username> pay link", () => {
      expect(parsePaymentQr("https://fazer.pro/send?fazer=zaxcrypto")).toEqual({
        kind: "fazer",
        username: "zaxcrypto",
        handle: "@zaxcrypto",
      });
    });

    it("parses Fazer /send?fazer=<username>&amount=25.50 pay link", () => {
      expect(
        parsePaymentQr("https://www.fazer.pro/send?fazer=@Zax_01&amount=25.50"),
      ).toEqual({
        kind: "fazer",
        username: "zax_01",
        handle: "@zax_01",
        amount: "25.50",
      });
    });

    it("parses Fazer profile links /@username and /u/username", () => {
      expect(parsePaymentQr("https://fazer.pro/@alice_pay")).toEqual({
        kind: "fazer",
        username: "alice_pay",
        handle: "@alice_pay",
      });
      expect(parsePaymentQr("https://fazer.pro/u/bob.sol")).toEqual({
        kind: "fazer",
        username: "bob.sol",
        handle: "@bob.sol",
      });
    });

    it("parses plain @username Fazer handle", () => {
      expect(parsePaymentQr("  @0xzaxcrypto  ")).toEqual({
        kind: "fazer",
        username: "0xzaxcrypto",
        handle: "@0xzaxcrypto",
      });
    });

    it("rejects reserved or malformed Fazer usernames", () => {
      expect(parsePaymentQr("@admin")).toBeNull();
      expect(parsePaymentQr("@ab")).toBeNull();
      expect(parsePaymentQr("@bad..name")).toBeNull();
      expect(parsePaymentQr("https://fazer.pro/send?fazer=admin")).toBeNull();
      expect(parsePaymentQr("https://fazer.pro/terms")).toBeNull();
    });
  });

  describe("EVM addresses and EIP-681 URIs", () => {
    it("parses valid plain EVM address and normalizes EIP-55 checksum", () => {
      expect(parsePaymentQr(VALID_EVM.toLowerCase())).toEqual({
        kind: "evm",
        address: VALID_EVM,
      });
    });

    it("rejects bad mixed-case checksum, zero address, and burn address", () => {
      expect(parsePaymentQr("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96044")).toBeNull();
      expect(parsePaymentQr("0x0000000000000000000000000000000000000000")).toBeNull();
      expect(parsePaymentQr("0x000000000000000000000000000000000000dEaD")).toBeNull();
    });

    it("parses EIP-681 ethereum:<address>@<chainId> URI", () => {
      expect(parsePaymentQr(`ethereum:${VALID_EVM}@5042002`)).toEqual({
        kind: "evm",
        address: VALID_EVM,
        chainId: "arc",
      });
      expect(parsePaymentQr(`ethereum:pay-${VALID_EVM}@84532?amount=12.5`)).toEqual({
        kind: "evm",
        address: VALID_EVM,
        chainId: "base",
        amount: "12.5",
      });
    });

    it("parses EIP-681 ERC-20 transfer URI", () => {
      const token = "0x3600000000000000000000000000000000000000";
      expect(
        parsePaymentQr(
          `ethereum:${token}@5042002/transfer?address=${VALID_EVM}&uint256=15000000`,
        ),
      ).toEqual({
        kind: "evm",
        address: VALID_EVM,
        chainId: "arc",
        amount: "15",
      });
    });
  });

  describe("Solana addresses and solana: URIs", () => {
    it("parses valid plain Solana address", () => {
      expect(parsePaymentQr(VALID_SOLANA)).toEqual({
        kind: "solana",
        address: VALID_SOLANA,
      });
    });

    it("parses solana:<address>?amount=... URI", () => {
      expect(parsePaymentQr(`solana:${VALID_SOLANA}?amount=42.25`)).toEqual({
        kind: "solana",
        address: VALID_SOLANA,
        amount: "42.25",
      });
    });

    it("rejects Solana system program (all zeros) and invalid base58", () => {
      expect(parsePaymentQr("11111111111111111111111111111111")).toBeNull();
      expect(parsePaymentQr("solana:not-a-valid-solana-address")).toBeNull();
    });
  });

  describe("strict security allowlist (anti-phishing)", () => {
    it("rejects arbitrary external URLs and lookalike domains", () => {
      expect(parsePaymentQr("https://evil.com/send?fazer=zax")).toBeNull();
      expect(parsePaymentQr("https://fazer.pro.evil.com/send?fazer=zax")).toBeNull();
      expect(parsePaymentQr("http://fazer.pro/send?fazer=zax")).toBeNull();
      expect(parsePaymentQr("https://phishing.xyz")).toBeNull();
    });

    it("rejects javascript:, data:, file:, and garbage payloads", () => {
      expect(parsePaymentQr("javascript:alert(1)")).toBeNull();
      expect(parsePaymentQr("JAVASCRIPT:alert(document.cookie)")).toBeNull();
      expect(parsePaymentQr("data:text/html,<script>alert(1)</script>")).toBeNull();
      expect(parsePaymentQr("")).toBeNull();
      expect(parsePaymentQr("   ")).toBeNull();
      expect(parsePaymentQr("hello world")).toBeNull();
      expect(parsePaymentQr("WIFI:T:WPA;S:MyNet;P:secret;;")).toBeNull();
      expect(parsePaymentQr("justaword")).toBeNull();
    });
  });
});
