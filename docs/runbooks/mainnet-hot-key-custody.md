# Runbook: mainnet hot key custody

Wave 3 hardening for the keys that can move money. Code shipped with this wave: `apps/web/src/lib/hot-keys.ts` (parser, claim signer provider seam, address pin, audit + alerts), extended secret scrubbing in `lib/log.ts`, and opt-in thresholds wired into the payments cron.

## 1. Inventory

| Secret / env var | Read by | Blast radius | Target custody |
| --- | --- | --- | --- |
| `ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY` | `claimSignerAccount()` in `lib/hot-keys.ts` (claim, claim/linked, claim/telegram routes, payments cron, telegram bot) | Sign any escrow claim | AWS/GCP KMS, via `registerClaimSignerProvider` |
| `RELAYER_PRIVATE_KEY` | `relayerAccount` (circle.ts), `sponsorSmartAccountGasFromRelayer` (cdp.ts), `relayerAddressFromEnv` (gas-preflight.ts) | Base relayer EOA: gas sponsorship | Keep balance tight; KMS candidate |
| `BRIDGE_RELAYER_MAINNET_PRIVATE_KEY` / `BRIDGE_RELAYER_LIVE_PRIVATE_KEY` | `getBridgeRelayerAccount` (cctp.ts) | CCTP bridge relayer on EVM chains | Keep balance tight; KMS candidate |
| `SOLANA_BRIDGE_RELAYER_MAINNET_PRIVATE_KEY` | `getSolanaBridgeRelayerKeypair` (solana-cctp.ts) | CCTP bridge relayer on Solana | Same |
| `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET` | `getCdpClient` (cdp.ts) | Coinbase CDP account: smart accounts, paymaster | CDP project scope; rotate on suspicion |
| `CIRCLE_LIVE_API_KEY`, `CIRCLE_LIVE_ENTITY_SECRET` | `getCircleEnvironmentConfig` (env.ts, circle.ts) | Circle developer-controlled wallets | Secrets manager |
| `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | `qstashReceiver` (qstash.ts) | Forge signed job deliveries | env only |
| `CDP_WEBHOOK_SECRET` | cdp webhook route | Forge deposit events | env only |
| `CRON_SECRET` | cron routes | Trigger worker passes | env only |
| `ALERT_WEBHOOK_URL` | sendAlerts (alerts.ts) | Post to the alert channel | env only |

`auditHotKeys()` in `hot-keys.ts` flags, without ever printing a value: shared keys across the claim signer, `RELAYER_PRIVATE_KEY` and the bridge relayer; mainnet/testnet claim-signer sharing; and `ALLOWED_EXTENSION_IDS` containing `*`.

## 2. Moving the claim signer to KMS/HSM

The seam is `registerClaimSignerProvider(provider)` in `lib/hot-keys.ts`: register a viem `LocalAccount` (built with `toAccount({ address, signTypedData, ... })`) at boot and no raw key needs to exist in env. `claimSignerAccount(mode)` then resolves via the provider, and the pin variables still apply:

- `ESCROW_LIVE_CLAIM_SIGNER_ADDRESS` (mainnet) / `ESCROW_TESTNET_CLAIM_SIGNER_ADDRESS` (testnet): if set, the derived account address must match case-insensitively or the process fails closed. **On mainnet an unset pin logs a warning once per process - set it.**

### AWS KMS

- Key: `ECC_SECG_P256K1`, `KeyUsage=SIGN_VERIFY`.
- Signing: `Sign` with `MessageType=DIGEST`, `SigningAlgorithm=ECDSA_SHA_256`; pass the EIP-712 digest computed locally (viem `hashTypedData`).
- Response is DER: decode to `r, s`, normalize `s` to low-s (`s > n/2 ? n - s : s`), recover `v` by trying `27/28` (`0/1`) against the known address.
- Wrap as `toAccount({ address, signTypedData: (msg) => kmsSign(hashTypedData(msg)) })` and call `registerClaimSignerProvider(...)`.

### GCP Cloud KMS (HSM)

- Key: `EC_SIGN_SECP256K1_SHA256` on an HSM protection level. `asymmetricSign` takes the digest; DER decode + low-s + v recovery exactly as above.

### Auth to the cloud

Use Vercel OIDC federation to assume an IAM role (no static cloud keys in env): AWS role trust policy on `oidc.vercel.aws/<team>`; GCP Workload Identity Federation for Vercel. Grant the role `kms:Sign` / `cloudkms.sign` on the ONE key only, and alert on any other caller.

### Rollout order

1. Provision the KMS key; derive its secp256k1 address.
2. Set `ESCROW_LIVE_CLAIM_SIGNER_ADDRESS` to the KMS address (pin first, so a miswired provider fails closed).
3. Escrow owner calls `setClaimSigner(<kms address>)` on the live escrow.
4. Deploy the provider build; register it at boot.
5. Verify one real claim signature settles on-chain.
6. Delete `ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY` from env.

### Rollback

Re-set the raw key env var and unregister the provider (or redeploy the previous build); the pin still guards either path. `setClaimSigner` back to the old address only if the signer itself changed.

## 3. Escrow ownership to a multisig

Both escrow contracts (`contracts/src/DotsPayEscrow.sol`, `contracts/src/FazerMultiEscrow.sol`) are `Ownable2Step` + `Pausable`. Owner-only functions that exist on both: `transferOwnership` + `acceptOwnership` (two-step), `pause`, `unpause`, `setClaimSigner`, `setTreasury`, `setRelayer`, `setTokenAllowed`. `refund` is permissionless and keeps working while paused; `pause` stops payments, deposits and claims only.

Plan: owner = a Safe multisig. Note `pause`/`unpause` are owner-only, so every pause costs a multisig proposal - the Safe threshold trades response speed against unilateral-action safety. A 2-of-3 with signers on separate machines is the usual compromise; a higher threshold slows incident response.

Pre-transfer checklist:

- Simulate the ownership transfer and a `setClaimSigner` on a fork first.
- Confirm Safe signers, threshold and that the Safe can call `acceptOwnership`.
- Run a pause drill: propose, execute `pause()`, verify refunds still work, `unpause()`.
- Verify `refund` remains callable by anyone during the pause.

**The legacy escrow `0x2dF9...7FF4` is NOT changed by this wave.** Moving its ownership to the multisig is a separate manual step that needs the user's sign-off.

## 4. Keeping relayer balances tight

Set both bounds so the cron alerts when the relayer drifts (hot-keys.ts `hotKeyAlerts`):

- `RELAYER_MIN_BALANCE_WEI` = expected gas per batch x batches per alert response time. Formula: `(gas per sponsored top-up) x (max batches before a human responds)`. Current top-up constant in code: `RELAYER_GAS_TOP_UP_WEI` = 0.00006 ETH per sponsored batch (cdp.ts).
- `RELAYER_MAX_BALANCE_WEI` = `RELAYER_MIN_BALANCE_WEI` x ~5-10: enough headroom that normal operation does not flap, small enough that a key leak loses little.
- Balance read: `getBaseMainnetClient()` (Base mainnet ETH), at most one RPC read per 5 minutes per instance; read failures are logged and skipped.

Top-up procedure: send ETH to the relayer EOA from the ops wallet when `relayer-balance-low` fires; sweep excess to the ops wallet when `relayer-balance-high` fires. Code-level reserves already enforced elsewhere: `MIN_RELAYER_LAMPORTS_TRANSFER`/`MIN_RELAYER_LAMPORTS_CCTP_BURN` (solana-cctp.ts) and `MIN_RELAYER_GAS_RESERVE_USD`/`MIN_RELAYER_TX_RUNWAY` (cctp.ts) - keep those consistent with the alert bounds.

## 5. Vercel setup

Mark as **Sensitive** (write-only - keep the source of truth in the password manager/KMS) and scope to **Production only**:

`ESCROW_LIVE_CLAIM_SIGNER_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, `BRIDGE_RELAYER_MAINNET_PRIVATE_KEY`, `SOLANA_BRIDGE_RELAYER_MAINNET_PRIVATE_KEY`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET`, `CIRCLE_LIVE_API_KEY`, `CIRCLE_LIVE_ENTITY_SECRET`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`, `CDP_WEBHOOK_SECRET`, `CRON_SECRET`, `ALERT_WEBHOOK_URL`.

New optional vars this wave (all opt-in; unset = unchanged behavior):

- `ESCROW_LIVE_CLAIM_SIGNER_ADDRESS`, `ESCROW_TESTNET_CLAIM_SIGNER_ADDRESS` - address pins (set mainnet's).
- `RELAYER_MIN_BALANCE_WEI`, `RELAYER_MAX_BALANCE_WEI` - bigint strings, wei.
- `CLAIM_VOLUME_ALERT_PER_HOUR` - integer; alerts when mainnet claims signed in the last hour exceed it.
- `CDP_WEBHOOK_ALLOW_UNTIMESTAMPED` - `1` keeps the legacy bare-hex CDP signature accepted in production.

Alerts: `ALERT_WEBHOOK_URL` (Slack/Discord webhook), delivered by `sendAlerts` with a 1/hour per-key dedupe persisted in the `alerts_sent` table (alerts.ts). The payments cron also emits `hot-key-separation`, `relayer-balance-low/-high`, `claim-volume`.

## 6. CDP notes

Verifiable from this repo only: CDP webhook signature format `t=<unix>,v0=<hmac>,h=<names>,v1=<hmac>` with a 5-minute window (cdp-webhook.ts); bare-hex legacy signatures are rejected in production unless `CDP_WEBHOOK_ALLOW_UNTIMESTAMPED=1`; exact replays inside the window are dropped per instance. Anything about CDP Portal or Circle console behavior (key rotation flow, IP allowlists, paymaster org settings): **verify in the portal**.

## 7. L-1 / L-5 operational notes

- **Rate limiter IP source** (`rate-limit.ts`): on Vercel `x-real-ip` is identical to `x-forwarded-for`, overwritten by Vercel with the true client IP - clients cannot spoof it (except Enterprise "Trusted Proxy"). If another proxy/CDN is ever put in front of Vercel, `x-real-ip` becomes THAT proxy's IP and every per-IP limit collapses to one bucket - revisit `CLIENT_IP_HEADER` before adding a front proxy. When Postgres is down the limiter falls back to a per-instance in-memory window and logs a warning at most once per 60s.
- **Extension allowlist** (`proxy.ts`): `ALLOWED_EXTENSION_IDS=*` works only outside production. In production `*` is ignored (warns once) and entries not matching Chrome's `[a-p]{32}` format are dropped (warns once).

## 8. Final manual-steps checklist

- [ ] Set `ESCROW_LIVE_CLAIM_SIGNER_ADDRESS` pin in Vercel (Production, Sensitive not required - it is an address).
- [ ] Set `RELAYER_MIN_BALANCE_WEI` / `RELAYER_MAX_BALANCE_WEI` / `CLAIM_VOLUME_ALERT_PER_HOUR` per section 4.
- [ ] Confirm `ALLOWED_EXTENSION_IDS` lists real IDs only (no `*`) for production.
- [ ] Provision KMS key -> pin -> `setClaimSigner` -> deploy provider -> verify one claim -> delete raw key (section 2).
- [ ] Escrow owner transfer to Safe per section 3 (fork simulation + pause drill first).
- [ ] Legacy escrow `0x2dF9...7FF4` ownership decision - separate step, needs user sign-off.
- [ ] Verify alerts post to `ALERT_WEBHOOK_URL` (trigger one deliberately in staging).
