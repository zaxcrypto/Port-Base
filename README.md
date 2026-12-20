# Fazer

Send USDC to any X handle, Farcaster username, GitHub username, or Discord or Telegram user. If the recipient is already on Fazer, the money lands in their wallet at once. Otherwise it waits in an on-chain escrow until they prove they own the account by signing in with it, or goes back to the sender when the time the sender picked runs out (1 to 30 days, a week by default). On top of that core, Fazer is a full wallet experience without seed phrases - keys are held inside third-party wallet infrastructure (Coinbase CDP smart accounts on mainnet, Circle wallets on testnet) and every sensitive action is verified with a passkey, Payment PIN or password: swaps, tokenized stocks, yield vaults, cross-chain USDC bridging, end-to-end encrypted chat with in-chat payments, and a Chrome extension that embeds payments into x.com.

Live production deployment: https://fazer.pro

This README is written to be a complete handoff document for security auditors and new engineers: what the product does, how the money moves, what protects it, and exactly where in the code each guarantee is enforced.

## Table of contents

1. [Repo layout](#repo-layout)
2. [Networks: testnet and mainnet](#networks-testnet-and-mainnet)
3. [Feature inventory](#feature-inventory)
4. [How money moves](#how-money-moves)
5. [Security model](#security-model)
6. [Background workers and automation](#background-workers-and-automation)
7. [Contracts](#contracts)
8. [Secrets and configuration](#secrets-and-configuration)
9. [Testing and CI](#testing-and-ci)
10. [Audit guide: where to look](#audit-guide-where-to-look)
11. [Known limitations and pre-mainnet checklist](#known-limitations-and-pre-mainnet-checklist)
12. [Development setup](#development-setup)

## Repo layout

| Path | What it is |
| --- | --- |
| `apps/web` | Next.js 16 website and backend (API routes). Every user-facing function lives here. |
| `apps/extension` | Chrome MV3 extension: a Pay button on X profiles and a floating wallet orb on x.com that open the website's panel. No money logic, keys or tokens in the extension; it only frames web pages. |
| `contracts` | Foundry project: the escrow contracts, bridge and gasless routers, tests (unit, fuzz, invariant and red-team) and deploy scripts. |
| `docs` | Product spec (`PRD.md`), security model (`SECURITY.md`), design system, red-team reports, incident runbooks. |
| `infra/railway-cron` | A small external scheduler that hits the payment worker endpoint on a frequent cadence (the serverless platform's own cron is daily at best). |
| `vendor` | Vendored packages referenced by pnpm overrides. |

Fazer was called Dots Pay until October 2026. The code still says `dots` in package names (`@dots-pay/*`), environment variables (`DOTS_*`), cookies and test database names; renaming those would sign everyone out and break installed extensions for no gain.

## Networks: testnet and mainnet

Fazer runs two cryptographically isolated network modes, selected per user in settings (`apps/web/src/lib/network-mode.ts`):

| | Testnet mode | Mainnet mode |
| --- | --- | --- |
| Primary chain | Arc testnet (chain ID 5042002, gas paid in USDC) | Base mainnet (chain ID 8453) |
| Circle environment | `ARC-TESTNET` wallets and testnet chains (`BASE-SEPOLIA`, `ETH-SEPOLIA`, `SOL-DEVNET`, ...) | Production Circle wallets (`BASE`, `ARC`, `SOL`, ...) |
| Escrow | Single-asset USDC escrow on Arc testnet | `FazerMultiEscrow` on Base mainnet: USDC, B20 tokenized stocks, native ETH |
| Fees | 0 bps (fully sponsored) | 5 bps (0.05%) on sends and swaps |
| Status | Live beta | Live, in early rollout |

The isolation is strict and load-bearing: database rows, Circle clients, relayers, escrow contracts, RPCs and indexer cursors are all selected from the row's network mode, so a testnet failure or testnet event can never settle against mainnet state. The cron worker runs one independent pass per mode. `NEXT_PUBLIC_DEFAULT_NETWORK_MODE` decides the mode for users who never chose one; anything but the exact value `testnet` fails safe to mainnet.

### Deployed contracts (public, verifiable on-chain)

| Contract | Chain | Address |
| --- | --- | --- |
| `DotsPayEscrow` (current testnet) | Arc testnet | `0xec5b459d2b2D976E814C12c00155471E5B75CeC6` (deploy block 68150224) |
| `DotsPayEscrow` (previous testnet, still readable for old claims/refunds) | Arc testnet | `0x19ECFbC70BEd2800cF964062B7fA65Bc66cc23a3` |
| `FazerMultiEscrow` (mainnet) | Base mainnet | configured via `ESCROW_V2_LIVE_ADDRESS` at deploy time; verify against production env before auditing a live instance |

Testnet USDC on Arc uses the ERC-20 view at `0x3600000000000000000000000000000000000000` (Arc's native gas token is USDC with 18 decimals; the ERC-20 view is 6). Base mainnet USDC is `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`.

## Feature inventory

### Accounts and authentication

- **Sign-in:** Google OAuth or 6-digit email code (Resend). Sessions live in Postgres; the browser holds a signed httpOnly cookie (Better Auth).
- **Wallets:** each user gets a wallet per network mode, created on first sign-in: a Coinbase CDP smart account on Base for mainnet (`apps/web/src/lib/cdp.ts`), a Circle developer-controlled wallet on Arc testnet for testnet. Neither the user nor Fazer ever handles a raw private key: the provider signs every transaction server-side, gated by Fazer's own policy checks.
- **Passkeys** (WebAuthn) and a **password** act as approvals for risky actions: payments above the user's threshold, loosening settings, changing passkeys or the password itself (`apps/web/src/lib/approvals.ts`). The password is stored only as Better Auth's scrypt hash, never signs anyone in, and locks exponentially after 5 wrong guesses. A forgotten password is reset with a passkey, or with a recent Google sign-in plus a 24-hour delay that every page shows and the user can cancel.
- **2FA (TOTP):** enrolling locks out the riskier autonomous payment paths (pay-from-X-replies, Telegram bot payments) atomically, since a reply cannot answer a step-up prompt.
- **App lock:** an optional PIN/biometric gate in front of the wallet UI, verified server-side.

### Send, escrow, claim, refund (the core loop)

- Send USDC to a social handle or ID on **X, Farcaster, GitHub, Discord or Telegram**. Identity is always the platform's immutable numeric ID (X user ID, Farcaster FID, GitHub user ID, Discord/Telegram user ID), never the handle. Handles are only display hints.
- **Recipient on Fazer** (that account linked): funds land in their wallet at once.
- **Recipient not on Fazer:** funds lock in the escrow contract under `keccak256(platform ‖ uint64 id ‖ salt)`. The sender picks the refund window, 1 to 30 days, 7 by default; the contract enforces the range.
- **Claiming:** the recipient proves ownership of the account with that platform's OAuth (X OAuth 2.0 PKCE, Sign In with Farcaster, GitHub OAuth, Discord OAuth `identify`, Telegram Login Widget OIDC) and collects into a new Fazer wallet or any external address. Claims are abuse-limited: minimum account age (`CLAIM_MIN_X_ACCOUNT_AGE_DAYS`) and a per-day cap (`CLAIM_MAX_PER_DAY`). Telegram skips the age check because Telegram exposes no account age and its payments are always keyed to the immutable ID of the exact person the sender replied to.
- **Claim by reply:** if the sender opted in per-payment, the recipient can claim by replying to the payment post on X with a wallet address; a worker verifies the reply authorship through X's API.
- **Claim links:** the sender can share a link derived from `CLAIM_LINK_SECRET` that starts the claim flow.
- **Refunds:** when the window expires, anyone (the relayer does it automatically) can trigger the refund; the whole amount including the fee goes back to the sender. Refunds keep working while the escrow is paused. Per-payment refund timers are scheduled through QStash, with the cron sweep as fallback.
- **Gas:** Fazer sponsors gas for users (on Arc, gas is USDC; Circle Gas Station covers relayer operations).

### Pay from X replies

A user who switches it on (with an approval) can pay by replying `@<bot> 5` to a post: the reply pays the post's author 5 USDC. No Fazer session approves these, so the surface is deliberately narrow: capped at the user's approval threshold within the daily limit, one payment per post ID, edits/quotes/threads never pay, only typed mentions count, and it is off while 2FA is on. Full threat analysis in `docs/SECURITY.md` (`lib/reply-claims.ts`, `lib/x-bot.ts`).

### Swaps (Base mainnet)

- Token swaps on Base mainnet, routed through LI.FI/Jumper as primary aggregator with 0x as optional fallback (`lib/lifi.ts`, `lib/swap.ts`).
- Fazer's fee is 5 bps. Slippage defaults are pair-aware: 50 bps for stablecoin-leg pairs, 100 bps for stock-to-stock (two-hop) routes.
- Every swap carries Fazer's ERC-8021 builder code `bc_ypl0l017` as a calldata suffix (`lib/builder-code.ts`, verified byte-exact in tests).
- The swap API surface is hardened: token allowlists, quote pinning, paused-state gates, red-team tests (`lib/red-team-swap.test.ts`, `lib/swap-gate.ts`, `lib/swap-allowlist.ts`).

### Tokenized stocks (Base mainnet)

- B20-style tokenized equities on Base (for example MSFT, CRCL; `contractAddress` values in `lib/tokenized-stocks.ts`), priced through their issuer API with on-chain fallback.
- Stocks can be held, sent, swapped, and used as collateral in vaults.

### Yield vaults (Base mainnet)

- Morpho Blue vault discovery and positions on Base mainnet (`lib/morpho-base.ts`): USDC vaults plus markets accepting the tokenized stocks as collateral. Vault data comes from Morpho's GraphQL with on-chain multicall verification.

### Bridge (CCTP)

- Cross-chain USDC transfers through Circle's CCTP: burn on the source chain, attestation, mint on the destination (`lib/cctp.ts`, `lib/solana-cctp.ts`).
- Testnet chains: Arc, Base Sepolia, Arbitrum Sepolia, Optimism Sepolia, Avalanche Fuji, Polygon Amoy, Unichain Sepolia, Monad testnet, Solana devnet. Solana uses its own relayer keypair and ATAs.
- The minting side is automated by `lib/bridge-relay.ts` with sweeping and reconciliation workers (`lib/bridge-sweeper.ts`, `lib/bridge-reconcile.ts`); stuck transfers are repairable rather than lost.

### Gateway

- Circle Gateway integration (unified cross-chain USDC balance) in `lib/gateway.ts`. Deliberately gated: every chain config is testnet, and pointing it at mainnet requires the explicit `GATEWAY_MAINNET_ENABLED=true` opt-in; anything else fails closed (`assertGatewayTestnet`).

### Chat and calls

- End-to-end encrypted direct chat with in-chat payments (`apps/web/src/features/chat/`): E2EE keys are protected by a separate chat PIN wizard, messages expire and are pruned by the worker.
- Voice/video calls use Cloudflare TURN credentials issued per session.

### Notifications

- Web push (VAPID), an SSE realtime stream per user (with pg LISTEN/NOTIFY fan-out), dynamic-island style in-app toasts, and optional transactional emails (deposit received, payment sent, claim confirmed, refund receipts). Emails default off to protect the Resend free tier.

### Bots

- **X bot:** posts payment announcements and claim replies; its OAuth token can post but can never move money.
- **Discord bot:** `/pay` command in servers fills in the recipient's user ID and links to the send page; the interactions endpoint verifies Discord's Ed25519 signature before reading anything.
- **Telegram bot:** in a group, replying to someone's message with `/pay 10` produces a private send-page link for that user's ID. The webhook requires Telegram's secret token header, compared in constant time. The bots move no money: everything is confirmed on the site under the sender's own limits and approvals.

### Chrome extension (MV3)

- A Pay button on X profiles and a floating wallet orb on x.com. The orb opens a card framing the extension's `float.html`, which frames the site's `/panel`.
- The extension holds no keys, tokens or money logic; every sensitive surface is the website itself in an isolated frame.
- Because x.com or a malicious extension could cover or fake the frame, payments initiated inside another site's frame always require a passkey (never the password), and only count while IntersectionObserver v2 reports the frame in plain view (`use-in-plain-view.ts`). Only `/panel` may be framed by x.com (`frame-ancestors`), and `src/proxy.ts` refuses cross-site `/api` requests via Fetch Metadata since cookies are `SameSite=None` to reach the frame.

## How money moves

```
Sender (Fazer wallet, Circle signs server-side after policy checks)
  |
  |-- recipient linked/on Fazer --> direct transfer to their Circle wallet
  |
  |-- recipient not on Fazer ---> deposit into escrow under keccak256(platform | id | salt)
                                    |-- claim: platform OAuth proof -> server signs EIP-712 claim -> escrow releases
                                    |-- expiry (1-30 days): refund returns amount + fee to sender
```

Invariants enforced at multiple layers (route, service, database constraint, and contract):

- Money is integer base units everywhere. USDC has 6 decimals.
- Payments become final only when the matching event is indexed on-chain; the indexer can repair the database from the chain, never the reverse.
- The escrow recipient-key encoding is pinned by shared test vectors between `apps/web/src/lib/escrow.ts` and `contracts/test` so the web app and contract can never drift apart silently.
- The escrow's fee cap (`MAX_FEE_BPS` = 100) is enforced in the contract itself; a deposit with a higher fee is unpayable on-chain. Authorized calls (`payWithAuthorization`) get an extra flat gas-recovery allowance of 100,000 token base units (0.10 USDC at 6 decimals, since it is denominated in the token's own base units) on top of the 1% cap, still kept below the total amount paid.
- Daily spending limits and passkey thresholds are checked before Circle is ever asked to sign.

## Security model

The full document is `docs/SECURITY.md`; red-team reports are in `docs/red-team/` and `docs/RED_TEAM_PENTEST_2026.md`. The load-bearing rules:

- **Fail closed on configuration:** every secret and environment requirement is read lazily and throws when missing (`lib/env.ts`); there are no fallback secrets anywhere.
- **CSRF:** mutation routes are all under `/api`, and `src/proxy.ts` rejects cross-site requests by Fetch Metadata/Origin, because session cookies must be `SameSite=None` for the embedded frame.
- **Error hygiene:** API errors are `{ error: { code, message } }` with internal detail stripped; red-team tests verify SQL-flavoured errors never leak (`lib/red-team-dos.test.ts`). Logs redact secret-named fields and scrub key-shaped strings (`lib/log.ts`).
- **Tokens are stored hashed:** sessions, flow tokens and claim links exist in the database only as SHA-256 hashes.
- **Approval binding:** passkey assertions are bound to the exact action (recipient, amount, asset, chain, fee snapshot), single-use, and expire quickly; session cookies alone never authorize money movement.
- **Step-up in embedded contexts:** inside another site's frame only a passkey approves, so users never learn to type their password into a page x.com could overlay.
- **Bot/webhook verification:** Discord Ed25519 signatures, Telegram secret-token header, QStash `Upstash-Signature` verification on job routes, Circle webhook signature checks.
- **Database as a money-rule enforcer:** schema constraints make impossible states unrepresentable (see `src/db/schema.ts` and `src/db/schema.db.test.ts`).
- **Serverless cost and abuse hardening:** signed-out clients stop polling (auth latch), wallet/notification streams coalesce and back off, and route `maxDuration` caps are pinned by tests (`lib/invocation-guards.test.ts`).

## Background workers and automation

| Worker | Trigger | What it does |
| --- | --- | --- |
| `/api/cron/payments` | Bearer `CRON_SECRET`; designed to run every minute (external scheduler such as `infra/railway-cron`; serverless cron as a daily fallback) | Per network mode: payment submission/tracking, escrow event indexing, reconciliation against on-chain balances, relay of claims and **refunds**, X reply payments and reply-claims, claim replies, pruning of expired data, and alert dispatch |
| `/api/cron/gateway-sync` | Same auth | Gateway reconciliation sweep (testnet feature; not scheduled on the production Hobby plan, still triggerable externally) |
| `/api/cron/bridge-mint` | QStash-signed or bearer | CCTP mint finalization for bridged transfers |
| `/api/jobs/refund-payment` | QStash-signed only | Per-payment refund timer fires exactly when an escrow expires |
| `/api/health` | Public | Chain/DB liveness |

Alerts (stuck payments over 10 minutes, orphaned escrow deposits, escrow balance drift, hot-key balance thresholds) go to `ALERT_WEBHOOK_URL` (`lib/alerts.ts`).

## Contracts

Foundry project in `contracts/` (solc 0.8.30, EVM cancun):

| Contract | Role |
| --- | --- |
| `DotsPayEscrow.sol` | Original single-asset (USDC) escrow: deposits keyed by platform identity hash, EIP-712 signed claims, time-windowed refunds, pausable (refunds exempt), Ownable2Step |
| `FazerMultiEscrow.sol` | Multi-asset evolution for Base mainnet: USDC, B20 tokenized stocks, native ETH; per-asset held totals checked by reconciliation |
| `FazerBridgeRouter.sol` | Router coordinating CCTP bridge transfers |
| `FazerGaslessRouter.sol` | Gasless (EIP-3009) transfer routing |

Test suites per contract: unit, fuzz, invariant (`*Invariants.t.sol`) and adversarial red-team (`RedTeamEscrow.t.sol`, `RedTeamRouters.t.sol`). The escrow claim-key encoding shares test vectors with the web app.

## Secrets and configuration

Every secret is an environment variable documented in `apps/web/.env.example` (and `contracts/.env.example` for deploys). Nothing real is committed; `.env*` files are gitignored except the two placeholders. The full secret inventory, blast radius per secret, rotation procedures and the incident runbook are in `docs/SECURITY.md` (sections "Secrets", "Before mainnet", "Incident runbook").

Highlights of what lives server-side only: Circle API key + entity secret (sign every user transaction), the claim-signer private key (testnet; moves to a KMS before mainnet), relayer keys, OAuth client secrets, bot tokens, `BETTER_AUTH_SECRET`, `CLAIM_LINK_SECRET`, `CRON_SECRET`, QStash signing keys.

For local development without any real credentials, `FAZER_API_MOCKS=1` (legacy `DOTS_API_MOCKS=1` also works) serves fixture responses for the whole app.

## Testing and CI

- ~490 test files in `apps/web` (Vitest), including database-constraint tests against real Postgres, red-team suites for auth/CSRF/DoS/swaps/funds, and route-level invocation guards.
- Contracts: forge fmt/build/test with fuzz and invariant campaigns.
- Playwright end-to-end suite runs against `next dev` with API mocks.
- `.github/workflows/ci.yml` runs all three jobs (`contracts`, `apps`, `e2e`) on every push; no repository secrets required.
- The project-wide no-em-dash rule (`lib/no-em-dash.test.ts`) is enforced in CI, as is schema/migration drift.

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test && pnpm build
cd contracts && forge fmt --check && forge build && forge test
```

## Audit guide: where to look

| Area | Start here |
| --- | --- |
| Payment creation and policy checks | `apps/web/src/lib/payments.ts` (`createPayment`), `lib/outbound-spend.ts`, `lib/tracking.ts` |
| Escrow math and claim signing | `apps/web/src/lib/escrow.ts`, `lib/claims.ts`, `lib/hot-keys.ts`, `contracts/src/` |
| Approvals/step-up auth | `apps/web/src/lib/approvals.ts`, `lib/passkey.ts`, `lib/payment-pin.ts` |
| Network isolation | `apps/web/src/lib/network-mode.ts`, `lib/env.ts`, `lib/services.ts` |
| Indexer/reconciliation | `apps/web/src/lib/indexer.ts` |
| X reply payments | `apps/web/src/lib/reply-claims.ts`, `lib/x-bot.ts` |
| CSRF/framing defenses | `apps/web/src/proxy.ts`, `lib/fetch-metadata.ts`, `lib/use-in-plain-view.ts` |
| Swaps | `apps/web/src/lib/swap.ts`, `lib/lifi.ts`, `lib/swap-gate.ts`, `lib/builder-code.ts` |
| Bridge/CCTP | `apps/web/src/lib/cctp.ts`, `lib/bridge-relay.ts`, `lib/solana-cctp.ts` |
| Bots/webhooks | `apps/web/src/app/api/webhooks/` |
| DB money constraints | `apps/web/src/db/schema.ts`, `apps/web/src/db/schema.db.test.ts` |
| Red-team suites | `apps/web/src/lib/red-team-*.test.ts`, `contracts/test/RedTeam*.sol`, `docs/red-team/` |
| Threat model narrative | `docs/SECURITY.md` |

## Known limitations and pre-mainnet checklist

Honest list, current as of December 2026:

1. **Claim signer is a hot key on testnet.** Before mainnet it moves into AWS/GCP KMS; the escrow owner becomes a multisig behind a timelock, with a fast pause path (see `docs/SECURITY.md` "Before mainnet" and `docs/runbooks/mainnet-hot-key-custody.md`).
2. **Payment worker cadence.** The worker is designed for roughly once-a-minute triggering. Production currently relies on a daily serverless cron plus manual/external triggers; per-payment refund timers fire on time through QStash. An always-on scheduler (see `infra/railway-cron`) should be reinstated before mainnet launch.
3. **RPC capacity.** Mainnet indexing currently shares a free-tier Alchemy key, which rate-limits bursts; reconciliation and indexing need either retry/backoff hardening or a paid RPC tier before real mainnet volume.
4. **Testnet reconciliation asset mismatch.** The reconciliation sweep can query a token contract on a chain where it is not deployed (a `balanceOf` no-data error) when historical rows carry cross-chain asset addresses. Impact is limited to the monitoring sweep itself; refunds and settlement do not depend on it.
5. **X reply claim search is disabled** (`legacy_search_disabled`) because X pricing changed; claims by reply in the original thread still work through the mention stream.
6. **Wallet providers differ per network.** Testnet wallets are Circle developer-controlled wallets on Arc (`CIRCLE_API_KEY`, `CIRCLE_ENTITY_SECRET`, `CIRCLE_WALLET_SET_ID`). Mainnet wallets are Coinbase CDP smart accounts on Base (`CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET`, plus `CDP_PAYMASTER_URL` for sponsored gas): without the CDP credentials configured, mainnet-mode wallets cannot be created.
7. **External audit still outstanding** for the escrow contracts (Circle audit funding requested).

## Development setup

Prerequisites: Node 22+, pnpm 12 (`corepack enable`), Foundry.

```bash
git clone --recurse-submodules https://github.com/zaxcrypto/Port-Base.git
cd Port-Base
pnpm install
cp apps/web/.env.example apps/web/.env.local   # fill in, or use FAZER_API_MOCKS=1
createdb dots && pnpm db:migrate && pnpm db:seed
pnpm dev                                       # http://localhost:3000
```

Contracts: `cd contracts && forge build && forge test`. Extension: `cd apps/extension && node build.mjs` then load `dist/` unpacked from `chrome://extensions`.

Product spec: [docs/PRD.md](docs/PRD.md). Security model: [docs/SECURITY.md](docs/SECURITY.md). Design system: [docs/FAZER_DESIGN_SYSTEM.md](docs/FAZER_DESIGN_SYSTEM.md).
