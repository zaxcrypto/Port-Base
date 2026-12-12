# Runbook: Builder Code attribution (ERC-8021)

Fazer's Base Builder Code is `bc_ypl0l017` (public attribution id, Base Dashboard). Every Fazer-originated
**Base mainnet** transaction appends the ERC-8021 schema-0 data suffix built in
`apps/web/src/lib/builder-code.ts`: ascii(code) + 1-byte length + 0x00 + the 16-byte marker
`80218021802180218021802180218021`.

## Where it is applied

- `sendCdpSponsoredCalls` (`lib/cdp.ts`): `dataSuffix` on `cdp.evm.sendUserOperation`, in both the
  paymaster and self-paid submission paths. Covers swaps, vault actions, stock/ETH sends, Fazer sends.
- `executeEvmRelayerTx` (`lib/relayer-engine.ts`): calldata concat, only when
  `chainId === "base" && mode === "mainnet"`; explicit gas limits get a +3,000 buffer. Relayed escrow
  sends and CCTP/gateway mints on Base.
- Never on Arc testnet, Solana, plain ETH transfers (`data === "0x"`), `sponsorSmartAccountGasFromRelayer`
  top-ups, or legacy Circle flows.

## Verify

On Basescan, open a Fazer tx hash -> "Click to show more" -> input data: it must end with the suffix
`62635f79706c306c3031370b0080218021802180218021802180218021` (the tail spells `bc_ypl0l017` in ASCII).
Or paste the same suffix into the Check box on the Base Dashboard builder-codes page.

## Kill switch

`BASE_BUILDER_CODE_DISABLED=1` stops appending the suffix everywhere (checked lazily, fails open to
attributing). Remove the env var and redeploy to re-enable.
