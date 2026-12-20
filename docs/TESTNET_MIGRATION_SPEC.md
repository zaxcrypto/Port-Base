# Fazer Testnet Migration Specification (Devin IDE Handoff)

## Purpose & Handoff Rules

This document guides the remaining testnet integration work in Devin IDE after migrating the Fazer UI/UX baseline. The goal is to wire the remaining mock/simulated modules to real testnet contracts, backend APIs, and PostgreSQL persistence while preserving the exact existing UI/UX, design system, instant 0ms navigation skeletons, and security guarantees.

Read these companion documents before editing code:

- `AGENTS.md`: security invariants, money-safety rules, mobile scroll invariants, and verification commands.
- `docs/FAZER_DESIGN_SYSTEM.md`: visual system, Porcelain Light / Midnight Dark themes, glassmorphic navigation, drawers, and mobile viewport behavior.
- `docs/PRD.md`, `docs/ROADMAP.md`, `docs/SECURITY.md`: product scope, milestone layout, and threat model.

Strict handoff rules:

1. **Preserve UI/UX verbatim.** Keep existing layout geometry, component hierarchy, mobile full-bleed viewport rules (`h-full pb-0 xl:pb-10`, bottom clearance strictly on inner lists), drawers, themes, and instant 0ms skeleton transitions intact.
2. **Do not rewrite live testnet modules.** All modules listed in Section 2 are already wired to live testnets, Circle Developer-Controlled Wallets, PostgreSQL, and Better Auth.
3. **Never touch `.env` or secret values in source control.** All backend secrets are loaded lazily server-side and validated with Zod.
4. **Verify before finishing any PR:**
   - `pnpm install`
   - `pnpm typecheck && pnpm lint && pnpm test && pnpm build`
   - `cd contracts && forge fmt --check && forge build && forge test`

---

## 1. Architecture & Tech Stack

### 1.1 Monorepo & Tooling

- **Package manager:** `pnpm@12.3.4` (`Node >= 22`)
- **Workspaces (`package.json`):**
  - `apps/web` (`@fazer/web`): Next.js web app and REST/SSE backend API
  - `apps/extension`: Chrome extension (`dist/` / `release/`) that frames `apps/web/src/app/panel` inside x.com (never holds secrets or signing keys)
- **Smart contracts:** Foundry in `contracts/` (`solc 0.8.30`, EVM `cancun`)

### 1.2 Web Application Stack (`apps/web/package.json`)

- **Framework:** Next.js `16.4.6` (App Router, Turbopack, `cacheComponents: true`, `partialPrefetching: true` in `apps/web/next.config.ts`), React `19.3.0`, TypeScript `^5` (`strict: true`)
- **Styling & UI:** Tailwind CSS v4, Radix UI (`radix-ui`), `shadcn`, `motion` (`^14.0.0`), `lucide-react`, `sonner`, `@number-flow/react`, `next-themes`, `uqr`
- **Validation:** `zod` (`^4.6.7`)
- **Database & Migrations:** PostgreSQL (`pg` `8.23.1`) + Drizzle ORM `0.45.4` + Drizzle Kit `0.31.11` (`apps/web/src/db/schema.ts`, migrations `apps/web/drizzle/0000_init.sql` through `0031_realtime_e2ee_chat.sql`)
- **Authentication & Step-Up Security:** Better Auth `1.7.7`, `@better-auth/passkey` `1.7.7`, `@simplewebauthn/browser` `13.3.0`, `@simplewebauthn/server` `13.3.3` (Google OAuth + WebAuthn passkeys + Better Auth scrypt approval password; no email/password login)
- **Wallets, RPCs & Cross-Chain Libraries:**
  - `@circle-fin/developer-controlled-wallets` (`^10.8.1`): server-side unified EOA wallet creation and transaction/EIP-712 signing
  - `viem` (`^2.57.4`): EVM RPC transport (`fallback` + `http`), ERC-20 & escrow contract reads, EIP-712 typed-data signing, CCTP V2 & Gateway calls
  - `@circle-fin/bridge-kit` (`^1.17.2`) + `@circle-fin/adapter-viem-v2` (`^1.20.2`): Circle Bridge Kit helpers
  - `@solana/web3.js` (`^1.99.0`) + `@solana/spl-token` (`^0.4.15`): Solana Devnet USDC balance checks, ATA creation, CCTP V2 burns/mints, and Gateway execution
  - `@farcaster/auth-client` (`0.7.1`): Sign In with Farcaster relay verification

### 1.3 Client State Management & Real-Time Architecture

- **Root Providers (`apps/web/src/components/providers.tsx`):**
  1. `ThemeProvider` (`next-themes`, default `"light"` Porcelain, `"dark"` Midnight, `useForcedTheme`)
  2. `PersonalizationProvider` (`apps/web/src/lib/personalization.ts`)
  3. `BridgeProvider` (`apps/web/src/lib/bridge-context.tsx`)
  4. `VaultProvider` (`apps/web/src/features/vaults/vault-context.tsx`) - **currently mock/localStorage; target for replacement**
  5. `GatewayProvider` (`apps/web/src/features/gateway/gateway-context.tsx`)
  6. `ChatProvider` (`apps/web/src/features/chat/chat-context.tsx`)
  7. `SessionProvider` (`apps/web/src/components/session.tsx`)
  8. `TooltipProvider`, `TopProgressBar`, `DynamicIslandToastProvider`, `QuickSettingsProvider`
- **API Data Hook (`apps/web/src/lib/api/use-api.ts`):** Typed client fetch wrapper validated against Zod schemas in `apps/web/src/lib/api/contract.ts`.
- **Tab-Singleton Live Wallet Stream (`apps/web/src/lib/use-live-wallet.ts`):** Shares a single `EventSource("/api/wallet/stream")` SSE connection per browser tab across components and automatically closes/reopens on tab visibility changes. Emits `balance` and `multichain` events across all 9 testnets.
- **Zero-Knowledge Chat Keystore (`apps/web/src/lib/chat-keystore.ts`):** IndexedDB vault (`DB_VERSION = 2`) storing per-user P-256 ECDH private keys and pending encrypted message outbox metadata locally in the browser.
- **Instant 0ms Navigation Skeletons:**
  - `NavTransitionProvider` (`apps/web/src/components/app-nav.tsx`) + `MainRouteViewport` (`apps/web/src/components/app-shell.tsx`) + `apps/web/src/components/route-loading-skeleton.tsx`
  - Every primary route ships a `loading.tsx` matching its exact shell so navigation transitions happen at 0ms without blocking on server fetches or flashing stale/zero balances.

### 1.4 Folder Structure

```text
path/to/fazer
├── apps/
│   ├── extension/                     # Chrome extension framing /panel inside x.com
│   └── web/
│       ├── drizzle/                   # SQL migrations 0000_init.sql .. 0031_realtime_e2ee_chat.sql
│       ├── scripts/                   # migrate.mjs, seed.mjs, discord-commands.mjs, telegram-webhook.mjs
│       └── src/
│           ├── proxy.ts               # Fetch Metadata CSRF guard for /api/* + dev mock setup gate
│           ├── db/
│           │   ├── client.ts          # pg pool + Drizzle client
│           │   └── schema.ts          # All PostgreSQL tables and status enums
│           ├── app/
│           │   ├── activity/          # Payment history & loading.tsx
│           │   ├── admin/             # Bridge admin controls
│           │   ├── api/               # 76 live REST, cron, webhook, OAuth & SSE route handlers
│           │   ├── bridge/            # CCTP V2 cross-chain bridge & loading.tsx
│           │   ├── chat/              # Encrypted chat & loading.tsx
│           │   ├── claim/             # Social claim + [token] link claim + loading.tsx
│           │   ├── gateway/           # Circle Gateway unified USDC & loading.tsx
│           │   ├── instantclaim/      # Direct platform instant-claim + [platform]
│           │   ├── panel/             # Extension x.com iframe surface (enforces passkey-only step-up)
│           │   ├── profile/           # Fazer @username profile & loading.tsx
│           │   ├── receive/           # Wallet address / QR receive page
│           │   ├── send/              # Send wizard & loading.tsx
│           │   ├── settings/          # Security, spend limits, passkeys, personalization, delete-account
│           │   ├── setup/             # Onboarding flow (wallet creation, approval password, passkey)
│           │   ├── sign-in/           # Google OAuth sign-in
│           │   ├── terms/             # Terms page
│           │   ├── vaults/            # Morpho USDC Vaults page & loading.tsx (MOCK DATA TARGET)
│           │   └── wallet/            # Main wallet overview hero & tabs & loading.tsx
│           ├── components/            # Shared UI, drawers, navigation, activity, tokens/DeFi lists, skeletons
│           ├── features/
│           │   ├── chat/              # Live E2EE Chat module
│           │   ├── gateway/           # Live Circle Gateway module
│           │   └── vaults/            # Vaults UI + MOCK data/context (TARGET)
│           └── lib/                   # Server & shared domain logic, crypto, RPCs, Circle, escrow, tests
├── contracts/
│   ├── src/DotsPayEscrow.sol         # Solidity 0.8.30 escrow + direct pay contract
│   ├── script/Deploy.s.sol            # Foundry deployment script
│   ├── test/                          # Foundry tests (share vector tests with escrow.ts)
│   └── broadcast/                     # Deployment receipts (5042002 Arc Testnet)
└── docs/
    ├── FAZER_DESIGN_SYSTEM.md
    ├── TESTNET_MIGRATION_SPEC.md      # This file
    ├── PRD.md
    ├── ROADMAP.md
    └── SECURITY.md
```

---

## 2. Already Live on Testnet (DO NOT REWRITE)

These subsystems are wired to live testnets, Circle Developer-Controlled Wallets, PostgreSQL, or official sandbox APIs. Preserve them cleanly.

### 2.1 Multi-Chain Wallets & Live Balances (9 Testnets)

- **Supported Testnets:** Arc Testnet (`5042002`), Base Sepolia (`84532`), Arbitrum Sepolia (`421614`), OP Sepolia (`11155420`), Avalanche Fuji (`43113`), Polygon Amoy (`80002`), Unichain Sepolia (`1301`), Monad Testnet (`10143`), Solana Devnet.
- **Backend & Domain Logic:**
  - `apps/web/src/lib/circle.ts`: Circle Developer-Controlled Wallet creation, balance reads, transaction submission
  - `apps/web/src/lib/wallets.ts`: Per-user primary Arc wallet + multi-chain `chainWallets` provisioning (EVM + Solana Devnet)
  - `apps/web/src/lib/cctp.ts`: Multi-chain `viem` public clients (`rpcTransportFor`, `readChainBalances`), USDC token config
  - `apps/web/src/lib/solana-cctp.ts`: Solana Devnet `readSolanaBalances` via `@solana/web3.js` + `@solana/spl-token`
- **API Routes:**
  - `apps/web/src/app/api/wallet/route.ts`
  - `apps/web/src/app/api/wallet/stream/route.ts` (SSE real-time updates)
  - `apps/web/src/app/api/wallet/refresh/route.ts`
- **Client Hooks & UI:**
  - `apps/web/src/lib/use-live-wallet.ts`
  - `apps/web/src/app/wallet/wallet-overview.tsx`
  - `apps/web/src/components/wallet-tabs-section.tsx`
  - `apps/web/src/components/token-chain-list.tsx`
  - `apps/web/src/app/receive/page.tsx`, `apps/web/src/components/receive-drawer.tsx`

### 2.2 Send Flows (Social Escrow + Direct Fazer `@username` + External Crypto)

- **Capabilities:**
  - Pay social handles/IDs across X, Farcaster, GitHub, Discord, and Telegram via `DotsPayEscrow` on Arc Testnet (with optional social escrow password protection and configurable 1-30 day refund expiry).
  - Direct instant USDC transfers to Fazer `@username` profiles (`/api/send/fazer`).
  - Direct on-chain EVM crypto transfers (`/api/send/crypto`) with address validation (`/api/evm/validate`).
  - Per-user daily outbound spend limits (`0024_outbound_spend_limits.sql`) and step-up approval threshold enforcement (`passkey` or approval `password`, with passkey-only enforcement inside `/panel`).
- **Backend & Contracts:**
  - `contracts/src/DotsPayEscrow.sol`
  - `apps/web/src/lib/escrow.ts` (`escrowAbi`, `recipientKey`, `claimDomain`, `signClaim`)
  - `apps/web/src/lib/payments.ts`, `apps/web/src/lib/outbound-spend.ts`, `apps/web/src/lib/social-escrow-protection.ts`
- **API Routes:**
  - `apps/web/src/app/api/send/route.ts`
  - `apps/web/src/app/api/send/fazer/route.ts`
  - `apps/web/src/app/api/send/crypto/route.ts`
  - `apps/web/src/app/api/resolve/[platform]/route.ts`
  - `apps/web/src/app/api/evm/validate/route.ts`
- **UI & Hooks:**
  - `apps/web/src/app/send/page.tsx`, `apps/web/src/app/send/send-page-client.tsx`, `apps/web/src/app/send/send-wizard.tsx`
  - `apps/web/src/components/send-drawer.tsx`, `apps/web/src/components/spend-limit-alert.tsx`, `apps/web/src/lib/use-spend-settings.ts`, `apps/web/src/lib/use-evm-validate.ts`

### 2.3 Claim, InstantClaim, Cross-Chain Claim Bridge & Social Bots

- **Capabilities:**
  - EIP-712 backend claim signing (`CLAIM_SIGNER_PRIVATE_KEY`) + gas-sponsored relayer execution via Circle Gas Station (`RELAYER_WALLET_ID`).
  - Link-token claims (`/claim/[token]`), password-protected claim verification (`/api/claim/verify-password`), OAuth proof claims for X, GitHub, Discord, Telegram, Sign In with Farcaster, and verified X Bot reply claims (`@UseFazer`).
  - Cross-chain claim bridging via `apps/web/src/lib/claim-bridge.ts`.
  - Background settlement workers via cron endpoints.
- **Backend & Bots:**
  - `apps/web/src/lib/claims.ts`, `apps/web/src/lib/claim-sessions.ts`, `apps/web/src/lib/claim-errors.ts`, `apps/web/src/lib/claim-bridge.ts`, `apps/web/src/lib/relay.ts`
  - `apps/web/src/lib/reply-claims.ts`, `apps/web/src/lib/x-bot.ts`, `apps/web/src/lib/x-replies.ts`, `apps/web/src/lib/x-replies-deps.ts`
- **API & Webhook Routes:**
  - `apps/web/src/app/api/claim/*` (`route.ts`, `check/route.ts`, `linked/route.ts`, `link/[token]/route.ts`, `reset/route.ts`, `status/[id]/route.ts`, `verify-password/route.ts`)
  - `apps/web/src/app/api/oauth/[platform]/*` (`start`, `claim/start`, `callback`), `apps/web/src/app/api/x/callback/route.ts`
  - `apps/web/src/app/api/farcaster/*` (`claim/start`, `claim/status`, `link/start`, `link/status`)
  - `apps/web/src/app/api/accounts/[platform]/route.ts`
  - `apps/web/src/app/api/webhooks/*` (`circle`, `discord`, `telegram`)
  - `apps/web/src/app/api/cron/payments/route.ts`, `apps/web/src/app/api/cron/x-replies/route.ts`
- **UI:**
  - `apps/web/src/app/claim/*`, `apps/web/src/app/instantclaim/*`, `apps/web/src/components/claim-drawer.tsx`

### 2.4 Activity / Payment History

- **API Routes:** `apps/web/src/app/api/payments/route.ts`, `apps/web/src/app/api/payments/[id]/route.ts` (includes refunds)
- **UI:** `apps/web/src/app/activity/page.tsx`, `apps/web/src/components/activity.tsx`

### 2.5 CCTP V2 Cross-Chain Bridge (9 Testnets including Solana Devnet)

- **Capabilities:** Circle CCTP V2 `TokenMessengerV2.depositForBurn` on source chain, Circle Iris Sandbox attestation polling, `MessageTransmitterV2.receiveMessage` auto-mint (cron/relayer) or manual mint, live gas/fee quotes, per-chain policy rules, and fee sweeping.
- **Backend:** `apps/web/src/lib/cctp.ts`, `apps/web/src/lib/solana-cctp.ts`, `apps/web/src/lib/bridge-kit.ts`, `apps/web/src/lib/bridge-policy.ts`, `apps/web/src/lib/bridge-sweeper.ts`
- **API & Cron Routes:**
  - `apps/web/src/app/api/bridge/*` (`quote`, `burn`, `claim`, `history`, `history/check`, `history/mint`, `stream`)
  - `apps/web/src/app/api/admin/bridge/*` (`route.ts`, `retry/route.ts`)
  - `apps/web/src/app/api/cron/bridge-mint/route.ts`
- **UI & Context:**
  - `apps/web/src/lib/bridge-context.tsx`, `apps/web/src/components/cctp-bridge-view.tsx`, `apps/web/src/components/bridge-history-drawer.tsx`, `apps/web/src/app/bridge/page.tsx`

### 2.6 Circle Gateway (Unified USDC Balance, Deposit, Mint & History)

- **Capabilities:** Live Circle Gateway Testnet API (`POST /v1/balances`, `POST /v1/transfer`, `GET /v1/info`), multi-domain EVM + Solana `GatewayWallet` deposits, EIP-712 `BurnIntent` signatures via unified Circle EOA wallets, Direct Mint & Forwarding Service (`GatewayMinter`), live history, and sync cron.
- **Backend:** `apps/web/src/lib/gateway.ts`
- **API & Cron Routes:**
  - `apps/web/src/app/api/gateway/*` (`balance`, `deposit`, `deposit/quote`, `quote`, `mint`, `history`)
  - `apps/web/src/app/api/cron/gateway-sync/route.ts`
- **UI & Context:**
  - `apps/web/src/features/gateway/gateway-context.tsx`, `apps/web/src/features/gateway/gateway-view.tsx`, `apps/web/src/features/gateway/components/*` (`gateway-balance-card.tsx`, `gateway-claim-form.tsx`, `gateway-deposit-form.tsx`, `gateway-history-list.tsx`, `gateway-how-it-works.tsx`), `apps/web/src/app/gateway/page.tsx`

### 2.7 Real-Time Zero-Knowledge E2EE Chat & In-Chat USDC Payments

- **Capabilities:**
  - Client-only P-256 ECDH key agreement + HKDF-SHA-256 + AES-256-GCM message encryption (`apps/web/src/lib/chat-crypto.ts`) with IndexedDB keystore (`apps/web/src/lib/chat-keystore.ts`).
  - Silent auto-key provisioning so users can receive messages immediately, plus optional 600k PBKDF2 PIN cloud key backup wizard (`chat-e2ee-pin-wizard.tsx`).
  - Encrypted pending outbox queue (`pending` messages decrypt automatically once recipient activates keys).
  - Real-time PostgreSQL `LISTEN/NOTIFY` SSE stream (`/api/chat/stream` via `apps/web/src/lib/chat-events.ts`), typing indicators, read receipts, bookmarks, folders, blocking, and auto-delete settings.
  - Real in-chat USDC payments (`chat-pay-wizard.tsx` posting to `/api/send/fazer`).
- **Backend & Schema:**
  - `apps/web/drizzle/0031_realtime_e2ee_chat.sql` (`chat_user_keys`, `chat_key_backups`, `chat_conversations`, `chat_participants`, `chat_messages`, `chat_message_deletions`, `chat_bookmarks`, `chat_blocks`, `chat_settings`)
  - `apps/web/src/lib/chat-server.ts`, `apps/web/src/lib/chat-events.ts`, `apps/web/src/lib/chat-crypto.ts`, `apps/web/src/lib/chat-keystore.ts`
- **API Routes (11 routes):**
  - `apps/web/src/app/api/chat/keys/route.ts`, `apps/web/src/app/api/chat/keys/reset/route.ts`
  - `apps/web/src/app/api/chat/conversations/route.ts`, `apps/web/src/app/api/chat/conversations/[id]/messages/route.ts`, `apps/web/src/app/api/chat/conversations/[id]/messages/[messageId]/route.ts`, `apps/web/src/app/api/chat/conversations/[id]/state/route.ts`, `apps/web/src/app/api/chat/conversations/[id]/typing/route.ts`
  - `apps/web/src/app/api/chat/blocks/route.ts`, `apps/web/src/app/api/chat/blocks/[userId]/route.ts`
  - `apps/web/src/app/api/chat/settings/route.ts`, `apps/web/src/app/api/chat/settings/lock-pin/route.ts`
  - `apps/web/src/app/api/chat/stream/route.ts`
- **UI & Context:**
  - `apps/web/src/features/chat/*` (`chat-context.tsx`, `chat-page-view.tsx`, `chat-e2ee-pin-wizard.tsx`, `chat-pay-wizard.tsx`, `chat-settings-wizard.tsx`, `chat-contact-profile-drawer.tsx`, `chat-conversation-drawer.tsx`, `new-chat-wizard.tsx`, `components/*`), `apps/web/src/app/chat/page.tsx`

### 2.8 Auth, Profiles, Step-Up Security, Settings & Account Deletion

- **Backend & Auth:** `apps/web/src/lib/auth.ts`, `apps/web/src/lib/approvals.ts`, `apps/web/src/lib/step-up.ts`, `apps/web/src/lib/profiles.ts`, `apps/web/src/lib/settings.ts`, `apps/web/src/lib/account-balance-check.ts`, `apps/web/src/proxy.ts`
- **API Routes:** `/api/auth/[...all]`, `/api/me`, `/api/profile`, `/api/users/search`, `/api/users/[username]`, `/api/settings`, `/api/approvals`, `/api/password`, `/api/password/reset`, `/api/passkey/grant`, `/api/passkey/step-up`, `/api/account`, `/api/account/delete-check`, `/api/health`
- **UI:** `apps/web/src/app/settings/*`, `apps/web/src/app/profile/page.tsx`, `apps/web/src/app/setup/*`, `apps/web/src/app/sign-in/*`, `apps/web/src/app/panel/*`

### 2.9 Instant 0ms Navigation Skeletons

- `apps/web/src/components/route-loading-skeleton.tsx`
- `apps/web/src/components/app-nav.tsx`, `apps/web/src/components/app-shell.tsx`
- Route loading boundaries (`loading.tsx`): `activity`, `bridge`, `chat`, `claim`, `gateway`, `profile`, `send`, `settings`, `vaults`, `wallet`

---

## 3. Remaining Dummy / Mock Modules (Target Scope for Devin IDE)

All remaining simulated or hardcoded UI data lives cleanly inside the modules below. Wire these to live testnets and Postgres without altering visual styling or component contracts.

### 3.1 Vaults & DeFi Positions (Priority 1: 100% Mock / `localStorage`)

- **Exact Mock Files:**
  - `apps/web/src/features/vaults/mock-data.ts`:
    - `MOCK_VAULTS`: 10 Arc Morpho vault definitions (`galaxy-usdc`, `keyrock-prime-usdc`, `steakhouse-prime-usdc`, `gauntlet-usdc-balanced`, `gauntlet-usdc-prime`, `bitwise-premium-rwa-usdc`, `steakhouse-high-yield-usdc`, `dialectic-rwa-usdc`, `pangolins-usdc`, `flowmark-usdc-turbo`) with curated Arc Morpho addresses in `morphoUrl` (e.g., `0x8E357432CC12ff425c36432F312968aEb16112AF`, `0x5bEfAb92a5A3D60F578Cb51EEb4e4FD50a1e3123`, `0xbeef0016cb2Fd5C352ea7CA08a9f54739DFa7298`, `0x10AF7238C6355Aa8dDB5eD60E2e9b55a72827B51`, `0xdECcd53BE5453215821184824B519E04C7e00bC7`, `0x7610094B846657dCF166D59e42973db52c7015F9`, `0xbeeff419ECc98763045E0A26490b62aDfb9103C1`, `0x6bdfE1165D5165808d02dE05969c9a19e9b7cf30`, `0x9503d4Eccee1046610eC1467F58b6Bc23fce157e`, `0xbd69Ce1B1027E932158aA96A873A91C41cB729f9`).
    - `INITIAL_USER_POSITIONS`, `INITIAL_CLAIMABLE_REWARDS`, `INITIAL_TRANSACTIONS`, `INITIAL_WALLET_BALANCE` (`5000.0`).
  - `apps/web/src/features/vaults/vault-context.tsx`:
    - Uses `localStorage` keys `fazer_demo_vault_positions`, `fazer_demo_vault_balance`, `fazer_demo_vault_rewards`, `fazer_demo_vault_transactions`.
    - Simulates `deposit()`, `withdraw()`, `claimReward()`, `claimAllRewards()` returning synthetic `DEMO-DEP-*`, `DEMO-WTH-*`, `DEMO-CLM-*` references.
- **Preserved UI Consumers:**
  - `apps/web/src/app/vaults/page.tsx`, `apps/web/src/features/vaults/vaults-view.tsx`, and `apps/web/src/features/vaults/components/*` (`earn-overview-hero.tsx`, `vaults-tabs-nav.tsx`, `vault-card.tsx`, `vault-filters-bar.tsx`, `my-positions-tab.tsx`, `claim-rewards-tab.tsx`, `vault-history-tab.tsx`, `vault-deposit-drawer.tsx`, `vault-withdraw-drawer.tsx`, `vault-details-drawer.tsx`).
  - `apps/web/src/components/defi-position-list.tsx` (rendered inside Wallet `DeFi` tab, Profile `DeFi` tab, and `PortfolioDrawer`).
- **Required Contracts, APIs & Flows:**
  1. **Contracts / On-chain:** Verify whether each cataloged Morpho MetaMorpho ERC-4626 vault exists on Arc Testnet (`5042002`) or deploy/configure testnet ERC-4626 USDC vaults (for testing if Morpho vaults are mainnet/other-chain only). Standard ERC-4626 calls via `viem`: `asset()`, `totalAssets()`, `totalSupply()`, `balanceOf(user)`, `convertToAssets(shares)`, `previewDeposit(assets)`, `previewRedeem(shares)`, `maxWithdraw(user)`, `deposit(assets, receiver)`, `redeem(shares, receiver, owner)`.
  2. **Backend Library (`apps/web/src/lib/vaults.ts`):**
     - Live on-chain reads (`viem` multicall / `readContract`) for vault TVL, liquidity, share price, user shares, and APY/indexer feed.
     - Circle Developer-Controlled Wallet execution (`executeContractCall` in `lib/circle.ts`): USDC `approve(vault, amountUnits)` followed by ERC-4626 `deposit` / `redeem` / `withdraw`, plus Merkl/distributor `claim` if reward contracts are active on testnet.
     - Enforce approval threshold (`lib/approvals.ts`) and daily outbound spend limits (`lib/outbound-spend.ts`) on deposits.
  3. **Database & API Routes:**
     - New Drizzle migration for `vault_positions`, `vault_transactions`, and reward claim history.
     - `GET /api/vaults` (catalog + live TVL/APY/liquidity), `GET /api/vaults/positions` (live user positions + transaction history + claimable rewards), `POST /api/vaults/deposit`, `POST /api/vaults/withdraw`, `POST /api/vaults/claim`.
  4. **Context Refactor (`vault-context.tsx`):**
     - Keep exported `VaultContextType` methods and types (`vaults`, `positions`, `claimableRewards`, `transactions`, `deposit`, `withdraw`, `claimReward`, `claimAllRewards`) compatible with existing drawers/cards, replace `INITIAL_WALLET_BALANCE` with live Arc USDC balance from `useLiveWallet()`, remove `localStorage` demo persistence, and surface skeleton/loading states while fetching.

### 3.2 Notifications Drawer & Unread Badge (Priority 2: Static Hardcoded Array)

- **Exact Mock Files:**
  - `apps/web/src/components/notifications-drawer.tsx`: `DEFAULT_NOTIFICATIONS` array (5 static mock entries in React `useState`, local-only `markAllRead()`).
  - `apps/web/src/app/wallet/wallet-overview.tsx` (line ~207): renders a static red unread dot `<span className="... bg-red-500" />` unconditionally on mobile.
- **Required APIs & Flows:**
  - Add a `notifications` table (plus read-state tracking) populated on key backend events (escrow deposit received, claim completed/expiring, Fazer transfer received, CCTP/Gateway mint completion, vault tx confirmed, passkey/password security events).
  - Create `GET /api/notifications` (returning items, unread count, cursor pagination) and `POST /api/notifications/read` (single notification ID or `all: true`).
  - Wire `NotificationsDrawer` and the unread dot in `wallet-overview.tsx` to live API state while keeping the drawer's `All / Payments / Security / System` chips and card animation unchanged.

### 3.3 Chat Audio Calls Transport (Priority 3: UI Trigger Without WebRTC Signaling)

- **Exact Gap:**
  - `apps/web/src/features/chat/chat-page-view.tsx`:
    - Header call button currently opens `ChatContactProfileDrawer` instead of starting an active voice call, and `onStartCall` in `ChatContactProfileDrawer` (line ~3036) only closes the drawer without signaling.
    - Settings/DB permissions (`chatSettings.callsEnabled`) are already stored in PostgreSQL and enforced via `/api/chat/settings`.
- **Required APIs & Flows:**
  - Add `POST /api/chat/call/signal` (validating peer permissions `callsEnabled` and block list `chat_blocks`) broadcasting WebRTC SDP offer/answer, ICE candidates, hangup, and decline events over the existing PostgreSQL `LISTEN/NOTIFY` SSE channel (`/api/chat/stream` via `lib/chat-events.ts`).
  - Add STUN/TURN ICE server config, WebRTC `RTCPeerConnection` hook, and an incoming/in-call audio drawer matching the Fazer glassmorphic UI.

### 3.4 Gateway Static Config Cleanup (Priority 4: Residual `mock-data.ts` Naming)

- **Exact File:**
  - `apps/web/src/features/gateway/mock-data.ts`: Gateway live flows already run against `/api/gateway/*` (`gateway-context.tsx`), but `GATEWAY_CHAINS` metadata still lives in `mock-data.ts` alongside stale comments/fields (`indexingTimeSeconds`, dummy `balance` defaults, and unused `FAZER_DEFAULT_WALLET`, `INITIAL_GATEWAY_BALANCE`, `INITIAL_GATEWAY_HISTORY` exports).
- **Required Cleanup:**
  - Rename `apps/web/src/features/gateway/mock-data.ts` to `apps/web/src/features/gateway/chains.ts`, drop unused demo constants (`FAZER_DEFAULT_WALLET`, `INITIAL_GATEWAY_BALANCE`, `INITIAL_GATEWAY_HISTORY`), and update imports in `gateway-context.tsx`, `gateway-deposit-form.tsx`, `gateway-claim-form.tsx`, `gateway-how-it-works.tsx`, and `gateway-view.tsx`.

### 3.5 PortfolioDrawer & UserProfileDrawer Multi-Chain Wiring (Priority 5: Minor Gaps)

- **Exact Files:**
  - `apps/web/src/components/portfolio-drawer.tsx`: Calls `useApi("/api/wallet", walletResponse)` directly instead of `useLiveWallet()`, so it omits `multiChainBalances` when rendering `<TokenChainList currentWalletBalance={balance} inDrawer={true} />`.
    - **Fix:** Switch to `useLiveWallet()` and pass `multiChainBalances` + `isMultiChainLoading` to `<TokenChainList />` (matching `wallet-tabs-section.tsx`).
  - `apps/web/src/app/wallet/wallet-overview.tsx` (lines ~325-336): Passes a hardcoded bio string (`"Building on Arc Testnet & Fazer Protocol"`) and only 4 chains (`arc`, `base`, `arbitrum`, `polygon`) to `UserProfileDrawer`.
    - **Fix:** Pass the user's real bio from `/api/profile` (or `/api/me`) and map all active chains from `multiChainBalances`.

### 3.6 Intentional Public Demos & Dev-Only Mock Harness (Keep as Intended)

- **Public Landing Previews:** `apps/web/src/app/send-demo.tsx` and `apps/web/src/app/extension-demo.tsx` render interactive previews for logged-out visitors on `/` and `/terms` / landing sections. Keep untouched.
- **Unreferenced Legacy Modal:** `apps/web/src/components/demo-feature-modal.tsx` has no active callers; verify before removing or leave unused.
- **Dev/Test Harness:** `apps/web/src/lib/api/mocks.ts` (and `mocks.test.ts`) only activates when `FAZER_API_MOCKS=1` (or legacy `DOTS_API_MOCKS=1`) in non-production environments and returns false in production. Keep for local/unit testing.

---

## 4. Environment & Contract Config

### 4.1 Required `.env` Variable Names (NO Secret Values)

#### Web App (`apps/web/.env.local`, reference `apps/web/.env.example`)

| Category | Environment Variable | Purpose / Notes |
| --- | --- | --- |
| **Database & Core** | `DATABASE_URL` | PostgreSQL connection string (`drizzle-kit` + `pg`) |
| | `BETTER_AUTH_SECRET` | Minimum 32-char secret (`openssl rand -base64 32`) |
| | `BETTER_AUTH_URL` | Public site origin (`https://...` outside local dev) |
| | `GOOGLE_CLIENT_ID` | Google OAuth Web client ID |
| | `GOOGLE_CLIENT_SECRET` | Google OAuth Web client secret |
| | `NODE_ENV` | `development`, `test`, or `production` |
| | `ADMIN_EMAILS`, `ADMIN_USER_IDS` | Comma-separated admin access allowlists (`/admin`, `/api/admin/bridge/*`) |
| **Circle Wallets & Relayer** | `CIRCLE_API_KEY` | Circle Developer Console API key (lazy Zod validated in `lib/env.ts`) |
| | `CIRCLE_ENTITY_SECRET` | Registered Circle entity secret hex |
| | `CIRCLE_WALLET_SET_ID` | Circle `ARC-TESTNET` wallet set UUID |
| | `RELAYER_WALLET_ID` | Fazer-owned Circle SCA wallet ID for Gas Station claim/refund relay |
| **Escrow & Claims** | `ESCROW_ADDRESS` | Active `DotsPayEscrow` address on Arc Testnet |
| | `ESCROW_DEPLOY_BLOCK` | Deployment block number for on-chain indexer start |
| | `ESCROW_PREVIOUS_ADDRESS` | Optional previous escrow contract kept claimable/refundable |
| | `CLAIM_SIGNER_PRIVATE_KEY` | 32-byte hex key signing EIP-712 claim messages (KMS on mainnet) |
| | `CLAIM_LINK_SECRET` | 32+ char secret deriving claim-link tokens |
| | `CLAIM_MIN_X_ACCOUNT_AGE_DAYS` | Anti-abuse account age floor (default `7`; applies to X & Farcaster) |
| | `CLAIM_MAX_PER_DAY` | Per-account daily claim limit (default `10`) |
| **Bridge & Gateway** | `BRIDGE_RELAYER_PRIVATE_KEY` | EVM relayer key (`0x` + 64 hex chars) for CCTP V2 / Gateway auto-minting |
| | `SOLANA_BRIDGE_RELAYER_PRIVATE_KEY` | Solana Devnet relayer keypair (base58 or JSON byte array) |
| | `FAZER_TREASURY_EVM_ADDRESS` | EVM treasury address receiving bridge platform/gas recovery fees |
| | `FAZER_TREASURY_SOLANA_ADDRESS` | Solana address receiving Solana bridge fees |
| | `GATEWAY_ENV` | Optional (`testnet` default; set `"mainnet"` to switch Gateway URLs/programs) |
| **Chain RPC Overrides** | `ARC_RPC_URL` | Arc Testnet RPC (required: viem default no longer resolves; e.g. `https://rpc.testnet.arc.io`) |
| | `BASE_SEPOLIA_RPC_URL` | Optional Base Sepolia RPC override |
| | `ARB_SEPOLIA_RPC_URL` | Optional Arbitrum Sepolia RPC override |
| | `OP_SEPOLIA_RPC_URL` | Optional OP Sepolia RPC override |
| | `AVAX_FUJI_RPC_URL` | Optional Avalanche Fuji RPC override |
| | `POLYGON_AMOY_RPC_URL` | Optional Polygon Amoy RPC override |
| | `UNICHAIN_SEPOLIA_RPC_URL` | Optional Unichain Sepolia RPC override |
| | `MONAD_TESTNET_RPC_URL` | Optional Monad Testnet RPC override |
| | `SOLANA_DEVNET_RPC_URL` | Solana Devnet RPC (defaults to `https://api.devnet.solana.com`) |
| | `ETH_MAINNET_RPC_URL` | Optional Ethereum Mainnet RPC (ENS / auxiliary reads if enabled) |
| | `FARCASTER_RELAY_URL` | Sign In with Farcaster relay (defaults to `https://relay.farcaster.xyz`) |
| | `FARCASTER_OPTIMISM_RPC_URL` | OP Mainnet RPC for Farcaster custody checks |
| **X (Twitter) OAuth & Bot** | `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REDIRECT_URI` | Confidential Web App OAuth 2.0 (`tweet.read`, `users.read`, `{site}/api/x/callback`) |
| | `X_BEARER_TOKEN` | App-only bearer token for handle/user ID resolution |
| | `X_BOT_USER_ID`, `X_BOT_USERNAME` | Numeric ID and handle of bot account (`@UseFazer`) |
| | `X_CONSUMER_KEY`, `X_CONSUMER_SECRET` | OAuth 1.0a consumer credentials for bot replies |
| | `X_BOT_ACCESS_TOKEN`, `X_BOT_ACCESS_TOKEN_SECRET` | Bot OAuth 1.0a access token & secret (`lib/x-bot.ts`) |
| | `ENABLE_LEGACY_X_SEARCH_CLAIMS` | Feature flag for legacy X search claim flow |
| **GitHub, Discord, Telegram** | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_TOKEN` | GitHub OAuth claim/link (`github_token` optional for 5k/hr rate limit) |
| | `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN` | Discord Ed25519 webhook + `identify` OAuth |
| | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_CLIENT_ID`, `TELEGRAM_CLIENT_SECRET` | Telegram `/pay` bot webhook + Login OIDC verification |
| **Cron, Alerts & Dev/Test** | `CRON_SECRET` | Bearer token guarding `/api/cron/*` endpoints |
| | `ALERT_WEBHOOK_URL` | Optional Slack/Discord webhook for stuck payment / escrow alerts |
| | `FAZER_API_MOCKS`, `FAZER_DEMO` | Dev-only flags (legacy `DOTS_API_MOCKS` / `DOTS_DEMO` still accepted; mocks disabled in prod) |
| | `TEST_DATABASE_URL`, `REQUIRE_DB_TESTS`, `RUN_LIVE_E2E` | Integration DB / Playwright test controls |

#### Foundry Contracts (`contracts/.env`, reference `contracts/.env.example`)

| Environment Variable | Purpose |
| --- | --- |
| `ARC_TESTNET_RPC_URL` | Foundry deploy/verify RPC (`https://rpc.testnet.arc.io`) |
| `ESCROW_OWNER` | Owner address (`Ownable2Step` EOA on testnet; timelock multisig on mainnet) |
| `CLAIM_SIGNER` | Public address matching `CLAIM_SIGNER_PRIVATE_KEY` |
| `TREASURY` | Fee recipient address (caps at `MAX_FEE_BPS = 100`, 1%) |
| `ESCROW_TOKEN` | Optional allowed token (defaults to Arc Testnet USDC `0x3600000000000000000000000000000000000000`) |

### 4.2 Testnet Chain IDs, CCTP Domains, USDC Addresses & RPCs

Defined in `apps/web/src/lib/cctp.ts` and `apps/web/src/lib/solana-cctp.ts`:

| Network | `CctpChainId` | Chain ID | CCTP Domain | Circle Blockchain ID | Native Gas | USDC Address / Mint | Default RPC / Env Override | Explorer TX Prefix |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Arc Testnet** | `arc` | `5042002` | `26` | `ARC-TESTNET` | `USDC` (min 20 gwei) | `0x3600000000000000000000000000000000000000` (ERC-20 view, 6 dec) | `ARC_RPC_URL` (`https://rpc.testnet.arc.io`) | `arcTestnet.blockExplorers.default.url + /tx/` |
| **Base Sepolia** | `base` | `84532` | `6` | `BASE-SEPOLIA` | `ETH` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | `viem` default + `BASE_SEPOLIA_RPC_URL` | `https://sepolia.basescan.org/tx/` |
| **Arbitrum Sepolia** | `arbitrum` | `421614` | `3` | `ARB-SEPOLIA` | `ETH` | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` | `viem` default + `ARB_SEPOLIA_RPC_URL` | `https://sepolia.arbiscan.io/tx/` |
| **OP Sepolia** | `optimism` | `11155420` | `2` | `OP-SEPOLIA` | `ETH` | `0x5fd84259d66Cd46123540766Be93DFE6D43130D7` | `viem` default + `OP_SEPOLIA_RPC_URL` | `https://sepolia-optimism.etherscan.io/tx/` |
| **Avalanche Fuji** | `avalanche` | `43113` | `1` | `AVAX-FUJI` | `AVAX` | `0x5425890298aed601595a70AB815c96711a31Bc65` | `viem` default + `AVAX_FUJI_RPC_URL` | `https://testnet.snowtrace.io/tx/` |
| **Polygon Amoy** | `polygon` | `80002` | `7` | `MATIC-AMOY` | `POL` | `0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582` | `viem` default + `POLYGON_AMOY_RPC_URL` | `https://amoy.polygonscan.com/tx/` |
| **Unichain Sepolia** | `unichain` | `1301` | `10` | `UNI-SEPOLIA` | `ETH` | `0x31d0220469e10c4E71834a79b1f276d740d3768F` | `https://sepolia.unichain.org` + `UNICHAIN_SEPOLIA_RPC_URL` | `https://sepolia.uniscan.xyz/tx/` |
| **Monad Testnet** | `monad` | `10143` | `15` | `MONAD-TESTNET` | `MON` | `0x534b2f3A21130d7a60830c2Df862319e593943A3` | `https://testnet-rpc.monad.xyz` + `MONAD_TESTNET_RPC_URL` | `https://testnet.monadexplorer.com/tx/` |
| **Solana Devnet** | `solana` | N/A (SVM) | `5` | `SOL-DEVNET` | `SOL` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` | `SOLANA_DEVNET_RPC_URL` (`https://api.devnet.solana.com`) | `https://explorer.solana.com/tx/<sig>?cluster=devnet` |

Note on Circle Gateway Testnet support (`GATEWAY_SUPPORTED_CHAIN_IDS` in `apps/web/src/lib/gateway.ts`): currently enabled on `arc`, `base`, `arbitrum`, `optimism`, `polygon`, `avalanche`, `unichain`, and `solana` (`supportsDirectMint: false, supportsForwarding: true` on Solana).

### 4.3 Deployed Contract Addresses & ABIs Currently in Codebase

#### A. `DotsPayEscrow` (`contracts/src/DotsPayEscrow.sol`, mirrored in `apps/web/src/lib/escrow.ts`)

- **Network:** Arc Testnet (`5042002`)
- **Active Shared Address (`.env.example` & `contracts/broadcast/Deploy.s.sol/5042002/run-latest.json`):** `0xec5b459d2b2D976E814C12c00155471E5B75CeC6` (deploy block `68150224`)
- **Previous Escrow Address (`ESCROW_PREVIOUS_ADDRESS`):** `0x19ECFbC70BEd2800cF964062B7fA65Bc66cc23a3`
- **Additional Broadcast Receipt (`contracts/broadcast/Deploy.s.sol/5042002/run-1794722420034.json`):** `0xb1819b4f99b9adad02ce29e67878e15c3c402a1a`
- **EIP-712 Domain:** `{ name: "DotsPayEscrow", version: "1", chainId: 5042002, verifyingContract: <escrow> }`
- **EIP-712 Primary Type:** `Claim(uint256 depositId,bytes32 recipient,address to,uint256 deadline)` (`CLAIM_TTL_SECONDS = 900`)
- **Escrow Recipient Key:** `keccak256(encodePacked(["string", "uint64", "bytes32"], [platform, uint64(accountId), salt]))` where `platform` is one of `"x"`, `"farcaster"`, `"github"`, `"discord"`, `"telegram"`. Test vectors in `apps/web/src/lib/escrow.ts` and `contracts/test` must stay synchronized.
- **Core ABI (`escrowAbi`):**

```ts
[
  "function pay(address token, address to, uint256 total, uint256 fee)",
  "function deposit(address token, uint256 total, uint256 fee, bytes32 recipient, uint256 refundDelay) returns (uint256 depositId)",
  "function claim(uint256 depositId, bytes32 recipient, address to, uint256 deadline, bytes signature)",
  "function refund(uint256 depositId)",
  "function getDeposit(uint256 depositId) view returns ((address sender, uint64 createdAt, uint8 status, address token, uint64 refundAt, uint256 amount, uint256 fee, bytes32 recipient))",
  "function claimDigest(uint256 depositId, bytes32 recipient, address to, uint256 deadline) view returns (bytes32)",
  "event Deposited(uint256 indexed depositId, address indexed sender, address indexed token, uint256 amount, uint256 fee, bytes32 recipient, uint256 refundAt)",
  "event Paid(address indexed sender, address indexed to, address indexed token, uint256 amount, uint256 fee)",
  "event Claimed(uint256 indexed depositId, address indexed to)",
  "event Refunded(uint256 indexed depositId, address indexed sender)"
]
```

#### B. Circle CCTP V2 Testnet Contracts (`apps/web/src/lib/cctp.ts`, `apps/web/src/lib/solana-cctp.ts`)

- **Iris Attestation Sandbox:** `https://iris-api-sandbox.circle.com`
- **EVM `TokenMessengerV2`:** `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA`
  - ABI: `function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)`
- **EVM `MessageTransmitterV2`:** `0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275`
  - ABI: `function receiveMessage(bytes message, bytes attestation) returns (bool success)`
- **Solana Devnet Programs:**
  - `SOLANA_MESSAGE_TRANSMITTER_V2`: `CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC`
  - `SOLANA_TOKEN_MESSENGER_MINTER_V2`: `CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe`

#### C. Circle Gateway Testnet Contracts (`apps/web/src/lib/gateway.ts`)

- **Gateway Testnet API:** `https://gateway-api-testnet.circle.com/v1` (mainnet toggle `GATEWAY_ENV=mainnet` switches to `https://gateway-api.circle.com/v1`)
- **EVM `GatewayWallet`:** `0x0077777d7EBA4688BDeF3E311b846F25870A19B9`
  - ABI: `deposit(address token, uint256 value)`, `depositFor(address token, address depositor, uint256 value)`, `availableBalance(address token, address depositor) view returns (uint256)`, `totalBalance(address token, address depositor) view returns (uint256)`, `withdrawingBalance(address token, address depositor) view returns (uint256)`
- **EVM `GatewayMinter`:** `0x0022222ABE238Cc2C7Bb1f21003F0a260052475B`
  - ABI: `gatewayMint(bytes attestationPayload, bytes signature)`
- **Solana Devnet `GatewayMinter` Program ID:** `GATEmKK2ECL1brEngQZWCgMWPbvrEYqsV6u29dAaHavr`
- **EIP-712 Domain:** `{ name: "GatewayWallet", version: "1" }` (`TransferSpec` + `BurnIntent` primary types defined in `GATEWAY_EIP712_TYPES`)

---

## 5. Non-Negotiable UI/UX & Security Invariants

1. **Integer USDC Units & Arc Gas Rules:** Always transact USDC in 6-decimal integer base units using Arc ERC-20 USDC (`0x3600000000000000000000000000000000000000`), never Arc's 18-decimal native gas balance view. Transactions on Arc Testnet (`5042002`) priced below 20 gwei are silently dropped.
2. **CSRF & Extension Boundary:** Session and claim cookies use `SameSite=None` for the `/panel` iframe on x.com. `apps/web/src/proxy.ts` enforces Fetch Metadata checks across all `/api/*` endpoints, so every state mutation must remain an `/api/*` route handler and `/panel` must always require a WebAuthn passkey approval (`onAnotherSite` check).
3. **API Error Shape & Next.js 16 Cache Components:** API errors return `{ error: { code, message } }` via `apps/web/src/lib/http.ts`. Components reading `searchParams` or `cookies` must sit inside `<Suspense>`.
4. **Full-Bleed Mobile Scroll Layout:** Mobile routes must stay `h-full pb-0 xl:pb-10` without nested `h-dvh`, outer scroll containers must use `pb-0 xl:pb-6`, and bottom clearance (`pb-28`/`pb-32`) belongs exclusively on the inner content list beneath `#mobile-bottom-fade`.
5. **0ms Navigation & Loading Skeletons:** Preserve instant client route transitions (`NavTransitionProvider` + `route-loading-skeleton.tsx`) and skeleton states when wiring new live endpoints (such as Vaults and Notifications) so views render skeletons during fetches rather than blocking navigation or flashing `0.00`.
