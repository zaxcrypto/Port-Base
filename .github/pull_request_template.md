## Summary

Briefly describe what changed and why.

## Spec / Issue

- Spec: `docs/specs/M<n>-<slug>.md` (or `N/A`)
- Issue: `#<number>` (or `N/A`)

## Pre-Merge Checklist

- [ ] Canonical UI registry reused (`docs/FAZER_DESIGN_SYSTEM.md` and `AGENTS.md`) - list reused components below, or mark `N/A`
- [ ] Zero em/en dashes (plain ASCII hyphens `-` only) in all added/edited files, commit messages, and this PR description
- [ ] Web + Extension parity checked (`apps/web` and `apps/extension/src/orb-notifications.ts`), or `N/A`
- [ ] `pnpm --filter @dots-pay/web db:generate` and `pnpm --filter @dots-pay/web db:check` run if `apps/web/src/db/schema.ts` was touched, or `N/A`
- [ ] `apps/web/vercel.json` untouched (or explicit human approval noted)
- [ ] Mainnet/Testnet isolation preserved (`network-mode.ts` / `useNetworkMode()` / `x-fazer-network-mode`), or `N/A`
- [ ] Local verification commands passed (`pnpm verify:all`, or scoped checks + headless Chromium verification for UI/auth changes)

## Canonical UI Components Reused

List components reused from `AGENTS.md` (or `N/A - no UI changes`).

## Verification

List exact commands run and their results (plus headless Chromium / mobile + desktop screenshot confirmation for UI or auth changes).
