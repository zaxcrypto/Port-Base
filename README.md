# Fazer

Send USDC to any X handle, Farcaster username, GitHub username, or Discord or Telegram user. If the recipient is already on Fazer, the money lands in their wallet at once. Otherwise it waits in an on-chain escrow until they prove they own the account by signing in with it (X, Farcaster, GitHub, Discord or Telegram), or goes back to the sender when the time the sender picked runs out (1 to 30 days, a week by default).

Fazer runs on Arc testnet and Base mainnet; users pick the network in settings. Product spec: [docs/PRD.md](docs/PRD.md).

Fazer was called Dots Pay until October 2026. The code still says `dots` in package names (`@dots-pay/*`), environment variables (`DOTS_*`), cookies and attributes; renaming those would sign everyone out and break installed extensions for no gain. The logo files are in `apps/web/public/brand` and `apps/web/src/components/wordmark.tsx`.

## Repo layout

| Path | What it is |
| --- | --- |
| `apps/web` | Next.js 16 website and backend (API routes). Every user-facing function lives here. |
| `apps/extension` | Chrome MV3 extension: a Pay button on X and Farcaster profiles and a wallet button on x.com that open the website's panel, as a card on the page, a popup or the side panel. |
| `contracts` | Foundry project: the escrow contracts, their tests (unit, fuzz, invariant and red-team) and the deploy scripts. |
| `docs` | Product spec, design system, security notes and runbooks. |
| `infra` | Auxiliary deployment config (for example the cron scheduler). |
| `vendor` | Vendored packages referenced by pnpm overrides. |

## Prerequisites

- Node 22 or later, and pnpm 12 (`corepack enable`)
- Foundry: `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup`

## Getting started

```bash
git clone --recurse-submodules https://github.com/zaxcrypto/Port-Base.git
cd Port-Base
pnpm install
pnpm contracts:test
pnpm test
pnpm dev
```

The site runs at http://localhost:3000. Before calling real services, copy `apps/web/.env.example` to `apps/web/.env.local` and fill in the values.

### Secrets and configuration

Every secret is an environment variable described in `apps/web/.env.example` (and `contracts/.env.example` for deploys): database URLs, the Circle API key and entity secret, OAuth client secrets, bot tokens and signing keys. They are never committed - `.env*` files are gitignored except the two `*.example` placeholders. For local development the API can serve fixture responses with `DOTS_API_MOCKS=1`, so the whole app runs without any real credentials.

### Database

Postgres 17 with Drizzle. The schema is `apps/web/src/db/schema.ts`; money rules are also database constraints there, so a bug in route code cannot write a payment the escrow could never settle.

```bash
createdb dots
export DATABASE_URL=postgres://localhost:5432/dots   # also put it in apps/web/.env.local
pnpm db:migrate
pnpm db:seed          # optional: a dev user with default settings
```

After changing the schema, run `pnpm --filter @dots-pay/web db:generate` and commit the new file in `apps/web/drizzle/`; CI fails if they drift. Database tests run when `TEST_DATABASE_URL` points at a server where the role can create databases; each suite gets a fresh database. CI always runs them.

### Contracts

```bash
cd contracts
forge build
forge test
```

The escrow contract keys and the web app's claim path share test vectors, so a change on one side fails the other side's tests until both move together.

### Extension

```bash
cd apps/extension
node build.mjs            # writes dist/, an unpacked MV3 build
pnpm test
```

Load `apps/extension/dist` from chrome://extensions with Developer mode on. The extension only frames website pages; money logic, tokens and secrets live in `apps/web`.

## CI

`.github/workflows/ci.yml` runs three jobs on every push and pull request: `contracts` (forge fmt, build and the full Foundry suite), `apps` (install, migrations on a Postgres service, typecheck, lint, unit tests and a production build) and `e2e` (Playwright against `next dev` with `DOTS_API_MOCKS=1`). No repository secrets are required.
