# GitHub Copilot Instructions for Fazer (Port-Base)

Follow `AGENTS.md` and `docs/FAZER_DESIGN_SYSTEM.md` as the authoritative repository rules. Treat `docs/PRD.md` and `docs/ROADMAP.md` as archived v1 historical documents; active standalone milestone specs live in `docs/specs/`.

## Review and Implementation Priorities

1. **Money safety and custody**
   - Wallets are provider-managed only (Coinbase CDP smart accounts on Base Mainnet, Circle developer-controlled wallets on Arc Testnet). Flag any private-key export, seed phrase, client-side signing, or fallback secret.
   - Social identity always uses immutable numeric platform IDs (X user ID, Farcaster FID, GitHub user ID, Discord/Telegram user ID), never handles or usernames.
   - Keep all mutations behind `/api` and preserve Fetch Metadata CSRF checks in `apps/web/src/proxy.ts` (cookies use `SameSite=None` for the extension iframe).
   - Require server-enforced approvals (`apps/web/src/lib/approvals.ts`) and keep money in integer base units (USDC uses 6 decimals; Arc ERC-20 view is `0x3600000000000000000000000000000000000000`).

2. **Canonical Fazer UI registry and mobile invariants**
   - Require reuse of `DrawerPortal`, `WizardFooter`/`WizardBody`, `MfaLockGate`/`PinPad`/`ApprovalPrompt`/`FloatingApprovalSheet`/`AppLockGate`, `FazerBootScreen`, `BlurredHomeSkeleton`, `DynamicIslandToastProvider`, `Wordmark`, and design tokens (`--theme-*`).
   - Flag custom `fixed inset-0` overlay boxes, blank loading/locked screens, raw hex/cyan/teal/neon colors, or verbose always-visible subtitle/explainer copy under rows, labels, or headers.
   - Preserve Light Mode and Dark Mode support and full-bleed mobile scroll rules (`pb-0 xl:pb-6` on outer scroll containers; bottom clearance strictly on inner wrappers).

3. **Mainnet/Testnet isolation**
   - Base Mainnet (`mainnet`) and Arc Testnet (`testnet`) reads, writes, wallets, relayers, and caches must stay strictly separated via `apps/web/src/lib/network-mode.ts` and `apps/web/src/lib/network-mode-client.ts`.
   - Client components must subscribe via `useNetworkMode()` / `useSyncExternalStore`, API calls must send `x-fazer-network-mode`, SSE routes must carry `networkMode`, and client caches must scope keys by both `userId` and `networkMode`.

4. **DB migrations and production config locks**
   - Any edit to `apps/web/src/db/schema.ts` must include generated migrations in `apps/web/drizzle/` created via `pnpm --filter @dots-pay/web db:generate` and validated with `pnpm --filter @dots-pay/web db:check`.
   - Flag any unapproved change to `regions`, `crons`, `redirects`, or per-route `maxDuration` in `apps/web/vercel.json`.
   - Never run or suggest `vercel deploy` or `vercel --prod`.

5. **Web + Extension parity**
   - Changes to asset symbols, amount compaction, event summaries, or chain labels in `apps/web` must be mirrored in `apps/extension/src/orb-notifications.ts` (and vice versa).

6. **Strict ASCII hyphens only**
   - Reject any em dash (U+2014), en dash (U+2013), their HTML entities, or their unicode escape forms anywhere in code, comments, UI copy, docs, or commit/PR text. Always use the plain ASCII hyphen (`-`).
