# Security

How Fazer keeps money safe on Arc testnet, what must change before mainnet, and what to do when something goes wrong.

## Trust model

- **Infrastructure providers hold the keys.** On Base mainnet every user wallet is a Coinbase CDP smart account whose keys live inside Coinbase's infrastructure; on Arc testnet every wallet is a Circle developer-controlled wallet. Signing happens inside the provider on the backend's request, after the user authenticates and passes step-up verification - neither users nor Fazer hold a raw private key. Users therefore depend on the Service and the providers to transact, which the terms must say plainly (#34).
- **The escrow trusts one claim signer.** `DotsPayEscrow` releases a deposit to any address the backend's claim signer approves. Whoever holds that key can redirect every held deposit within its 15-minute signature windows. Protecting it is the most important item below.
- **A linked account claims only into its own wallet.** Linking proves an account with its platform's sign-in, made by the signed-in Google user in the same browser, and payments to a linked account then land straight in that user's wallet. So what was held for the account before the link claims into that same wallet with no fresh sign-in (`/api/claim/linked`, #121), and anywhere else still needs a claim session. Both ways run the same checks and share one daily cap per account.
- **The escrow owner** can pause payments, deposits and claims (never refunds), rotate the claim signer and the treasury, and change the token allowlist. It cannot move funds.
- **Fees are capped on-chain** at 1% (`MAX_FEE_BPS`), whatever the backend asks.

## X-linked wallet addresses on profiles

`/api/public/x-profile` intentionally returns a linked profile's Base/Arc wallet addresses - public sender verification is the point of the X integration - hidden only when the owner enables Private Mode; `walletPublic` does not gate this surface (it governs send receipts and the on-Fazer wallet view).

## Farcaster recipients

A payment can go to a Farcaster username as well as an X handle (#84).

- **The FID is what's paid.** At send time Fazer reads the FID for the username from Farcaster's name registry (fnames.farcaster.xyz), where every name is a transfer signed by the account's custody address, and keys the deposit `keccak256("farcaster" ‖ FID ‖ salt)`. The name and photo shown to the sender come from Farcaster's public API and must be for the same FID, or the payment is blocked.
- **Claims need a Sign In with Farcaster.** The sign-in is bound to the browser that started it by a cookie, carries a fresh nonce, is single use, and expires in 10 minutes. Fazer checks the signed message against this site's domain and the address Farcaster records for the FID on OP Mainnet (`@farcaster/auth-client`). Only then does it open a claim session for the FID.
- **Linking needs its own sign-in.** A Farcaster account links to a Fazer user, so payments to it land in that user's wallet at once, only through a Sign In with Farcaster made for linking: started by the signed-in user, in the same browser, and finished while they're still the one signed in (`farcaster-link.ts`). A claim sign-in never links, even right after a claim: it proves the account to whoever holds the browser for 30 minutes, which on a shared computer needn't be the person signed in to Fazer. Each kind of sign-in has its own purpose and cookie, so neither can finish the other.
- **An outage never decides a sign-in.** The signature is checked on OP Mainnet and the account is read from the name registry before a sign-in is used up; if either doesn't answer, the sign-in stays for the next poll, rather than failing it or recording an account with no age, which would refuse its claims. One Farcaster account per Fazer user and one Fazer user per Farcaster account; unlinking keeps the row for the audit trail.
- **X and Farcaster stay apart.** The different key prefixes mean an X user ID and an equal FID never share a deposit, every claim query matches the platform as well as the ID, and every link lookup in `identities` matches the platform as well as the ID, so an X user ID is only ever found among X links and an FID among Farcaster links (a test pins both). OAuth sign-ins are bound to their platform too: X's callback can't finish another platform's sign-in.
- **The same claim checks apply:** the minimum account age is dated by the FID's first name in the registry, and the daily claim cap counts per platform and account.
- **What Fazer trusts:** the name registry for which FID a username belongs to at send time, and OP Mainnet for which address controls a FID at claim time. A compromised registry could send new payments to the wrong FID; it can't move money already held.

## GitHub recipients

A payment can go to a GitHub username too (#99).

- **The numeric user ID is what's paid.** At send time Fazer reads the username's ID from GitHub's users API, and that ID stays the same through renames. The deposit is keyed `keccak256("github" ‖ id ‖ salt)`. Organisations can't sign in, so they can't be paid.
- **Claims and links need a GitHub sign-in** through the shared OAuth flow (`oauth.ts`): a browser-bound cookie, state, PKCE, single use, 10 minutes, and the same Google user for a link. The OAuth app asks for no scopes, Fazer reads the account from `GET /user`, and it revokes the token straight after.
- **The same claim checks apply:** the minimum account age is dated by GitHub's `created_at`, and the daily claim cap counts per platform and account.
- **What Fazer trusts:** GitHub's API, for which ID a username belongs to at send time and which account signed in at claim time.

## Discord recipients

A payment can go to a Discord user too (#101).

- **The user ID is what's paid, and what senders give.** Discord can't look anyone up by username, so the send page takes a Discord user ID, which the Fazer bot fills in: `/pay @someone 10` answers the sender, privately, with a link to the send page for that ID and amount. The bot moves no money and holds no secret beyond its token; the payment is confirmed on the site, with the sender's limits and passkey. The deposit is keyed `keccak256("discord" ‖ id ‖ salt)`.
- **What the sender sees comes from Discord, by ID,** read with the bot's token at send time and never from the link, so a link dressed up as someone else's still shows whose account it pays. Fazer shows the account's unique username (its ID, for an account still on a legacy name) and the display name only as a name. Bots can't sign in, so they can't be paid.
- **The bot's endpoint only answers Discord.** Every interaction must carry an Ed25519 signature, by the application's public key, of its timestamp and body, from the last five minutes; anything else gets a 401 before the body is parsed. Its answers are seen only by whoever used the command and mention nobody.
- **Claims and links need a Discord sign-in** through the shared OAuth flow (`oauth.ts`): a browser-bound cookie, state, PKCE, single use, 10 minutes, and the same Google user for a link. Fazer asks for the `identify` scope only (no email, servers or messages), reads the account from `GET /users/@me`, and revokes the token straight after.
- **The same claim checks apply:** the minimum account age is dated by the creation time every Discord user ID carries, and the daily claim cap counts per platform and account.
- **What Fazer trusts:** Discord's API, for which account an ID is at send time and which account signed in at claim time, and Discord's signature on every command the bot answers.

## Telegram recipients

A payment can go to a Telegram user too (#103).

- **The user ID is what's paid, and what senders give.** The Bot API can't look anyone up by username, so payments start from the Fazer bot: in a group, the sender replies to the recipient's message with `/pay 10`, and the bot sends the sender, privately, a link to the send page for that person's ID and the amount. If it can't message the sender yet (they never started it), it says so in the group, without the payment. The bot moves no money; the payment is confirmed on the site with the sender's limits and passkey. The deposit is keyed `keccak256("telegram" ‖ id ‖ salt)`.
- **What the sender sees comes from Telegram, by ID,** read with the bot's token at send time (`getChat`, which answers for people the bot has seen), never from the link. Fazer shows the username, or the ID for someone without one, and the name only as a name. No photo: Telegram's photo links carry the bot token. The bot refuses bots, Telegram's own service account, messages posted as a group or channel, and paying yourself.
- **Someone the bot hasn't met, but who linked Telegram to Fazer,** is found by that link instead (#125): the username stored when they linked it, and the payment lands in their wallet as for any linked account. The link was proven by Telegram's signed ID token, the proof claims rely on. This applies only where people are paid by permanent ID; a username elsewhere can change hands, so other platforms keep their own lookup. A Telegram outage is never read as "not found", so it never falls back.
- **The webhook only answers Telegram.** Every update must carry the secret the webhook was registered with (`X-Telegram-Bot-Api-Secret-Token`, compared in constant time); anything else gets a 401. Messages are plain text, so no name is ever read as markup.
- **Claims and links need Log in with Telegram** (OpenID Connect) through the shared OAuth flow (`oauth.ts`): a browser-bound cookie, state, PKCE, single use, 10 minutes, and the same Google user for a link. Fazer asks for `openid profile` only (no phone number, no permission to message them). The ID token's signature is checked against Telegram's published keys (RS256 or ES256, by key ID), along with `iss`, `aud` and `exp`, and its `id` claim is the user ID.
- **No account age.** Telegram says nothing of when an account was made, so the claim's minimum account age is skipped for Telegram (decided for #103): its payments go by permanent ID to the person the sender replied to, so a new account can't squat on them. The daily claim cap still counts per platform and account.
- **What Fazer trusts:** the Bot API, for who an ID is at send time and for who the sender replied to, and Telegram's signature on the ID token at claim and link time.

## Pay from X replies

Someone on Fazer can pay by replying on X (#117): with the switch on, a reply of `@<bot> 5` to a post pays its author 5 USDC. Unlike every other send, no Fazer session approves it: the X post itself is the instruction. So:

- **It's off until the user switches it on, with an approval** (their passkey or password), and only with a linked X account. Replies posted before it was switched on never pay. Switching it off needs nothing.
- **The sender is X's record of who wrote the reply**, the numeric author ID from X's API, matched to an active linked identity. The recipient is the author of the post it answers, by ID; their username is looked up again before paying and must still be them.
- **A reply sends at most the approval threshold** (10 USDC by default), within the daily limit, through the same `createPayment` checks as the website. X can't ask for an approval, so a bigger amount is refused.
- **Each reply pays once.** A queue row per post ID, and an idempotency key derived from it. Edits (a new post ID after the original's in the edit history), quotes and reposts never pay, and neither does a reply more than a day old.
- **Only a typed mention counts.** X adds the accounts of the post being answered to the start of a reply. So a thread whose post is by the bot or mentions it never pays: a mention there may be one X added. Elsewhere, the amount must be the one word right after the one `@<bot>`.
- **The bot can't be made to spend.** It reads its mentions with the app's bearer token and replies only to people who switched this on, at most five refusals a day each. That matters because X charges per post. Its replies carry no links, and its OAuth 1.0a token can post as the bot but can't move money.
- **Claims work as for claim by reply.** A recipient not on Fazer claims on the site, or by replying in that thread with an address: the claim-by-reply worker reads only their replies there. The claim abuse checks still apply.

The risk that remains: whoever takes over a sender's X account while the switch is on can send up to the approval threshold per reply, within the daily limit, until the switch is turned off or the account is unlinked.

## Approvals: passkeys and the password

A payment above the threshold, a looser setting, a new password and a change of passkeys each need an approval (#122): a passkey step-up for exactly that action, or the user's password (`approvals.ts`). The password exists because a passkey made on one device often isn't on the next, and some devices have none. So:

- **Everyone sets one**, after their wallet is made, before anything else. A passkey is optional.
- **Only a slow hash is kept**: Better Auth's scrypt, salted. The password never signs anyone in; Google does.
- **Guessing is slow.** Five wrong guesses in a row lock it for 15 minutes, then an hour, 4 hours, and a day each round after (`lockMinutes`). Guesses are checked one at a time per user, so requests sent together can't each get a free try.
- **Changing it needs the current one or a passkey.** A first password needs a passkey's approval when there is a passkey, and otherwise a Google sign-in from the last day, as Better Auth asks before a first passkey.
- **A forgotten one** is replaced with a passkey's approval. Without a passkey, a Google sign-in from the last 15 minutes starts a reset, and the new password can be set only 24 hours later. Every page shows a reset under way, and anyone signed in can cancel it, so the person has a day to notice one they didn't start.
- **Passkeys are approvals too**, so adding or removing one needs a grant from an approval given in the last 5 minutes (`/api/passkey/grant`). Better Auth's passkey routes take no approval of their own, so a hook in `auth.ts` checks for the grant.
- **Inside another site's frame, only a passkey approves**, since that page could draw a password box of its own over Fazer's. There, the wallet sends a payment or change that needs the password to Fazer's own page instead, so people never learn to type it on x.com.

The risk that remains: whoever controls the user's Google account can start a reset and, a day later, set a new password, unless the user sees the reset and cancels it. There's no email about it yet.

## The wallet on X

The extension's floating button opens the wallet right on x.com: a card in X's page that frames an extension page (`float.html`), which frames the website's `/panel`. X's page, or another extension running there, can't read either frame or pass for the extension, but it can cover, fade or move the card to fake a click. So:

- **Only `/panel` may be framed by x.com** (`frame-ancestors` in `next.config.ts`); every other page only by Fazer and extensions.
- **Every payment sent from inside another site needs a passkey**, whatever the amount, and only a passkey: the password doesn't approve there. The site knows it's inside x.com from Chrome's ancestor origins, which the page around it can't change, and sends `onAnotherSite`; the server then requires a step-up for that exact payment (`authorizeSpend`'s `alwaysPasskey`).
- **Send only works while it's in plain view**, as IntersectionObserver v2 reports it: nothing drawn over it, full opacity, no transforms or filters, for half a second (`use-in-plain-view.ts`). The splash in `float.html` ends `visibility: hidden` for the same reason.
- **The session cookie, the claim-session cookie and the Farcaster sign-in cookies are `SameSite=None`** (Better Auth's other cookies and the X sign-in flow cookie stay Lax), so they reach the framed site: the wallet, its Claim tab and its Settings. It therefore no longer stops cross-site requests: `src/proxy.ts` refuses every `/api` request another site starts, by its Fetch Metadata headers, or its Origin where a browser has none (`fetch-metadata.ts`). Better Auth keeps its own origin check.

Limits: with third-party cookies blocked, the wallet on X is signed out (the toolbar popup still works). Claims and settings changes there aren't held to plain view: a claim only pays the claimer, and raising a limit already needs a passkey there.

## Framed wallet surfaces and anti-clickjacking

The extension frames Fazer's `/panel` and `/verify/[intentId]` on other sites, so the framing story is layered, and each layer covers what the others cannot:

- **`frame-ancestors 'self' chrome-extension: https:`** in the CSP is a host allowlist, not a blocklist: Fazer pages frame only inside Fazer itself, inside a browser extension, or on another https site where the money surfaces (send, verify) deliberately run with extra defenses. The CSP cannot pin specific extension IDs - scheme-only matching for `chrome-extension:` is a documented platform limitation - so extension trust is enforced in code instead: the bootstrap/`postMessage` bridge, the framing detection and the server edge all pin the exact configured Fazer extension IDs (`FAZER_EXTENSION_IDS`, failing closed when unset in production), and any other extension origin is treated as a hostile outer frame.
- **IntersectionObserver v2 (`useInPlainView`)** gates every execution control on framed money surfaces: the review/verify buttons only arm while the browser itself reports the element fully visible and unoccluded, so an outer page cannot overlay, shrink or opacity-trick the click. Framed direct sends additionally require a passkey at any amount, passkey-only step-up (no PIN/password fallback inside the frame), and non-passkey users are hard-blocked toward the top-level Continue on Fazer escape.
- **Intent-bound verification**: every execution needs a fresh server-side check bound to the exact intent - a single-use WebAuthn assertion or the 6-digit Payment PIN verified against the immutable recipient/amount/asset/chain/fee snapshot - never the session cookie alone. `/verify/[intentId]` keeps its intent-bound PIN fallback inside the same isolated iframe; direct framed sends do not.
- **Floating orb**: the extension's orb is host-page DOM by design, so its controls reject untrusted (`isTrusted === false`) events, call acceptance needs a genuine pointer gesture within bounds, a tamper watch tears the orb down when the host page manipulates it into an invisible-but-clickable state, and activity probes exist only in non-production builds.

## Secrets

| Secret | Where it lives on testnet | Who can do what with it |
| --- | --- | --- |
| `CLAIM_SIGNER_PRIVATE_KEY` | server env | Approve any escrow claim. **Moves to a KMS before mainnet.** |
| `CIRCLE_API_KEY`, `CIRCLE_ENTITY_SECRET` | server env | Sign transactions from every testnet user wallet and the relayer wallet. |
| `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET` | server env | Sign transactions from every mainnet user smart account through Coinbase CDP. |
| Escrow owner key | a deployer keystore (`cast wallet`) | Pause, rotate signer and treasury. **Becomes a multisig behind a timelock before mainnet.** |
| `BETTER_AUTH_SECRET` | server env | Forge sessions. Rotating it signs everyone out. |
| `CLAIM_LINK_SECRET` | server env | Recompute claim-link tokens. Rotating it breaks links already shared. |
| `X_CLIENT_SECRET`, `X_BEARER_TOKEN` | server env | Act as the Fazer X app. |
| `X_CONSUMER_SECRET`, `X_BOT_ACCESS_TOKEN_SECRET` | server env | Post on X as the Fazer bot. Can't move money: replies pay only from the authors' own wallets. |
| `CRON_SECRET` | server env and scheduler | Trigger worker passes (harmless but costly). |
| `GOOGLE_CLIENT_SECRET` | server env | Act as the Fazer Google OAuth client. |

Rules that already hold: secrets are read on use and fail closed when missing (no fallbacks); each feature reads only its own group (`env.ts`); logs redact secret-named fields and scrub key- and token-shaped strings from messages (`log.ts`); tokens that must be compared (sessions, flows, claim links) are stored only as SHA-256 hashes.

## Before mainnet

Wave 3 added `lib/hot-keys.ts` (claim-signer provider seam, address pins, hot-key audit and opt-in cron alerts). Operational details: `docs/runbooks/mainnet-hot-key-custody.md`.

1. **Claim signer in a KMS.** Generate a secp256k1 signing key inside AWS KMS (`ECC_SECG_P256K1`, `SIGN_VERIFY`) or GCP Cloud KMS (`EC_SIGN_SECP256K1_SHA256`) so the private key never exists outside the HSM. Wrap it as a viem custom account whose `signTypedData` hashes the EIP-712 claim locally, asks KMS to sign the digest, and converts the DER signature to `r, s, v` with low-s normalisation. Grant the web app's runtime role `kms:Sign` on that one key only, and alert on any other caller. Deploy it with `setClaimSigner(<kms address>)`; the old key stops working at once (`test_admin_rotatedSignerInvalidatesOldKey`).
2. **Escrow owner as a multisig behind a timelock.** Transfer ownership (two-step: `transferOwnership`, then `acceptOwnership`) to a Safe that acts through a timelock, so a signer or treasury change is visible for a delay before it takes effect. Keep a separate fast path for `pause()`, which can only stop payments, deposits and claims, never refunds.
3. **Circle entity secret** in a secrets manager, never in env files, with the recovery file stored offline.
4. **An audit of `DotsPayEscrow`** (Circle audit funding is requested, #9).

## Monitoring

Each worker pass (`/api/cron/payments`, every minute) alerts on payments pending for over 10 minutes, escrow deposits no payment accounts for, and an escrow balance outside what held payments explain (`alerts.ts`; set `ALERT_WEBHOOK_URL`). Payments only become final when the matching event is on-chain, and the indexer repairs the database from the chain.

## Incident runbook

**Claim signer key exposed or suspected.** Call `pause()` from the owner at once (stops payments, deposits and claims; refunds keep working), generate a new signer, `setClaimSigner(new)`, rotate `CLAIM_SIGNER_PRIVATE_KEY`, then `unpause()`. Reconcile: compare `Claimed` events since the exposure against signed claims in `payments`.

**Circle credentials exposed.** Rotate the API key and entity secret in the Circle console, pause the escrow if relayed claims look wrong, and review Circle's transaction history for the window.

**Escrow balance alert.** If the balance is **below** what held payments need, pause and investigate before anything else: funds left the escrow without a matching payment. If it is **above**, look for deposits the indexer reports as orphans (a payment that failed in the database but landed on-chain is repaired automatically; anything else needs a person).

**Stuck payments alert.** Check the payment's `failure_reason` and its Circle transaction; the worker retries submission up to 5 times and then marks it failed, which frees the sender's balance and limit.

**A user's X or Farcaster account is compromised.** Per the terms, the user bears the loss. Unlinking it (Settings) stops new payments to it landing in their wallet, and stops replies on X paying from their wallet; claims by reply are off unless a payment's sender switched them on for that payment; claims need an X account at least `CLAIM_MIN_X_ACCOUNT_AGE_DAYS` old and are capped at `CLAIM_MAX_PER_DAY`.
