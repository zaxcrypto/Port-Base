# #111 Integrated Benchmark Report (Phase 2 - Round 3 HOLD Checklist Update)

- **Latest `origin/main` SHA:** `4c5ffd9` (includes merged PRs `#116` at `192bf9a` and `#117` at `4c5ffd9`)
- **Prior baseline SHA:** `fb1ce5b` (`docs/benchmarks/111-baseline.md` is a **synthetic unit model**, NOT real HTTP route handler measurements)
- **Date:** 2026-12-23
- **PR `#112` status:** **DRAFT / HOLD** (not merged; required live DB soak and two-context Chromium fake-media call cohorts are unverified in this environment)

## Remaining Open PR Heads

| Issue | PR | Branch | Latest SHA | Round-3 Fix Applied | Merge Gate Status |
| --- | --- | --- | --- | --- | --- |
| #105 | #113 | `fix/105-side-panel-call-ownership` | `71cf20f` | `background.ts` now returns `{ ok: true, callId }` on authoritative lookup and `{ ok: false, error: "storage_error" \| "invalid_owner" }` on failure (never `{ callId: null }`); `settings-bridge.ts` adds `parseCallOwnerResponse()` sending explicit `status: "owned" \| "absent" \| "unknown"`; `call-owner-state.ts` handles `status: "unknown"` as unconfirmed; merged `origin/main` | **HOLD** (unit tests green; two-context Chromium fake-media call E2E with Orb + Mika + App Lock missing) |
| #108 | #115 | `perf/108-call-signaling-coalescing` | `df1c014` | `call-signal-scheduler.ts` never jitters below server `Retry-After` (`1.0..1.2x` upward jitter only) and enforces `nextAllowedAt` at every dispatch (`markEventProgress`, `requestNow`, `executeOnce`, `scheduleFallback`); wired real SSE `call:signal` progress events to `markSignalProgressRef`; merged `origin/main` | **HOLD** (unit tests green; two-peer HTTP pickup/reconnect p95 comparison vs baseline missing) |
| #107 | #114 | `fix/107-call-rate-limits` | `e8746ad` | Split 45s no-SSE ring test into **supported cohort** (`60 shared-NAT -> 480 OK / 0 429s` + `100 distinct-IP -> 800 OK / 0 429s`) and **explicit overload test** (`100 shared-NAT -> 600 OK / 200 429s` against finite `600/min` cap); merged `origin/main` | **HOLD** (100-user pure no-SSE shared-NAT ringing mathematically requires `800 reads/min > 600/min` ceiling; cap intentionally not raised without approval) |

## Merged PRs on `origin/main`

| Issue | PR | Merge SHA | Notes |
| --- | --- | --- | --- |
| #109 | #116 | `192bf9a` | Scoped both `shared-fetch` and `extension-bridge` registries by `(userScope, mode, probeTag, url/path)` (`Refs #109`) |
| #110 | #117 | `4c5ffd9` | Canonical `marketPriceCacheKey`, bounded retry backoff (`2s..60s`, `Retry-After`), never advances `observed-at` on failure (`Refs #110`) |

## Measured Local Evidence (Actual Test Counts)

- **PR `#113` (`71cf20f`):** Extension `typecheck` PASS, **`386/386` PASS** (including new `call-owner-bridge.test.ts`); Web `typecheck` PASS, **`3/3` files, `17/17` PASS** (`call-context-hardening.test.ts`, `call-owner-state.test.ts`, `no-em-dash.test.ts`).
- **PR `#115` (`df1c014`):** Web `typecheck` PASS, **`4/4` files, `29/29` PASS** (`call-signaling-108.test.ts`, `call-context-hardening.test.ts`, `visibility-poll.test.ts`, `no-em-dash.test.ts`). Proved `random=0` with `Retry-After: 10s` produces **0 early calls** across wakes, progress events, and visibility flips.
- **PR `#114` (`e8746ad`):** Web **`3/3` files, `12/12` PASS** (`rate-limit-107.test.ts`, `rate-limit.test.ts`, `no-em-dash.test.ts`). Supported no-SSE: `60 shared-NAT -> 480 OK / 0 429s`, `100 distinct-IP -> 800 OK / 0 429s`. Overload: `100 shared-NAT -> 600 OK / 200 429s` (`ceiling: 600`).

## Exact Unverified / Blocking Items (Why Zero Remaining PRs Were Merged)
1. **No disposable PostgreSQL server** attached in this environment for the 30-minute idle wallet soak across 180s stream rotations, pool wait times, or SCRAM auth latency metrics.
2. **No two-context Chromium fake-media E2E** executed for Orb + Mika panel open/navigate/close/App Lock (`#113`) or pickup/reconnect p95 HTTP measurements (`#115`).
3. **100-user pure no-SSE shared-NAT ringing (`#114`):** `800 reads/min` exceeds the preserved `600/min` finite ceiling; per checklist, the cap was NOT blindly raised and `#114` remains OPEN.
4. **Honest 100-user private beta readiness assessment:** **NOT ready to claim verified 100-user readiness yet.** Code-level ownership races (`#113`), `Retry-After` jitter/enforcement (`#115`), and per-user rate-limit fairness (`#114`) are fixed and unit-tested, and `#116`/`#117` are merged, but staging verification of live DB pooling, two-context WebRTC media calls, and the `600/min` shared-IP no-SSE ceiling decision must complete before declaring 100-user private beta ready.
