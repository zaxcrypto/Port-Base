# Fazer security hardening

Local baseline at 2c86b74 on fix/android-hero-liquid-glass. Checks use a temporary tracked-source copy, frozen offline dependencies, synthetic fixtures and mocked services. Baseline results were 65 web tests across five files and 365 extension tests. The earlier session's counts are separate.

## Changes

Paths below are relative to apps/web/src or apps/extension/src. Each status applies only to the described change.

| Component | Priority | Defensive improvement | Status | Files changed | Tests added and verification | Remaining dependencies |
| --- | --- | --- | --- | --- | --- | --- |
| Payment and limit amounts | P0 | Validate grouping before removing separators. Preserve decimal strings through display. | Completed and verified | lib/amount.ts, lib/amount.test.ts | Malformed grouping, fractional commas, large USDC and 18-decimal precision passed | A single comma followed by three digits after 1-999 still denotes thousands. Confirm locale policy before changing this convention. |
| CDP authentication and resource use | P1 | Reject missing signatures before reading the stream. Defer DB warm-up until verification and batch checks succeed. | Completed and verified | lib/http.ts, app/api/webhooks/cdp/route.ts and route.test.ts | Unread unsigned body, forged signatures, invalid batch and zero warm-ups passed | Body cap remains in place. Distributed overload testing pending. |
| CDP delivery recovery | P1 | Return a retryable error on unavailable storage or wallet lookup failure. | Completed and verified | Same CDP files | Simulated lookup failure, successful retry and acknowledged replay passed | Replay cache is process-local. Durable cross-instance deduplication and partial batch recovery remain open. |
| Authenticated extension traffic | P1 | Reject HTTP redirects on sync, proxy, push, call and notification requests. | Completed and verified | active-call-poller.ts, background.ts, extension-push.ts, offscreen-call-engine.ts, offscreen.ts, orb-notifications.ts, extension-push.test.ts, phase5-security-hardening.test.ts | 366 extension tests passed including request option checks. Headless Chromium at 390 and 1440 pixels blocked a mocked 307 and accepted a direct 200 for bundled push registration. | No real account or installed-extension lifecycle test. |
| Structured logs | P1 | Scrub verification fields, cause arrays, URL credentials and sensitive callback query values in free text. | Completed and verified | lib/log.ts, lib/log.test.ts | Synthetic provider errors and authentication fields passed in focused run | Review direct console output and provider-specific payloads separately. |

## Mainnet direct sends

The following changes apply to the local web application. Paths start at apps/web/src. Provider submissions in tests use synthetic responses.

| Component | Priority | Defensive improvement | Status | Files changed | Tests added and verification | Remaining dependencies |
| --- | --- | --- | --- | --- | --- | --- |
| Base ETH and B20 retries | P0 | Match destination, Fazer user ID when applicable, asset, decimals, chain and original input before returning a receipt. Read the stored split before current balance and price checks. | Completed and verified | lib/base-asset-send.ts, lib/base-asset-send.test.ts, lib/asset-send-activity.test.ts | Both fee modes, mismatched fields, missing hash and duplicate inserts tested with mocked ETH transfers. | Exercise live catalog changes and renamed accounts with isolated fixtures. Historical fee basis points still use the configured rate. |
| Spend limits | P0 | Keep asset units as bigint through USD conversion, round up fractional micro-USDC and stop when the fee calculation requires an unavailable balance. | Completed and verified | lib/base-asset-send.ts and its test | A one-wei difference above one ETH increased the reservation by one micro-USDC. A failed balance read stopped before spend reservation. | The existing price feed still supplies a numeric quote. |
| Base confirmation | P0 | After CDP returns an operation hash, recheck once if waiting throws. Keep the reservation and pending row when confirmation remains uncertain. | In progress | lib/base-confirmation.ts, lib/base-confirmation.test.ts, lib/cdp.ts, lib/base-asset-send.ts and its test | Confirmed success, failure, timeout, malformed hash, network and account mismatch tested. | Recovery after process exit needs a durable operation reference and a reconciliation worker. No automatic recovery for ambiguous submission before a hash arrives. This change covers direct ETH and B20 sends only. |
| USDC and terminal transfer states | P0 | Check asset and decimals on both routes, bind Fazer recipients by user ID, recheck parameters after races and release redundant gas and quota reservations. Only pending crypto transfers may change to a terminal state. | Completed and verified | app/api/send/crypto/route.ts, app/api/send/fazer/route.ts, lib/crypto-transfers.ts, lib/crypto-transfers.db.test.ts | Eight concurrent requests against temporary PostgreSQL produced one simulated send and one net reservation. Late writes left the original completion hash intact. | Same-key protection depends on the caller retaining the key. Separate keys and separate transfer tables do not deduplicate one another. |

## Remaining work

| Component | Priority | Status | Next verification or dependency |
| --- | --- | --- | --- |
| Payment execution, escrow, claims and refunds | P0 | In progress | Extend direct-send checks to end-to-end retry and reorg scenarios. Verify reconciliation after a process restart. |
| Sessions, account linking, approvals and recovery | P0 | Pending | Verify revocation, rotation, CSRF and account switching in isolated browsers. |
| Backend and bot controls | P1 | In progress | Check shared throttling and bounded retries across multiple instances. |
| Web controls and dependencies | P1 | Pending | Check CSP, uploads, access control and cache separation. |
| CCTP, Gateway and Morpho | P0 | Pending | Verify network-specific accounting, pending recovery and reorg handling. |
| Extension and communication privacy | P1 | In progress | Verify sender authorization, session teardown, attachment ownership and call membership. |
| Reliability | P1 | In progress | Exercise worker interruptions, health checks and alerting without live services. |
| Multisig migration, production DB and infrastructure, key rotation, deployment configuration and independent assessment | P0 | Deferred until pre-launch | Separate owner-managed work. |

## First batch verification

The focused web run passed 79 tests across six files covering amounts, refunds, payment PIN, CDP verification, CDP delivery and logging. These checks do not establish mainnet readiness.

- Frozen offline install, workspace typecheck, workspace build and extension production build passed. Lint reported 51 warnings and zero errors. Git diff whitespace check passed.
- Initial workspace run had two vault timeouts and a log regression failure while the test copy was being updated. Both vault suites and the amount suite passed together at the default timeout (51 tests). Final web run on stable sources with four workers and a 60-second test timeout passed 3,531 tests with 445 skipped in 329.47 seconds. Skipped tests remain unverified. No repository timeout settings changed.
- Local timing measured 189 ms for 10,000 synthetic log redactions after warm-up. This is a single local observation, not a service throughput estimate.
- **Blocked** - Foundry format, build and test checks. Windows failed to launch the installed forge.exe from both PowerShell and Node. No contract edits.
- No deployment, production DB changes, live transfers or credential-dependent integration checks. No UI components changed.

## Mainnet batch verification

- Ran the web suite with REQUIRE_DB_TESTS=1 on a disposable PostgreSQL 16.16 cluster restricted to loopback. Each database suite used its own migrated test database. The server was stopped after verification. No production connection was used.
- Full run with five workers and 60-second test and hook timeouts passed 3,983 tests in 406 files and skipped four tests. Three cron tests subsequently passed with Git's shell on PATH. The live X and Arc escrow test remains intentionally excluded.
- After the full run snapshot, the USDC race response was updated to return the original fee mode and gas units. The final snapshot passed 80 focused tests including PostgreSQL concurrency, replay metadata, approval binding and Base confirmation. Counts overlap. The entire suite was not rerun after that last adjustment.
- Frozen offline install, workspace typecheck, clean-copy lint (zero errors, 51 warnings), web production build and git diff whitespace checks passed. The first lint attempt included an unrelated temporary Chromium helper outside the repository. The final copy excluded that helper.
- **Blocked** - Windows Application Control blocked the installed Forge executable. Contract formatting, build and tests remain outstanding.
- Remaining launch gates include durable recovery and reorg handling, browser session and privacy checks, distributed overload testing, external integrations, the deferred production tasks and an independent assessment. Local tests do not certify production safety.

## Voice calls and extension 0.2.10

Local release candidate. Pair the website and extension changes for acceptance sync, caller labels and push cleanup. No production rollout or store submission was performed.

| Priority | Change | Files | Verification |
| --- | --- | --- | --- |
| High | Preserve accepted state and connected time on panel open. Ignore stale responses and avoid taking over extension media. | web call-context.tsx, active/route.ts, extension active-call-poller.ts, background.ts | Headless Chromium with synthetic calls at 390 and 1440 px, including a panel opened after answer. Timer showed 0:13 without another accept request. |
| High | Dismiss answered rings separately from hangups. Suppress delayed rings, expired actions and redundant missed-call push. Sweep stale alerts on extension wake. | web accept/route.ts, chat-calls.ts, notifications.ts, push-notifications.ts, public/sw.js, extension extension-push.ts, background.ts, fazer-sync.ts | Worker tests, extension tests and Chromium orb harness. The website can coordinate duplicate suppression through an open Fazer page. Separate push subscriptions can still both alert without a shared client. |
| High | Prefer current Fazer handles for calls, remove login-name fallback from chat and reset extension state on account change. | web chat-server.ts, chat-calls.ts, chat-calls.db.test.ts, extension background.ts, fazer-sync.ts, app-lock-key-wipe.test.ts | Local PostgreSQL deletion and same-email recreation using different IDs. Old profile, sent messages, calls and push subscription were removed. This does not test a production account or erase the other participant's own history, wallet recovery records or blockchain records. |
| Medium | Remove routine notification fetching from live call checks. | extension background.ts, active-call-poller.ts, verify-orb-incoming-call-sync-chromium.mjs | Final simulated wake with no Fazer tab used one active lookup. Whole harness recorded 14 active requests and one notification request across all scenarios. |

After incorporating main through #74, extension typecheck and 372 tests passed. The repeated Chromium harness recorded 13 active lookups and zero notification reads. Production ZIP contains 30 entries, version 0.2.10 and homepage https://fazer.pro. SHA256 83AFBD1AA296CD4A1134F24F7521A06841148F2BEDB85753AF6BA8D939C19E6B.

Before rollout, verify two-device audio and real push delivery on Mises with background suspension, offline recovery and both subscriptions. Measure concurrent call traffic and hosting usage before assuming capacity for 100,000 users. Local Chromium uses mocked endpoints.

Workspace typecheck and web production build passed. Lint reported 51 warnings and zero errors. Build logs included prerender connection() messages on unrelated routes. Full web run had 3,987 passes, one skip and one failure in the new push test. Moved the website notification signal from answer to actual display and extended the regression. Final focused run passed all 44 tests across push, call database and visibility polling. No second full run. Forge remains blocked by Windows Application Control.
