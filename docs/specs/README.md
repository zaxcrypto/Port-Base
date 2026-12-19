# Fazer Parallel Milestone Specs

This directory holds standalone, self-contained milestone specs so parallel AI agent sessions (Devin, Antigravity, etc.) and human engineers can pick up work cold from the repository without relying on long chat history.

Note: `docs/PRD.md` and `docs/ROADMAP.md` are archived v1 historical documents for the original Arc-testnet-only Dots Pay release. Use `README.md` for current architecture, `AGENTS.md` for hard rules, and this directory (`docs/specs/`) for active implementation specs.

## Naming and 1:1 PR Rule

- One spec file = one independent branch off latest `main` = one clean pull request:
  - File path: `docs/specs/M<n>-<slug>.md` (example: `docs/specs/M12-telegram-claim-e2e.md`)
  - Branch name: `feat/m<n>-<slug>` or `fix/m<n>-<slug>`
  - Start every spec by copying `docs/specs/TEMPLATE.md`.

## Conflict Avoidance for Parallel Sessions

1. **Declare exact ownership:** Fill in the `Exact Files / Routes In Scope` table in the spec before coding. Do not edit files outside that table without updating the spec and confirming no parallel branch owns them.
2. **Serialize shared hotspots:** Avoid modifying shared high-churn files across two concurrent branches at the same time:
   - `apps/web/src/db/schema.ts` and `apps/web/drizzle/`
   - `apps/web/src/app/globals.css`
   - `apps/web/src/lib/api/contract.ts`
   - `apps/web/src/lib/network-mode.ts` and `apps/web/src/lib/network-mode-client.ts`
   - `apps/web/vercel.json` (locked; requires explicit human approval)
3. **Sync from `main` before branching:** Always fetch latest `main` before starting a new milestone branch so diffs stay narrow and merge cleanly.

## Standard Workflow

1. Read `AGENTS.md` and the assigned `docs/specs/M<n>-<slug>.md` spec in full.
2. If the milestone touches any `.tsx`, `.jsx`, or `.css` file, read `docs/FAZER_DESIGN_SYSTEM.md` in full and plan which canonical registry components to reuse.
3. Implement strictly within the spec's declared scope and guardrails (money safety, Mainnet/Testnet isolation, per-user cache isolation, DB migration policy, `vercel.json` lock, Web + Extension parity, plain ASCII hyphens `-` only).
4. Run verification before opening a PR:
   - `pnpm verify:all` (runs `typecheck`, `lint`, `test`, and `build` across workspaces)
   - `pnpm --filter @dots-pay/web db:generate` and `pnpm --filter @dots-pay/web db:check` if `apps/web/src/db/schema.ts` changed
   - `cd contracts && forge fmt --check && forge build && forge test` if `contracts/` changed
   - Headless Chromium verification (`pnpm test:e2e` and/or `apps/web/scripts/verify-*.mjs`) for auth, cache isolation, account switching, App Lock, Telegram Mini App, or meaningful UI changes
5. Open a PR against `main` using `.github/pull_request_template.md`, wait for CI checks to pass, and leave merging to the explicit approval workflow. Never run `vercel deploy`.
