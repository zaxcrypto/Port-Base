# Fazer: notes for agents and contributors

## Mandatory UI/UX Rule: Reuse Existing Fazer UI First

Before modifying or creating ANY `.tsx`, `.jsx`, or `.css` file, you MUST read `docs/FAZER_DESIGN_SYSTEM.md` in full first, then reuse the canonical components in the registry below. Do NOT build custom standalone pages, custom square popups, or new modal/sheet wrappers when a registry component applies.

### Canonical Component Registry

| UI Need | Component | File Path | Usage Rule |
| --- | --- | --- | --- |
| Wizard / Modal / Sheet | `DrawerPortal` (FAZER_WIZARD) | `apps/web/src/components/drawer-shell.tsx` | Always wrap multi-step, inspection, and verification flows in this bottom-connected sheet (`rounded-t-[36px]`, drag handle, centers over `<main>` on xl+). |
| Stacked Card Deck Lists | `STACKED_CARD_CLASS`, `STACKED_CARD_OVERLAP` | `apps/web/src/lib/stacked-card.ts` | Mandatory overlapping card-deck styling (`rounded-[24px]`, `-mt-3` overlap) inside `<ul className="flex flex-col">` for all token, activity, notification, refund, and history lists; tapping any row opens details in a `DrawerPortal` (`FAZER_WIZARD`) sheet. |
| Wizard Bottom Action Bar | `WizardFooter`, `WizardBody` | `apps/web/src/components/wizard-footer.tsx` | Every wizard's primary action renders in `WizardFooter` (`shrink-0`, `pb-[max(20px,env(safe-area-inset-bottom))]`) as the last sheet child outside the scroll body - never floating under short content. Receipts hide their inline actions (`hideActions`) and render `FazerReceiptActions` there. |
| 2FA / PIN / Passkey / TOTP Verification | `MfaLockGate`, `PinPad`, `ApprovalPrompt`, `FloatingApprovalSheet`, `AppLockGate` | `apps/web/src/components/mfa-lock-gate.tsx`, `apps/web/src/components/pin-pad.tsx`, `apps/web/src/components/approval-prompt.tsx`, `apps/web/src/components/floating-approval-sheet.tsx`, `apps/web/src/components/app-lock-gate.tsx` | Reuse for every unlock, step-up approval, and method-chooser flow - never hand-roll a new verification UI. |
| Boot / Splash Screen | `FazerBootScreen` | `apps/web/src/components/fazer-boot.tsx` | The ONLY allowed initial loading view: original rounded-edge `/brand/fazer-icon-3d.svg` logo + live shimmer `Fazer` wordmark, light/dark aware. Never a blank white screen. |
| Loading / Locked Background | `BlurredHomeSkeleton` | `apps/web/src/components/mfa-lock-gate.tsx` | Required background behind every locked/gated/loading state - never blank or white screens. |
| Toast / Notification | `toast`, `useToast`, `DynamicIslandToastProvider` | `apps/web/src/components/dynamic-island-toast.tsx` | All ephemeral confirmations and errors go through the frosted-glass toast, never custom banners. |
| Brand Logo | `Wordmark`, `FazerMark`, `LogoMark`, `FazerMark3D`, `/brand/fazer-icon-3d.svg` | `apps/web/src/components/wordmark.tsx`, `apps/web/public/brand/` | Never recolor or restyle the logo - use these exports or the static asset as-is. |
| Theme Tokens | `bg-theme-btn`, `--theme-*` vars, FDS palettes | `apps/web/src/app/globals.css`, `docs/FAZER_DESIGN_SYSTEM.md` | All colors, pills, and surfaces come from design tokens - no raw hex, cyan, teal, or neon. |
| Profile / Identity Card | Existing profile card patterns | `apps/web/src/features/profile/`, `apps/web/src/features/profile/use-self-profile.ts` | Neutral surface + hairline border + subtle neutral shadow only - no colored glow or tinted border. |

### Hard UI Bans

- NEVER create custom `fixed inset-0` overlay boxes or standalone white screens when a `DrawerPortal` / wizard sheet applies.
- NEVER build flat `space-y-2` inline-accordion rows for Tokens, Activity, Notifications, Refunds, or History - always use `STACKED_CARD_CLASS` / `STACKED_CARD_OVERLAP` (`apps/web/src/lib/stacked-card.ts`) and open full details inside a `DrawerPortal` (`FAZER_WIZARD`) bottom sheet with `WizardFooter`.
- NEVER recolor the official Fazer logo or introduce unapproved cyan/teal/neon colors outside Fazer's design tokens.
- NEVER render blank empty backgrounds for locked or loading states; cold boots and session hydration use `FazerBootScreen`, gated content uses `BlurredHomeSkeleton`.
- Strictly support both Light Mode and Dark Mode across mobile, desktop, and Telegram Mini App viewports.
- Strictly use only standard short ASCII hyphens (`-`), never em dashes or en dashes.

### Required Plan & Summary Check

In your pre-code plan and final summary for any UI task, explicitly list which registry components you reused (or why none applied).

## Verify before you say done

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test && pnpm build
cd contracts && forge fmt --check && forge build && forge test
```

- **No em/en dashes anywhere:** never write em dashes (U+2014), en dashes (U+2013), their HTML entities, or their unicode escape forms in UI copy, error messages, notifications, emails, bot messages, code strings or comments - always the plain ASCII hyphen (`-`). `apps/web/src/lib/no-em-dash.test.ts` enforces this in CI.

## Rules that keep money safe

- The website is the product. The extension only opens website pages, so money logic, tokens and secrets never go in the extension.
- Wallets sign inside provider infrastructure, coordinated by the backend: Coinbase CDP smart accounts on Base mainnet (`CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET`), Circle developer-controlled wallets on Arc testnet (Circle API key, entity secret). The provider credentials and claim signer key are server-only. `apps/web/src/lib/env.ts` reads them lazily and fails closed, with no fallback secrets.
- X identity is the numeric user ID from `GET /2/users/me`, never the handle. Handles read from x.com pages are only hints.
- Farcaster identity is the FID: read from Farcaster's name registry when sending (`lib/farcaster.ts`), and proven by a verified Sign In with Farcaster message, for this site's domain and a fresh nonce, when claiming or linking (`lib/farcaster-sign-in.ts`). Never the username.
- GitHub identity is the numeric user ID: read from GitHub's users API when sending, and proven by GitHub OAuth (`GET /user`) when claiming or linking. Never the username.
- Discord identity is the user ID: what senders give (the bot's `/pay` fills it in), read from Discord's API with the bot token when sending, and proven by Discord OAuth (`GET /users/@me`, the `identify` scope only) when claiming or linking. Never the username. The bot's endpoint (`/api/webhooks/discord`) checks Discord's Ed25519 signature before it reads anything, and its answers only link to the site.
- Telegram identity is the user ID: what senders give (the bot's `/pay`, sent as a reply, fills it in), read from the Bot API with the bot token when sending (or, for someone the bot hasn't met, from the account they linked to Fazer: `orLinked` in `account-lookup.ts`), and proven by Log in with Telegram (OpenID Connect: the ID token's `id`, after checking its signature against Telegram's published keys, `iss`, `aud` and `exp`) when claiming or linking. Never the username. The webhook (`/api/webhooks/telegram`) checks Telegram's secret token header first. Telegram says nothing of account age, so claims skip the minimum age for Telegram (`accountAge` in `platforms.ts`).
- An approval (`lib/approvals.ts`) is what lets a payment above the threshold, a looser setting, a new password or a change of passkeys go ahead: a passkey step-up bound to that exact action, or the user's password (#122).
  - The password is kept only as Better Auth's scrypt hash, never signs anyone in, and locks after five wrong guesses in a row, for longer each round. Guesses are checked one at a time per user.
  - Changing it needs the current one or a passkey. A forgotten one is replaced with a passkey's approval, or without one only 24 hours after a reset that a Google sign-in from the last 15 minutes started, which every page shows and anyone signed in can cancel.
  - A first password needs a passkey's approval if there's a passkey, and otherwise a Google sign-in from the last day, as a first passkey does. Pages ask for it before anything else.
  - Adding or removing a passkey needs a grant from an approval just given (`POST /api/passkey/grant`), which `auth.ts` checks on Better Auth's passkey routes.
- Pay from X replies (`lib/x-replies.ts`) is the one send no Fazer session approves, so it stays narrow:
  - It's off until the user switches it on with an approval, and replies posted before that never pay.
  - It never pays while the sender has 2FA on (`two_factor_locked`), since a reply can't answer a step-up prompt; enrolling in 2FA switches this and Telegram bot payments off atomically, and `PUT /api/settings` rejects turning either back on with `SOCIAL_PAYMENTS_BLOCKED_BY_2FA` until 2FA is off.
  - The sender is the reply's author ID from X's API, matched to an active linked identity. The recipient is the author of the post it answers, by ID, and must still be them when looked up again.
  - A reply sends at most the approval threshold (`passkeyThreshold`), through `createPayment`, once per post ID.
  - Edits, quotes and threads whose post mentions the bot never pay.
  - The bot answers only people who switched it on, since X charges for every post, and its posts carry no links.
- The escrow recipient key is `keccak256(platform ‖ uint64 account ID ‖ 32-byte salt)`, with the platform's name (`"x"`, `"farcaster"`, `"github"`, `"discord"`, `"telegram"`) and a fresh salt per deposit. X keys are exactly what they were before Farcaster, so old deposits stay claimable. `recipientKey()` in `apps/web/src/lib/escrow.ts` and `test_vectors_matchOffchainEncoding` in `contracts/test` share test vectors, so change both together.
- The backend signs a claim only after X OAuth proves the claimer's user ID in the same browser session, or into the Fazer wallet of the user who linked that account, and nowhere else (`/api/claim/linked`): linking was the same proof, and payments to a linked account already land in that wallet. The OAuth `state` and PKCE verifier stay server-side, and Fazer never asks for `offline.access`.
- Refunds keep working while the escrow is paused.
- The extension frames Fazer's `/panel` and dedicated `/verify/[intentId]` inside the isolated Fazer origin. Cross-site unified verification is Passkey-first with an intent-bound 6-digit Payment PIN fallback inside that same iframe, never a separate PIN window. Both review and verification submission require `useInPlainView` clickjacking protection. Every execution requires fresh server-side PIN verification or a single-use WebAuthn assertion bound to the exact intent and immutable recipient/amount/asset/chain/fee snapshot; session cookies alone never authorize it. Owner checks, atomic pending-to-verifying claims, expiry, PIN lockouts, and Fetch Metadata/CSRF checks remain mandatory. This exception does not authorize generic password approval or relax legacy direct-send guards. The subtle Continue on Fazer link remains available for top-level completion.
- The session cookie, the claim-session cookie and the Farcaster sign-in cookies are `SameSite=None` so they reach that frame, which means they no longer stop cross-site requests. `apps/web/src/proxy.ts` refuses every `/api` request another site starts (Fetch Metadata), so keep every mutation behind `/api` and never rely on SameSite for CSRF.
- Money is integer base units. USDC has 6 decimals; Arc's native gas balance shows the same USDC with 18, so always use the ERC-20 view at `0x3600000000000000000000000000000000000000`.

## UI/UX and Mobile Architecture Invariants

- **Zero kasa-kasa verbose text - non-negotiable, repeatedly requested**: Never render always-visible explainer subtitle/hint/caption sentences under labels, rows, headers, or inputs. Collapsed rows show label and control only. BUT non-obvious settings rows (e.g. Internal limits, Daily limit) MUST stay expandable with ONE small detail line inside the expansion - users understand the row by expanding it, so never strip the expansion itself. Keep expansion lines to a few words, one sentence max. Elsewhere the only acceptable text beyond compact labels: dynamic state (errors, lockouts, counts), money-safety warnings before irreversible actions, security-critical consequence notices, and empty-state one-liners.
- **Full-Bleed Mobile Scroll Viewport**: Mobile pages (`wallet`, `vaults`, `activity`, `send`, `bridge`, `gateway`, etc.) must always span 100% full-bleed to the device bottom boundary (`h-full pb-0 xl:pb-10`). Never use nested `h-dvh` inside `<main>` as it truncates scroll viewports in mobile simulators and iframes; use `flex-1 min-h-0 h-full` instead.
- **Never put `pb-*` or `mb-*` on outer containers or scroll viewports**: In modern browsers, `padding-bottom` on an `overflow-y-auto` element or `margin-bottom` on a page section prematurely truncates the container, cutting cards off at a flat horizontal line and exposing a blank empty strip behind the floating navigation bar. The scroll container MUST always use `pb-0 xl:pb-6`, and sections must use `mb-0`.
- **Bottom Clearance for Floating Navigation Bar**: Bottom clearance (`pb-28 xl:pb-0` or `pb-32 xl:pb-0`) MUST strictly live on the *inner content list/wrapper*, never on the outer scroll viewport. Cards must scroll continuously behind the glassmorphism floating bottom bar all the way to the bottom edge of the screen.
- **Bottom Subtle Gradient Vignette (`#mobile-bottom-fade`)**: A fixed ambient gradient overlay (`fixed bottom-0 inset-x-0 h-32 z-30 pointer-events-none bg-gradient-to-t from-background via-background/70 to-transparent xl:hidden`) sits above scrolling content (`z-0`) and below the floating nav bar (`z-40`), smoothly fading cards out as they approach the bottom edge of the phone while keeping the nav bar 100% crisp and readable.
- **Floating Bottom Nav Hub**: The center "More" button (`h-11 min-w-[54px]` with upside arrow and "More" text) must always be visibly larger and more prominent than the 40px side options, opening `MobileMoreDrawer` with the 3x3 Quick Actions grid. TabBar renders synchronously without unnecessary Suspense fallbacks to eliminate tab-switch hydration jumps.

## Web + Extension Parity Habit

Money copy is formatted twice: once in `apps/web` (notification rows, push payloads, orb summaries) and again in `apps/extension` (`src/orb-notifications.ts` re-formats the same payload fields for the floating pill). Whenever a fix touches asset symbols, amounts, fees, or chain labels on one side, check the other in the same change:

| Surface | Web | Extension |
| --- | --- | --- |
| Asset symbol resolution | `apps/web/src/lib/notification-assets.ts` | `orbAssetSymbol` in `apps/extension/src/orb-notifications.ts` |
| Amount compaction | `compactNotificationAmount` (never rounds, drops only all-zero fractions) | `formatCompactUsdcAmount` (must mirror it exactly) |
| Event summary copy | `apps/web/src/lib/notifications.ts` | `formatOrbEventSummary` in `apps/extension/src/orb-notifications.ts` |
| Chain label shortening | `shortChainName` in `apps/web/src/lib/notification-assets.ts` | `formatShortChainName` in `apps/extension/src/orb-notifications.ts` |
| Fee display | `apps/web/src/lib/fee-display.ts` (mainnet 0.05%, testnet sponsored) | none - the extension never renders fees, it only frames web pages |

Run both suites together before committing either side:

```bash
cd apps/web && pnpm typecheck && pnpm lint && pnpm test && pnpm build
cd apps/extension && pnpm typecheck && pnpm test
```

## Conventions

- Active standalone milestone specs live in `docs/specs/` (`docs/specs/README.md` and `docs/specs/TEMPLATE.md`) so parallel agents (Devin, Antigravity, etc.) can pick up work independently (`M<n>-<slug>.md` = 1 branch + 1 PR). `docs/PRD.md` and `docs/ROADMAP.md` are archived v1 historical documents.
- Historical v1 tracking used GitHub milestones: frontend is @Vasanthdev2004, backend is @gnanam1990, and @zaxcrypto plans (no code issues). One branch and one pull request per issue.
- Commit messages carry no `Co-Authored-By` lines or any other AI attribution.
- Pushing to `main` IS the deploy: Vercel's GitHub integration builds `apps/web` (project `million-d`) on every push. Never run `vercel deploy` / `vercel --prod` / Vercel CLI deploys - they create a duplicate production deployment on top of the git one.
- A platform (X, Farcaster, and those after them) is one module: `apps/web/src/lib/platforms.ts` for what it is, `platform-services.ts` for its lookup and sign-in, an extension adapter, and an escrow key test vector. Switches over platforms stay exhaustive, so a new one fails to compile until it's handled everywhere.
- pnpm workspaces, TypeScript strict.
- Next.js 16 with Cache Components. Read `apps/web/AGENTS.md` and `apps/web/node_modules/next/dist/docs/` before writing Next code. Wrap components that read search params or cookies in `<Suspense>`; `GET` route handlers that read request data run at request time.
- API errors use `{ error: { code, message } }` from `apps/web/src/lib/http.ts`.
- Contracts use Foundry, solc 0.8.30 and EVM `cancun` (Arc testnet runs Cancun opcodes). Keep `forge lint` clean and explain any `forge-lint: disable` inline.
- Arc testnet: chain ID 5042002, gas paid in USDC, and transactions priced below 20 gwei are dropped silently.

## Critical Architecture & Security Guardrails

1. **Fazer design system and wizard reuse**: Before any `.tsx`, `.jsx`, or `.css` change, read `docs/FAZER_DESIGN_SYSTEM.md` and reuse the canonical registry. Multi-step, inspection, verification, payment-detail, and transaction-detail flows belong in `DrawerPortal` (`FAZER_WIZARD`) or the existing verification components. Never introduce custom modal shells, standalone square popups, or repeated inline detail dumps.
2. **Strict per-user client cache isolation**: Every user-specific client cache or persisted financial/display state must use `fazer:u:<userId>:*` through the shared user-scoped key helpers. Readers must validate `cached.userId === currentUser.id`, malformed or mismatched entries must be purged immediately, and logout plus account switch must wipe both legacy unscoped keys and all user-scoped sensitive state. One account's balance, wallet address, transaction draft, chat state, or session snapshot must never hydrate another account or a signed-out viewport.
3. **Provider-managed keys and CCTP architecture are invariant**: Fazer's wallets are Coinbase CDP smart accounts on Base mainnet and Circle developer-controlled wallets on Arc testnet. Keys stay inside the provider's infrastructure, are server-coordinated, and are never exportable to users or the browser. Do not add private-key export, seed phrase, or local signing flows. Cross-chain movement uses the audited CCTP bridge architecture; do not replace it with ad-hoc bridge contracts or client-held keys.
4. **Mandatory browser verification**: Auth behavior, per-user cache isolation, account switching, App Lock, Telegram Mini App wallet state, and meaningful UI changes must be verified in headless Chromium before completion. Verify both the absence of cross-account data and the visible mobile/desktop UI state; unit tests alone are insufficient for these paths.
5. **DB Migration Policy**: Any change to `apps/web/src/db/schema.ts` requires running `pnpm --filter @dots-pay/web db:generate` and `pnpm --filter @dots-pay/web db:check` and committing the generated migration in `apps/web/drizzle/` in the same PR. Never hand-edit SQL migrations or Drizzle metadata without running `db:check` and confirming `git status --porcelain apps/web/drizzle` is clean after `db:generate`.
6. **`apps/web/vercel.json` Lock**: Never modify `regions`, `crons`, `redirects`, or per-route `maxDuration` in `apps/web/vercel.json` without explicit human approval. Production deploys on every push to `main` via Vercel's GitHub integration (`million-d`), and unapproved config changes can break scheduled workers, domain redirects, or region locality (`hnd1`).
7. **Mainnet/Testnet Isolation**: Strictly separate Base Mainnet (`mainnet`) and Arc Testnet (`testnet`) reads, writes, wallets, relayers, and client caches via `apps/web/src/lib/network-mode.ts` and `apps/web/src/lib/network-mode-client.ts`. Client code MUST subscribe to the active mode through `useNetworkMode()` / `useSyncExternalStore` (never raw `localStorage` or direct `process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE` reads), API calls MUST send `x-fazer-network-mode` (`networkModeHeaders` / `networkModeFromRequest`), SSE streams MUST include the `networkMode` query parameter, and client caches MUST scope keys by both user ID and network mode so testnet and mainnet state never cross-contaminate.
