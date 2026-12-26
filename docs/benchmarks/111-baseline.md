# #111 Baseline Benchmark Report (Phase 1 - Unit Model)

> **Scope note:** The table below is a **baseline unit model** calling `rateLimit()` directly with an IP-only key on an in-memory synthetic store (`apps/web/src/lib/benchmark-111.test.ts`). It does **not** invoke the real `/api/chat/calls/active` route handler and cannot by itself verify `#114`. See the Phase 2 handler-level runner in `docs/benchmarks/111-integrated.md` for actual route handler measurements.

- **Untouched `origin/main` SHA:** `fb1ce5b`
- **Date:** 2026-12-23
- **Target mode:** Loopback/in-memory synthetic providers only (production hosts, external redirects, non-loopback DB URLs, and `.env.local` explicitly refused).
- **Command:** `cd apps/web; pnpm vitest run src/lib/benchmark-111.test.ts src/lib/no-em-dash.test.ts`

## Safety & Sanity Checks
- Refusal guard test (`assertSafeBenchmarkUrl`, `assertSafeBenchmarkDatabaseUrl`, `assertSafeBenchmarkConfig`, `createLoopbackOnlyFetch`): **PASS** (zero outbound network calls).
- 2-user intentional failure detection sanity check: **PASS** (`ok: 1, failed: 1`).

## Cohort Results: `/api/chat/calls/active` (current IP-keyed 60/min)

| Cohort | Users | IP Mode | OK | 429 | Failed | CPU (ms) | p50 (ms) | p95 (ms) | p99 (ms) | DB Ops | Peak RSS (MB) | Verdict |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `calls-active-10-shared-nat` | 10 | shared-nat | 10 | 0 | 0 | 0 | 1.127 | 2.721 | 2.721 | 11 | 177.33 | PASS |
| `calls-active-10-distinct-ip` | 10 | distinct-ip | 10 | 0 | 0 | 0 | 0.252 | 0.443 | 0.443 | 10 | 177.34 | PASS |
| `calls-active-25-shared-nat` | 25 | shared-nat | 25 | 0 | 0 | 0 | 0.322 | 0.522 | 0.667 | 25 | 177.34 | PASS |
| `calls-active-25-distinct-ip` | 25 | distinct-ip | 25 | 0 | 0 | 0 | 0.257 | 0.483 | 0.644 | 25 | 177.39 | PASS |
| `calls-active-50-shared-nat` | 50 | shared-nat | 50 | 0 | 0 | 0 | 0.655 | 1.225 | 1.262 | 51 | 177.42 | PASS |
| `calls-active-50-distinct-ip` | 50 | distinct-ip | 50 | 0 | 0 | 0 | 0.736 | 1.240 | 1.278 | 50 | 177.48 | PASS |
| `calls-active-100-shared-nat` | 100 | shared-nat | 60 | 40 | 0 | 16 | 0.738 | 1.822 | 1.876 | 101 | 177.50 | **NO-GO (40 throttled)** |
| `calls-active-100-distinct-ip` | 100 | distinct-ip | 100 | 0 | 0 | 0 | 1.669 | 2.341 | 2.385 | 101 | 177.75 | PASS |

## Unavailable / Pending Metrics (Honest Gap Log)
- Live Postgres pool wait times and SCRAM auth latencies: **unavailable** (in-memory rate-limit store used; no live staging DB attached in Phase 1).
- Vercel Fluid billing projection vs local CPU: local Node process CPU is shown separately above; cannot extrapolate production Vercel Fluid billing from mocked in-memory runs alone.
- Full 30-minute idle wallet, 50 call pairs, 180s stream rotations, 75s wallet fallback, and anonymous homepage comparison: **pending** Phase 2 integrated rerun after PRs #105, #107, #108, #109, and #110 are open.
