# M<n>: <Short Milestone Title>

- **Milestone ID:** `M<n>`
- **Status:** `Draft` | `Ready` | `In Progress` | `Merged`
- **Branch:** `feat/m<n>-<slug>` (or `fix/m<n>-<slug>`)
- **Base Branch:** `main`
- **Owner / Agent:** `<human or agent session>`

## Goal

State the exact outcome this milestone delivers in 2 to 4 concise sentences. Include the user-visible behavior and which network mode(s) it applies to (`mainnet`, `testnet`, or both).

## Non-Goals

List what this milestone explicitly does NOT change or build, so parallel agents stay within scope and avoid conflicting edits.

- Example: Do not modify unrelated routes, shared theme tokens, or `apps/web/vercel.json`.

## Exact Files / Routes In Scope

Declare file ownership explicitly before starting work so parallel Devin and Antigravity sessions do not edit the same files simultaneously.

| Classification | Paths / Routes | Notes |
| --- | --- | --- |
| Allowed to Modify | `path/to/file.ts`, `/route` | Files this branch owns and may edit or create |
| Read-Only Reference | `AGENTS.md`, `docs/FAZER_DESIGN_SYSTEM.md`, `path/to/shared.ts` | Consult for contracts and conventions; do not edit |
| Explicitly Out of Scope | `apps/web/vercel.json`, `apps/web/src/db/schema.ts`, `contracts/` | Do not touch in this milestone |

## API / DB Contract

- **API Routes:** List new or modified endpoints, HTTP methods, and error format (`{ error: { code, message } }` from `apps/web/src/lib/http.ts`).
- **Zod Schemas:** Reference or define exact request/response schemas in `apps/web/src/lib/api/contract.ts`.
- **Database Schema & Migrations:**
  - `[ ]` No schema change required.
  - `[ ]` If `apps/web/src/db/schema.ts` changes: run `pnpm --filter @dots-pay/web db:generate` and `pnpm --filter @dots-pay/web db:check`, and commit the generated files in `apps/web/drizzle/` in the same PR. Never hand-edit migrations without running `db:check`.
- **Network Mode Scoping:** Specify how Base Mainnet (`mainnet`) and Arc Testnet (`testnet`) are isolated via `apps/web/src/lib/network-mode.ts`, `x-fazer-network-mode` headers (`networkModeHeaders` / `networkModeFromRequest`), SSE `networkMode` query parameter, and user+mode scoped caches.

## Canonical UI Components

Before touching any `.tsx`, `.jsx`, or `.css` file, read `docs/FAZER_DESIGN_SYSTEM.md` in full and check every canonical component from `AGENTS.md` that applies:

- `[ ]` `DrawerPortal` (`FAZER_WIZARD`) - `apps/web/src/components/drawer-shell.tsx`
- `[ ]` `WizardFooter`, `WizardBody` - `apps/web/src/components/wizard-footer.tsx`
- `[ ]` `MfaLockGate`, `PinPad`, `ApprovalPrompt`, `FloatingApprovalSheet`, `AppLockGate`
- `[ ]` `FazerBootScreen` - `apps/web/src/components/fazer-boot.tsx`
- `[ ]` `BlurredHomeSkeleton` - `apps/web/src/components/mfa-lock-gate.tsx`
- `[ ]` `toast`, `useToast`, `DynamicIslandToastProvider` - `apps/web/src/components/dynamic-island-toast.tsx`
- `[ ]` `Wordmark`, `FazerMark`, `LogoMark`, `FazerMark3D`, `/brand/fazer-icon-3d.svg`
- `[ ]` Theme tokens (`bg-theme-btn`, `--theme-*` vars, FDS palettes) - no raw hex, cyan, teal, or neon
- `[ ]` Profile / Identity card patterns - neutral surface + hairline border + subtle shadow
- `[ ]` N/A - no UI changes in this milestone

## Guardrails

- **Money safety & custody:** Server-managed CDP (Base Mainnet) and Circle (Arc Testnet) keys only; immutable numeric platform IDs; server-enforced approvals; Fetch Metadata CSRF checks in `apps/web/src/proxy.ts`; integer base units (6 decimals for USDC).
- **Per-user + network-mode cache isolation:** Use `fazer:u:<userId>:*` scoped by network mode; validate `cached.userId === currentUser.id`; wipe on logout and account switch; subscribe on the client through `useNetworkMode()` / `useSyncExternalStore`.
- **`apps/web/vercel.json` lock:** Never modify `regions`, `crons`, `redirects`, or per-route `maxDuration` without explicit human approval.
- **DB migration policy:** Any `apps/web/src/db/schema.ts` edit requires `db:generate` and `db:check` in the same PR.
- **Web + Extension parity:** If touching asset symbols, amounts, fees, or chain labels, update both `apps/web` and `apps/extension/src/orb-notifications.ts`.
- **No verbose copy:** Keep UI labels compact; follow zero kasa-kasa rules and mobile full-bleed scroll invariants from `AGENTS.md`.
- **ASCII hyphens only:** Zero em dashes (U+2014), en dashes (U+2013), HTML entities, or unicode escapes anywhere in code, docs, comments, commit messages, or PR descriptions.
- **No CLI deploys:** Never run `vercel deploy` or `vercel --prod`. Merging to `main` triggers Vercel's GitHub integration.
- **Commit hygiene:** No `Co-Authored-By` lines or AI attribution in commits.

## Verification Commands

Run the commands that apply to your changes before opening the PR:

```bash
pnpm verify:all
```

If `apps/web/src/db/schema.ts` was modified:

```bash
pnpm --filter @dots-pay/web db:generate
pnpm --filter @dots-pay/web db:check
git status --porcelain apps/web/drizzle
```

If `contracts/` was modified:

```bash
cd contracts && forge fmt --check && forge build && forge test
```

If auth, cache isolation, account switching, App Lock, Telegram Mini App wallet state, or meaningful UI changed:

- Verify in headless Chromium (`pnpm test:e2e` and/or relevant `apps/web/scripts/verify-*.mjs` scripts) across mobile and desktop viewports, Light Mode and Dark Mode.

### Done When

- `[ ]` Every goal item is implemented strictly within the declared files in scope.
- `[ ]` Applicable verification commands exit 0 with no regressions.
- `[ ]` Headless Chromium verification is attached or summarized for UI/auth changes.
- `[ ]` PR follows `.github/pull_request_template.md` and includes zero em/en dashes.
