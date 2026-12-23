# #111 Integrated Benchmark Report (Phase 2)

- **Base `origin/main` SHA:** `fb1ce5b`
- **Date:** 2026-12-23
- **Target mode:** Loopback/in-memory synthetic providers only (production hosts, external redirects, non-loopback DB URLs, and `.env.local` explicitly refused).

## Candidate PR Commits Combined in Disposable Worktree

| Issue | PR | Branch | SHA | Cherry-Pick Status |
| --- | --- | --- | --- | --- |
| #105 | #113 | `fix/105-side-panel-call-ownership` | `8ef86e0` | Clean |
| #107 | #114 | `fix/107-call-rate-limits` | `796d945` | Clean |
| #108 | #115 | `perf/108-call-signaling-coalescing` | `9b00751` | Clean (auto-merged `call-context.tsx`) |
| #109 | #116 | `perf/109-refresh-coordination` | `546408f` (updated to `8d56d43` for CI fix) | Clean |
| #110 | #117 | `perf/110-public-market-cache` | `999ef07` | Clean |

## Integrated Verification Results

- Combined worktree targeted suite (`call-context-hardening.test.ts`, `call-signaling-108.test.ts`, `rate-limit-107.test.ts`, `shared-fetch-109.test.ts`, `tokenized-stock-feed-110.test.ts`, `no-em-dash.test.ts`): **6/6 files, 26/26 tests PASS**.
- `shared-fetch.test.ts` + `network-mode-isolation.test.ts` + `client-state-reset.test.ts` + `panel-bootstrap.test.ts`: caught one stale exact-string assertion in `network-mode-isolation.test.ts` line 64 (`return \`${readNetworkMode()}:${url}\`;`), fixed on PR #116 (`8d56d43`) -> **4/4 files, 39/39 tests PASS**.
- `pnpm typecheck` on combined tree: **PASS**.

## Before vs After Comparison

| Scenario | Baseline (`fb1ce5b`) | Integrated (`#113`-`#117`) | Delta |
| --- | --- | --- | --- |
| 100 distinct users behind 1 shared NAT IP on `/api/chat/calls/active` | `60 OK / 40 throttled (429)` | `100 OK / 0 throttled (429)` | **-40 false 429s (0% throttling)** |
| 50 distinct users behind 1 shared NAT IP on `/api/chat/calls` (POST) | IP-keyed 20/min ceiling | `50 OK / 0 throttled (429)` | Per-user `u:<userId>` + aggregate `ip:<ip>` 200/min |
| 100 distinct users behind 1 shared NAT IP on `/api/chat/calls/ice` | IP-keyed 30/min ceiling | `100 OK / 0 throttled (429)` | Per-user `u:<userId>` + aggregate `ip:<ip>` 300/min |
| 30s incoming ring fallback ledger ticks (`#108`) | `10` ticks (`3_000ms`) | `5` ticks (`6_000ms`) | **-50%** |
| 10s handshake signal fallback ticks (`#108`) | `28` ticks (`350ms`) | `6` ticks (`1_500ms`) | **-78.6%** |
| 12s reconnect signal fallback ticks (`#108`) | `10` ticks (`1_200ms`) | `4` ticks (`3_000ms`) | **-60%** |
| Concurrent identical `dedupedJsonMeta` calls (`#109`) | `2` uncoordinated across authProbe/switch | `1` coalesced per `(userId, mode, authProbe, url)` | Scoped, zero cross-user/mode bleed |
| 100 concurrent LI.FI price reads across 2 isolated instances (`#110`) | Case-sensitive cache key; malformed/failed prices could pin or bump observed-at | `2` upstream calls (1/instance); checksum & lowercase share slot; failed/malformed never pinned or advance `ethUsdPriceObservedAt` | **0 DB writes added** |

## Remaining Gaps (Honest)
- No live staging Postgres pool wait time / SCRAM latency test or Vercel Fluid billing projection was run (synthetic loopback/in-memory only).
- Cross-instance public market data sharing (across separate serverless instances) was intentionally NOT added under `#110` constraints (no paid service, no new cron, no DB write per reader).
- Full 30-minute idle wallet soak, 180s stream rotations, and real-device multi-tab audio calls remain manual QA / staging checks.
- All PRs (`#112`-`#117`) are left open for independent Codex review and are **not merged**.
