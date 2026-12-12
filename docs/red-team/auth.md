# Red Team: authentication, settings, Telegram Mini App, passkeys, sessions, extension, and AI tooling

Scope: settings mass assignment and security downgrades, PIN/TOTP guessing and replay, Telegram Mini App authentication, passkey step-up action binding, session/CSRF/open-redirect boundaries, browser-extension hijack/XSS, and AI-tool privilege boundaries. Regression proofs live in `apps/web/src/lib/red-team-auth.test.ts` and `apps/extension/src/red-team-extension.test.ts`.

Concurrency note: this workspace was shared with other red-team workers. Files outside the list below that appear modified in `git status` were not edited for this fragment.

## Executive result

Four exploitable or deployment-dangerous weaknesses were confirmed and fixed:

1. HIGH - A passkey approval for a settings change did not commit to App Lock fields. An approval captured for an otherwise approved settings payload could be replayed against a payload that disabled App Lock or extended its idle timeout.
2. HIGH - An existing Chat Lock PIN could be replaced without proving the current PIN. The overwrite returned 200 in the pre-fix route execution PoC. The same endpoint also allowed enough online guesses to make a 4-digit PIN practical to brute force.
3. MEDIUM - `PUT /api/settings` inherited `selectedNetworkMode` from the shared response schema and silently stripped all other unknown keys. Network mode could be changed through the wrong endpoint, bypassing the dedicated provisioning path, while silent stripping hid malformed or malicious clients. The schema is now strict and network mode is preserved by this route.
4. MEDIUM - The server-side extension API allowlist failed open when `ALLOWED_EXTENSION_IDS` was unset: every Chrome extension origin was trusted. It now fails closed unless explicit IDs are configured, with `*` available only as an intentional local-development override.
5. LOW - Telegram Mini App `initData` was a replayable bearer proof for one hour. The acceptance window is now ten minutes, matching the already hardened Telegram Login Widget lifetime.

No SQL migration is required. No database schema changed.

Operational requirement: production and preview deployments must set `ALLOWED_EXTENSION_IDS` to the comma-separated Chrome extension IDs that are allowed to use extension-only API proxy paths. `ALLOWED_EXTENSION_IDS=*` is for local development only.

## PoC and verification summary

### Pre-fix exploit evidence

The first execution of `apps/web/src/lib/red-team-auth.test.ts` produced 7 failures and 8 passes. The failing proof assertions were the intended exploit signals:

- Unknown, identity, role, and prototype-pollution keys were accepted and silently stripped by `settingsUpdateRequest`.
- `selectedNetworkMode: "testnet"` was accepted by the settings update schema.
- `actionHash()` was identical for App Lock enabled and disabled, and for a 30 minute versus 300 minute timeout.
- The passkey step-up route and settings verifier did not carry App Lock fields.
- Mini App `initData` older than ten minutes was accepted.
- A Chrome extension origin was allowed when no server allowlist was configured.

A separate baseline-only reconstruction temporarily restored the committed pre-fix Chat Lock route and ran only the route execution exploit. The result was:

```text
expected 200 to be 403
```

That is the exploit: a request with `{ action: "set", pin: "9999" }`, with no `currentPin`, successfully overwrote an existing lock PIN. The fixed source was immediately restored after the baseline run.

### Post-fix results

- `apps/web/src/lib/red-team-auth.test.ts`: 22/22 passed.
- `apps/extension/src/red-team-extension.test.ts`: 9/9 passed.
- Full extension node test run: 141/141 passed.
- TypeScript: `pnpm exec tsc --noEmit` in both `apps/web` and `apps/extension` passed.
- Targeted ESLint over the owned web files: 0 errors and 1 warning at `apps/web/src/lib/api/contract.ts:777` for `_dropped` in concurrently modified fund-claim code outside this fragment's changes.
- Targeted pre-existing web suites: 78/78 passed across passkey, payment PIN, canonical PIN/session freshness, settings-change, Telegram hardening, Telegram Web App, and TMA route tests.
- `settings.db.test.ts` and `tma-handoffs.db.test.ts` were invoked but skipped all 28 DB-backed tests because no test database was available in this workspace. They were not failures.

## Confirmed vulnerabilities and fixes

### 1. HIGH - Settings passkey action hash omitted App Lock downgrades

Pre-fix location:

- `apps/web/src/lib/step-up.ts` settings canonicalization omitted `appLockEnabled` and `appLockTimeoutMinutes`.
- `apps/web/src/app/api/passkey/step-up/route.ts` did not include those fields when creating the challenge.
- `apps/web/src/lib/settings.ts` did not include those fields when verifying the final mutation.

Exploit chain:

1. The victim approves a legitimate settings loosening with a passkey.
2. An attacker able to reuse the assertion in the victim's session submits a payload whose spending-limit fields match the approved action but whose App Lock fields are weaker.
3. Because neither field participated in `actionHash()`, the action hashes matched.
4. The attacker disables App Lock or raises the relock timeout to 300 minutes, making a stolen/unattended session useful for much longer.

This does not by itself remove payment verification, so it is not a direct fund-drain primitive. It is still a meaningful account-takeover persistence and security-downgrade primitive.

Proof:

- `apps/web/src/lib/red-team-auth.test.ts:64-87` now dynamically proves the hashes differ for both downgrade fields and statically proves both construction sites carry them.
- Pre-fix, the dynamic assertion failed because the hashes were identical.

Fix:

- `apps/web/src/lib/step-up.ts:43-44` adds the fields to the settings action type.
- `apps/web/src/lib/step-up.ts:88-89` commits both fields into the canonical string.
- `apps/web/src/app/api/passkey/step-up/route.ts:46-47` passes the exact requested values into challenge creation.
- `apps/web/src/lib/settings.ts:273-274` verifies against the exact resolved values before mutation.

Residual design note: the separate 2FA step-up token path is scoped to the broad `settings` action rather than an exact payload hash. It is single-use and server-consumed, so it is not the same replay primitive, but exact payload binding for PIN/TOTP step-up would be useful future hardening.

### 2. HIGH - Chat Lock PIN overwrite without current PIN, plus practical online brute force

Pre-fix location:

- `apps/web/src/app/api/chat/settings/lock-pin/route.ts` verified `currentPin` only if the attacker chose to provide it.
- The endpoint allowed 10 requests per minute per user.

Exploit chain:

1. Attacker uses a stolen session or another same-account request capability.
2. Attacker posts `action: "set"` with a new PIN and omits `currentPin`.
3. The pre-fix conditional did not run at all when `currentPin` was absent, so the existing scrypt hash was overwritten.
4. The attacker now knows the replacement PIN and can open the victim's locked-chat surface.

Independently, a 4-digit Chat Lock PIN had at most 10,000 possibilities. At 10 guesses per minute, exhaustive search took under 17 hours worst case, with no escalating lockout.

Proof:

- `apps/web/src/lib/red-team-auth.test.ts:259-319` executes the real route handler with mocked boundaries.
- Against the restored pre-fix route, omitting `currentPin` returned 200 instead of 403 and inserted the replacement hash.
- After the fix, both omitted and incorrect current PINs return 403 and perform no write; the correct current PIN returns 200 and performs exactly one write.

Fix:

- `apps/web/src/app/api/chat/settings/lock-pin/route.ts:17-25` makes every variant strict.
- `apps/web/src/app/api/chat/settings/lock-pin/route.ts:38` reduces the fixed per-user window to 5 requests per 15 minutes.
- `apps/web/src/app/api/chat/settings/lock-pin/route.ts:77-86` requires and verifies `currentPin` whenever a PIN already exists.

No schema migration was needed because the lockout is enforced by the existing rate-limit infrastructure rather than new columns.

### 3. MEDIUM - Settings update schema silently stripped unknown keys and accepted network-mode control

Pre-fix location:

- `apps/web/src/lib/api/contract.ts` defined `settingsUpdateRequest` with non-strict extension of `settingsSchema`.
- `apps/web/src/app/api/settings/route.ts` copied `rest.selectedNetworkMode` into the update.

Assessment:

- `role`, `userId`, `__proto__`, and similar attacker keys did not reach the database because the route explicitly mapped known fields. This was not a direct ORM mass-assignment exploit.
- The schema still silently stripped them, hiding attack/client bugs.
- More importantly, `selectedNetworkMode` was a known schema key inherited from the response shape. `PUT /api/settings` could therefore switch network mode through a path that did not perform the dedicated endpoint's provisioning flow, and network-mode changes were not part of the weakening analysis.

Proof:

- `apps/web/src/lib/red-team-auth.test.ts:47-62` dynamically submits unexpected identity/role/prototype-pollution keys and `selectedNetworkMode` to the actual schema.
- Pre-fix, both assertions failed because parsing succeeded.

Fix:

- `apps/web/src/lib/api/contract.ts:381-394` omits `selectedNetworkMode` from the update schema and applies `.strict()`.
- `apps/web/src/lib/api/contract.ts:402-407` also makes the profile-privacy approval schema strict.
- `apps/web/src/app/api/settings/route.ts:136` now preserves the current network mode. Only `/api/settings/network-mode` may change it.
- `apps/web/src/lib/api/contract.ts:304-321` makes the settings step-up action schema strict and adds the exact App Lock inputs needed for binding.

### 4. MEDIUM - Extension-only server API access failed open without extension IDs

Pre-fix location:

- `apps/web/src/proxy.ts` returned true for every `chrome-extension://` origin when `ALLOWED_EXTENSION_IDS` was unset.

Exploit chain:

1. A victim installs a malicious or compromised Chrome extension with broad host access.
2. That extension legitimately originates requests as `chrome-extension://<its-id>`; a website cannot forge this origin, but another extension does not need to forge it.
3. With no configured server-side allowlist, the malicious extension was treated as Fazer's extension and could use extension-only read/proxy paths with the victim's browser cookies.
4. Payment execution still requires fresh PIN/passkey verification, but sensitive reads and security-adjacent mutations should never have been exposed to every extension.

Proof:

- `apps/web/src/lib/red-team-auth.test.ts:225-242` constructs a real `NextRequest` to an extension-proxied mutation with a `chrome-extension://` origin and no configured allowlist.
- Pre-fix, `proxy()` returned undefined, meaning the request was allowed through. Post-fix, it returns 403.

Fix:

- `apps/web/src/proxy.ts:6-16` now fails closed for absent/empty configuration, accepts exact configured IDs, and requires an explicit `*` for local development.

### 5. LOW - Mini App initData had a one-hour bearer replay window

Pre-fix location:

- `apps/web/src/lib/telegram.ts` accepted Mini App `auth_date` values up to one hour old.

Assessment:

- Telegram's HMAC construction itself was implemented correctly: wrong bot tokens, tampered user fields, malformed hashes, and future timestamps were rejected.
- Nevertheless, `initData` is a bearer proof. A one-hour lifetime unnecessarily increases the value of copies exposed through logs, analytics, browser extensions, or a compromised client.
- The TMA exchange is additionally single-use and Telegram-user-bound, which prevents this from being a standalone account-takeover primitive in the tested flow.

Proof:

- `apps/web/src/lib/red-team-auth.test.ts:175-205` signs real Telegram-compatible test vectors, then verifies correct acceptance, wrong-key rejection, tampering rejection, future rejection, and the ten-minute boundary.
- Pre-fix, a 10-minute-plus-one-second-old proof was accepted.

Fix:

- `apps/web/src/lib/telegram.ts:366-400` reduces `INIT_DATA_MAX_AGE_S` to ten minutes and updates the verification contract.
- `apps/web/src/lib/telegram-web-app.test.ts` was updated to the new boundary.

## Attack vectors tested and found resistant

### Payment PIN and TOTP

Status: RESISTANT in the reviewed payment/MFA paths.

Evidence:

- `/api/auth/2fa/verify/pin` and `/api/pin/verify` key verification buckets by both client IP and victim user ID. The IP parser trusts validated `x-real-ip` and ignores freely rotating `x-forwarded-for` values.
- `apps/web/src/lib/red-team-auth.test.ts:89-99` dynamically proves XFF rotation collapses to the same `unknown` bucket and regression-checks the per-user keys.
- `approval-password.ts` serializes attempts with `for update`, stores failures per user, and applies escalating lockouts.
- `apps/web/src/lib/red-team-auth.test.ts:101-106` regression-checks the serialized per-user update and lockout path.
- `apps/web/src/lib/red-team-auth.test.ts:108-116` computes a real TOTP for a fixed 30-second step, verifies it once, and proves the same code is rejected as replayed when the server has already consumed that step.

### PIN lifecycle, passkey registration, account deletion, and session revocation

Status: RESISTANT for the tested account-takeover paths.

Evidence:

- `apps/web/src/lib/red-team-auth.test.ts:119-158` regression-checks the lifecycle guards below.
- Initial PIN creation requires a fresh authenticated sign-in and rejects accounts that already have a PIN/password. PIN change requires the current PIN and inherits the same serialized five-guess lockout as payment verification.
- PIN reset requires either a single-use email OTP or a fresh passkey assertion for the `password` action. A reset stores a 24 hour outbound-transfer cooldown and sends a security alert, limiting the value of a successful reset.
- Better Auth passkey registration and deletion routes are gated by `POST /api/passkey/grant`. Starting registration checks for a grant; completing registration or deleting a passkey atomically consumes the newest unused grant, so one approval cannot register or remove multiple passkeys.
- Account deletion requires the exact textual confirmation plus the Payment PIN or legacy password, uses the same lockout-checked secret verification, refuses wallets with meaningful balances or active escrow, serializes deletion against payment creation with an advisory transaction lock, deletes dependent account rows, and expires both session-cookie names.
- Session revocation is scoped by `user.id`, never exposes tokens or full IP addresses, and refuses to revoke the caller's current session through the device-management endpoint.

Residual hardening note: passkey grants are bound to the generic `passkeys` action rather than to a future credential public key or a specific deletion target. This does not create a no-interaction exploit because a fresh approval is still required, but target-specific deletion binding would be stronger.

### Passkey challenge handling

Status: RESISTANT for core challenge replay, origin/RP validation, user verification, action mismatch, and credential ownership. The only confirmed gap was the settings-specific App Lock binding described above.

Evidence:

- `apps/web/src/lib/red-team-auth.test.ts:207-223` regression-checks atomic consume-before-verify ordering, single-use constraints, expected origin/RP ID, mandatory user verification, stored counter use, and timing-safe action comparison.
- The pre-existing `passkey.test.ts` suite passed as part of the 78/78 targeted suite run.

### Telegram Mini App handoff and exchange

Status: RESISTANT for forgery, wrong-bot signatures, user tampering, cross-user exchange, malformed codes, and replayed exchange codes.

Evidence:

- `apps/web/src/lib/red-team-auth.test.ts:175-205` performs cryptographic positive and negative tests.
- `consumeHandoff` requires the code hash, matching Telegram user ID, bound user, unexpired row, and unused row in one conditional update.
- The pre-existing TMA route suite passed.
- DB-backed handoff tests were invoked but skipped because no test database was available.

### CSRF and open redirects

Status: RESISTANT for the tested sign-in `next` redirect and normal cross-site mutation boundary.

Evidence:

- `apps/web/src/lib/red-team-auth.test.ts:244-256` rejects absolute external URLs, protocol-relative URLs, backslash variants, `javascript:`, and nested external `next` values while preserving a legitimate internal send path.
- Fetch Metadata enforcement runs before API routing in `proxy.ts`.

Boundary observation, not counted as exploitable: `/api/notifications/latest` can decline a call through a GET query when `x-fazer-orb-action: decline` is present. A cross-site form cannot set that header, and a credentialed cross-site fetch requiring that header is preflighted, so no CSRF exploit was demonstrated. It is still preferable to move this mutation exclusively to the existing POST call-control endpoint in a future cleanup.

### Browser extension hijack and XSS

Status: RESISTANT in the reviewed extension code. No exploitable hijack or XSS vector was confirmed.

Evidence in `apps/extension/src/red-team-extension.test.ts`:

- Lines 12-31: API proxy endpoint allowlist rejects traversal, encoded separators, arbitrary settings/PIN endpoints, absolute URLs, protocol-relative URLs, dangerous methods, and suffix confusion.
- Lines 33-41: the privileged background listener has a same-runtime sender gate before dispatch.
- Lines 43-56: website origin checks use exact parsed origins; internal open-url messages reject external, protocol-relative, and backslash paths.
- Lines 58-67: frame bridges require both exact `event.source` and exact origin.
- Lines 69-80: production `.ts` files have no attacker-controlled `innerHTML` assignment. The only assignment is the static trusted Fazer SVG constant.
- Lines 82-92: platform handle validation rejects XSS-shaped handles.
- Lines 94-102: notification and peer labels use `textContent`.
- Lines 104-110: test hooks are gated out of production builds.

The full extension suite also passed 141/141.

### AI prompt-injection and money-moving tools

Status: NOT PRESENT / RESISTANT BY ABSENCE.

A repository-wide search found no server-side LLM invocation, AI SDK use, tool-call dispatcher, model client, or payment-execution AI tool in `apps/web` or `apps/extension`. The `/api/chat` implementation is user-to-user messaging/calls/settings, not an AI assistant.

Evidence:

- `apps/web/src/lib/red-team-auth.test.ts:321-329` regression-checks that the conversation message route contains no `streamText`, `toolCall`, transfer execution, or broadcast capability.

Because no AI money-moving tool exists, there was no AI tool approval boundary to exploit. If one is introduced, it must inherit the same immutable action binding and fresh passkey/PIN verification rules as other payment execution paths.

## Files created for red-team proof

- `apps/web/src/lib/red-team-auth.test.ts`
- `apps/extension/src/red-team-extension.test.ts`
- `docs/red-team/auth.md`

## Files intentionally changed for fixes or test maintenance

- `apps/web/src/app/api/chat/settings/lock-pin/route.ts`
- `apps/web/src/app/api/passkey/step-up/route.ts`
- `apps/web/src/app/api/settings/route.ts`
- `apps/web/src/lib/api/contract.ts`
- `apps/web/src/lib/settings.ts`
- `apps/web/src/lib/step-up.ts`
- `apps/web/src/lib/telegram.ts`
- `apps/web/src/proxy.ts`
- `apps/web/src/lib/telegram-web-app.test.ts` - updated for the intentional ten-minute Mini App proof lifetime.
- `apps/web/src/lib/settings-change.test.ts` - corrected a stale expectation for already-present App Lock draft defaults.

No `.tsx`, `.jsx`, or `.css` file was modified, so the design-system component registry did not apply.

## Remaining risks and recommendations

1. Configure `ALLOWED_EXTENSION_IDS` before deployment. Without it, extension-specific proxy functionality now correctly refuses access rather than trusting every extension.
2. Consider exact payload binding for the broad 2FA `settings` step-up token. It is single-use, so this is hardening rather than a confirmed exploit.
3. Move the decline-call side effect out of the GET notifications endpoint in a future cleanup.
4. Run the skipped DB-backed settings/TMA tests with `TEST_DATABASE_URL` in CI or a staging database before release.
5. Keep passkey challenge TTL at three minutes or lower, and do not broaden the strict API schemas without a corresponding red-team regression update.
