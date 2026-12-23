# #111 Integrated Benchmark Report (Phase 2 - Updated After Review)

- **Base `origin/main` SHA:** `fb1ce5b`
- **Date:** 2026-12-23
- **Target mode:** Loopback/in-memory synthetic providers only (production hosts, external redirects, non-loopback DB URLs, and `.env.local` explicitly refused).
- **Important distinction:** `docs/benchmarks/111-baseline.md` documents a **synthetic unit model** (`rateLimit()` called directly with an IP-only key). The measurements below come from the **actual production modules and route handler exports** introduced/updated in PRs `#113`-`#117`.

## Candidate PR Heads (All Open & Unmerged for Independent Codex Re-Review)

| Issue | PR | Branch | Latest SHA | Key Review Fix |
| --- | --- | --- | --- | --- |
| #105 | #113 | `fix/105-side-panel-call-ownership` | `5d0e23b` | `BridgeOwnerController` with `pending`/`absent`/`owned`, monotonic `seq`/`reqId`/generation, `acceptCall` & 5-min auto-end gating |
| #107 | #114 | `fix/107-call-rate-limits` | `08c17db` | Restored unauth `POST /calls` ceiling to `20/min`; rewrote `rate-limit-107.test.ts` to invoke real `GET`/`POST` exports |
| #108 | #115 | `perf/108-call-signaling-coalescing` | `0714d0a` | Extracted production `SignalFallbackScheduler` (immediate wake, single trailing read, SSE progress suppression, `Retry-After` backoff, `dispose()`) + visibility-poll test update |
| #109 | #116 | `perf/109-refresh-coordination` | `687ee9f` | Scoped lower `extension-bridge.ts` coalesced-read registry by `(userScope, mode, probeTag, path)` + real dual-registry tests |
| #110 | #117 | `perf/110-public-market-cache` | `264ad37` | Bounded retry backoff (`2s`..`60s`, `Retry-After`, max 512 entries) separate from `observed-at` for LI.FI & Coinbase ETH-USD |

## Measured Local Evidence (Actual Production Code Paths)

| Surface / Test File | Method | Outcome |
| --- | --- | --- |
| `apps/web/src/features/chat/calls/call-owner-state.test.ts` + `call-context-hardening.test.ts` + `apps/extension` | Delayed initial `call A`/`null` reply after newer `call B` event; account switch reset; timeout recovery; mirror vs owner auto-end | Web 3/3 (15/15 PASS), Extension 383/383 PASS |
| `apps/web/src/app/api/chat/calls/rate-limit-107.test.ts` | Real `GET /active`, `POST /calls`, `GET /ice` exports with real `limitRequest` + isolated DB adapter + mocked providers | 100 shared-NAT `/active` -> 200 (0 429s); 50 `/calls` -> 201 (0 429s); 100 `/ice` -> 200 (0 429s); abuser throttled with 429 + `Retry-After` & 0 provider calls while peer succeeds; unauth `/calls` capped at 20/min; IPv6 `/64` aggregate cap enforced & recovers on rollover |
| `apps/web/src/features/chat/calls/call-signaling-108.test.ts` | Production `SignalFallbackScheduler` with fake timers + deferred response | Immediate first read (0 delay); simultaneous focus/push/SSE -> 1 in-flight + 1 trailing read; healthy SSE progress -> 0 fallback reads; lost SSE -> bounded fallback; `Retry-After` honored; `dispose()` cancels pending/trailing reads |
| `apps/web/src/lib/api/shared-fetch-109.test.ts` | Real `shared-fetch` + real `extension-bridge` (only `globalThis.fetch` mocked) | Same-scope concurrent reads -> 1 fetch; standard vs `authProbe` never collide in-flight or settled; A pending -> logout -> B -> A resolves last stays isolated; peer survives single-consumer abort |
| `apps/web/src/lib/tokenized-stock-feed-110.test.ts` | Two isolated module instances + fake clock + sequential outage waves | 100 concurrent reads across 2 instances -> 2 upstream calls (per-instance sharing only, 0 DB writes); malformed JSON -> invalid price -> 429 `Retry-After: 15s` -> recovery; `ethUsdPriceObservedAt` never advances on failure |

## Unverified / Honest Remaining Gaps
- **Live 30-minute idle wallet soak** across 180s stream rotations and **live Postgres pool wait / SCRAM auth latencies** were not executed in this local environment (no staging DB attached; production is strictly off-limits).
- **Two-context Chromium fake-media call E2E** (Orb + Mika open/navigate/close mid-call with App Lock) remains unverified here and is explicitly flagged for staging / manual QA.
- **Cross-instance public market price sharing** (`#110`) was intentionally not added (per-instance sharing only under the no-paid-service / no-new-cron / no-DB-write-per-reader constraints).
- **100-user active ringing without SSE** (`100 * 10 reads/min = 1,000 reads/min`) would exceed the current `600/min` aggregate IP ceiling on `/api/chat/calls/active`; this ceiling is preserved intentionally until real staging traffic justifies changing it.
- **Vercel Fluid billing projections** cannot be extrapolated from local synthetic runs.
- All six PRs (`#112`-`#117`) remain open and **unmerged** for independent Codex re-review.
