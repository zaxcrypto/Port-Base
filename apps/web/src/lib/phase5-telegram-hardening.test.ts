import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { zeroAddress } from "viem";
import { cctpChainsForMode, cctpTokenMessengerForMode } from "./cctp";
import { USDC_ADDRESS } from "./chain";
import { gatewayWalletAddressForMode } from "./gateway";
import { validateClaimDestinationAddress } from "./telegram-bot";

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("Phase 5 Telegram external-claim destination hardening", () => {
  it("rejects zero, token, router, messenger, gateway, and escrow contract addresses", () => {
    const mode = "testnet";
    const cfg = cctpChainsForMode(mode).arc;
    const forbidden = [
      zeroAddress,
      USDC_ADDRESS,
      cfg.usdcAddress,
      cfg.gaslessRouter!,
      cctpTokenMessengerForMode(mode),
      gatewayWalletAddressForMode(mode),
    ];
    const originalEscrow = process.env.TESTNET_ESCROW_ADDRESS;
    process.env.TESTNET_ESCROW_ADDRESS = "0x1111111111111111111111111111111111111111";
    forbidden.push(process.env.TESTNET_ESCROW_ADDRESS);
    for (const address of forbidden) {
      const result = validateClaimDestinationAddress("arc", address, mode);
      expect(result.ok, address).toBe(false);
    }
    if (originalEscrow === undefined) delete process.env.TESTNET_ESCROW_ADDRESS;
    else process.env.TESTNET_ESCROW_ADDRESS = originalEscrow;
  });

  it("still accepts an ordinary externally owned wallet address", () => {
    expect(validateClaimDestinationAddress("arc", "0xe04c2ebe9d59ba2e6d0cb07d802fa9408429f56b", "testnet")).toEqual({
      ok: true,
      normalized: "0xE04c2ebe9d59Ba2E6D0cB07D802Fa9408429f56B",
    });
  });

  it("validates DM external claim addresses in the payment network mode", () => {
    const source = src("src/lib/telegram-bot.ts");
    expect(source).toContain("validateClaimDestinationAddress(chain, text, payment.networkMode)");
  });
});

describe("Phase 5 Telegram bot abuse boundaries", () => {
  it("rate limits group commands per group and per user before any reply", () => {
    const source = src("src/lib/telegram-bot.ts");
    const group = source.slice(source.indexOf("if (isGroup)"), source.indexOf("if (!isPrivate) return;"));
    expect(group).toContain("tg-group:${chatId}");
    expect(group).toContain("limit: 20");
    expect(group).toContain("tg-group-user:${groupUserId}");
    expect(group).toContain("limit: 10");
    expect(group.indexOf("tg-group:${chatId}")).toBeLessThan(group.indexOf("parsed.command"));
  });

  it("keeps bot send and pay commands as app links with no direct outbound debit path", () => {
    const source = src("src/lib/telegram-bot.ts");
    expect(source).toContain("SEND_IN_APP_MESSAGE");
    expect(source).not.toContain("createPayment(");
    expect(source).not.toContain("transferUsdcOnSolana");
    expect(source).not.toContain("executeGaslessRouterSend");
    expect(source).not.toContain("sendCryptoTransfer");
  });
});

describe("Phase 5 Telegram Mini App completion hardening", () => {
  it("rate limits tma completion by client IP before user or handoff database work", () => {
    const route = src("src/app/api/auth/tma/complete/route.ts");
    expect(route).toContain('import { clientIp, limitRequest } from "@/lib/rate-limit"');
    expect(route).toContain("tma-complete-ip:${clientIp(request.headers)}");
    expect(route.indexOf("tma-complete-ip")).toBeLessThan(route.indexOf("const user = await currentUser()"));
    expect(route.indexOf("tma-complete-ip")).toBeLessThan(route.indexOf("await bindHandoff"));
  });
});
