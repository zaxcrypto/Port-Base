# #111 Integrated Benchmark Report (Phase 2 - Round 2 Review Update)

- **Base `origin/main` SHA:** `fb1ce5b`
- **Date:** 2026-12-23
- **Target mode:** Loopback/in-memory synthetic providers only (production hosts, external redirects, non-loopback DB URLs, and `.env.local` explicitly refused).
- **Important distinction:** `docs/benchmarks/111-baseline.md` documents a **synthetic unit model** (`rateLimit()` called directly with an IP-only key). The evidence below comes from the **actual production modules and route handler exports** in PRs `#113`-`#117`.

## Candidate PR Heads (All Open & Unmerged for Independent Codex Re-Review)

| Issue | PR | Branch | Latest SHA | Round-2 Fix |
| --- | --- | --- | --- | --- |
| #105 | #113 | `fix/105-side-panel-call-ownership` | `12572e1` | Timeout transitions `pending -> unknown` (never `absent`) with bounded `requery()`; `claimAndRecheckWebLease()` releases newly acquired lease on ownership race |
| #107 | #114 | `fix/107-call-rate-limits` | `9bec950` | Added 45s no-SSE ring lifecycle cohort test (initial wake + 6s fallback = 8 reads/user) measuring exact 429s under finite `600/min` shared-IP cap |
| #108 | #115 | `perf/108-call-signaling-coalescing` | `fead507` | Wired explicit `SignalReadOutcome` + bounded `Retry-After` (`classifySignalResponse`) directly into `pollSignals`; guarded stale `callId`/engine before mutating cursor, decrypting, applying signals, or ending calls |
| #109 | #116 | `perf/109-refresh-coordination` | `687ee9f` | Updated PR body to `Refs #109` (repaired escaped markdown) and explicitly deferred full real tab + Side Panel request matrix |
| #110 | #117 | `perf/110-public-market-cache` | `7ce8c6f` | Added two-instance CPU/latency measurement output; updated PR body to `Refs #110` (repaired escaped markdown) and explicitly deferred cross-instance sharing |

## Measured Local Evidence (Actual Production Code Paths)

| Surface / Test File | Result |
| --- | --- |
| `#105` `call-owner-state.test.ts` + `call-context-hardening.test.ts` + `no-em-dash.test.ts` | Web `typecheck` PASS; **3/3 files, 16/16 tests PASS** (delayed reply after timeout moves `unknown -> owned`; lease released on mid-claim ownership change) |
| `#107` `rate-limit-107.test.ts` (real `GET /active`, `POST /calls`, `GET /ice` exports) | **5/5 tests PASS**: 100 shared-NAT `/active` wake -> `200`, 50 `/calls` -> `201`, 100 `/ice` -> `200`; 45s no-SSE ring lifecycle (`8 reads/user`): **100 users -> `600 OK / 200 429s`**, supported no-SSE cohort **60 users -> `480 OK / 0 429s`** |
| `#108` `call-signaling-108.test.ts` + `call-context-hardening.test.ts` + `visibility-poll.test.ts` | Web `typecheck` PASS; **4/4 files, 28/28 tests PASS** (`429 Retry-After: 12s` -> offline `null` backoff `3000ms` -> `200` recovery) |
| `#109` `shared-fetch-109.test.ts` + `shared-fetch.test.ts` + `network-mode-isolation.test.ts` | Web `typecheck` PASS; **4/4 files, 39/39 tests PASS** (real `shared-fetch` + real `extension-bridge`; Chromium 390px/1280px reset + dedupe checked by reviewer) |
| `#110` `tokenized-stock-feed-110.test.ts` (2 isolated module instances, 100 readers) | **2/2 files, 6/6 tests PASS**: `upstreamCalls: 2, dbWrites: 0, cpuMs: 140` (`elapsedMs: 0` under fake clock; 165ms wall test duration) |

## Unverified / Deferred Cohorts (Honest Gap Log)
- **Live 30-minute idle wallet soak** across 180s stream rotations and **live Postgres pool wait / SCRAM auth latencies** are **unverified** (no staging DB attached; production is strictly off-limits).
- **Two-context Chromium fake-media call E2E** (Orb + Mika open/navigate/close mid-call with App Lock) is **unverified** in this environment.
- **Full real tab + Side Panel request matrix** across focus, unlock, payment refresh, and leader loss (`#109`) is **deferred** (`Refs #109`).
- **Cross-instance public market price sharing** (`#110`) is **deferred** (`Refs #110`).
- **Vercel Fluid billing projections** cannot be extrapolated from local synthetic runs.
- Keep PR `#112` as **draft**. All six PRs (`#112`-`#117`) remain open and **unmerged** for independent Codex re-review.
