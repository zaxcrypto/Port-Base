> **Archived v1 (Historical Dots Pay - Arc Testnet):** This document captures the initial Oct 2026 Arc-testnet-only scope and is kept for historical context only. Do not use it as the current Fazer specification. For current system architecture, see `README.md` and `AGENTS.md`; for active standalone milestone specs, see `docs/specs/README.md`.

# Dots Pay PRD - Arc testnet

Oct 10, 2026 · Vasanth

> Exported from the team doc. Edit the doc first, then re-export here so the two stay in sync.

Dots Pay lets anyone send funds to an X handle, and the handle's owner claims them by proving they own that X account. Every user gets a Circle developer-controlled wallet behind a Google login, so no one handles private keys. The website does everything; the Chrome extension is a shortcut to it. The first release runs on Arc testnet only. This PRD follows the flow walkthrough call of 2026-10-10.

## The flow

A sender needs only a Google login; a recipient needs only to prove they own the X account.

```mermaid
flowchart TD
  login["Google login<br/>on the website or the extension"] --> wallet["Wallet created<br/>Circle signs on the backend"]
  wallet --> link["Link X<br/>Discord and Instagram later"]
  link --> limits["Set limits<br/>daily cap, passkey over $10"]
  limits --> send["Send to @handle<br/>from the Dots wallet"]
  send --> onDots{"Recipient on Dots?"}
  onDots -- yes --> direct["Their wallet<br/>lands at once"]
  onDots -- no --> escrow["Escrow on Arc<br/>held under the X user ID"]
  escrow -- "unclaimed, 1 to 30 days" --> refund["Back to the sender"]
  escrow -- recipient claims --> web["Claim on the website<br/>authorise X, then a new wallet or any address"]
  escrow -- recipient claims --> reply["Reply on X<br/>with a wallet address, if the sender allowed it"]
  web --> paid["Paid out<br/>Dots pays the gas"]
  reply --> paid
```

Payments to someone already on Dots land in their Circle wallet at once. Anyone else's wait in escrow under their X user ID until claimed, or go back to the sender when the time the sender picked runs out.

## What we build for Arc testnet

Four parts ship first: the website, the backend with Circle wallets, an escrow contract on Arc testnet, and the Chrome extension.

| Part | What it does |
| --- | --- |
| Website | Google login, wallet creation, X linking, send, claim and security settings. Every function lives here, because the Chrome Web Store can remove crypto extensions. |
| Backend | Stores accounts and linked socials. Holds the Circle API key and entity secret from the Circle developer console, and asks Circle to sign every transaction, so neither the user nor Dots holds a private key. |
| Escrow contract | Holds funds sent to X accounts that have no Dots profile, under the X user ID. Releases them on a verified claim and returns them to the sender once the time the sender picked (1 to 30 days) runs out. |
| Chrome extension | Optional. A floating button on X, like Grok's, opens a pop-up panel with Send and Claim. Same Google account as the website. |

**Security settings** (per user, enforced by Dots before it asks Circle to sign)

- A daily spending limit.
- A passkey threshold: payments above it ($10 by default) need a passkey; smaller ones go through without one, so agents can pay later.
- On each payment to someone not on Dots: how long it waits before it can come back (1 to 30 days, 7 by default), and a switch for claiming by X reply (off by default, so claims happen only on the website unless the sender allows it).

## Money rules

Funds go straight to a recipient who is already on Dots; for everyone else they wait in escrow under the X user ID for the time the sender picks, 1 to 30 days.

- **Recipient on Dots** (profile set up, X linked): funds land in their Circle wallet at once.
- **Recipient not on Dots:** funds go into the escrow contract under that X account's user ID.
- **Claim on the website:** the recipient opens Claim and authorises X to prove ownership; Dots shows the funds for that X user ID. They claim into a new Dots wallet (Google login) or paste an external address.
- **Claim by X reply:** the recipient replies to the payment post with a wallet address, and Dots pays out once it confirms the reply came from that X account. Public replies spread the word. It is off by default; the sender can switch it on for each payment.
- **Unclaimed funds** return to the sender, fee included, once the time the sender picked runs out: 1 to 30 days, 7 by default. The escrow contract enforces the range and stops claims at that moment.
- **Gas:** Dots pays network fees for users, funded from revenue. On Arc, gas is paid in USDC.
- **Fees:** Dots takes 0.8% of each payment.
- **Hacked X accounts:** a user whose X account is compromised bears the loss, as the terms will state. Large amounts can be locked behind a password.

## Out of scope for the Arc testnet start

- **Mainnet and other chains.** Testnet first; then ask Circle for funding toward an audit, and expand to more chains.
- **Tokens other than USDC.** We may test our own meme token on Arc testnet later.
- **AI chat and agent payments.** The extension gets a chat box later, with payments from the chat, and agents pay within the passkey threshold.
- **Mobile app.** Later, with the same Google account and no signing for the user.
- **Discord and Instagram linking.** X comes first.
- **Connecting external wallets to send.** Senders use their Dots wallet only; external addresses appear only as claim destinations.

## Decisions

The team answered the open questions on 2026-10-10. One is still open: the default daily spending limit.

| Question | Decision |
| --- | --- |
| Claiming by X reply | Off by default; the sender can turn it on for each payment (decided 2026-10-20) |
| Refund time | The sender picks 1 to 30 days on each payment, 7 by default (decided 2026-10-20) |
| Fee | 0.8% of each payment, taken out of the amount. A refund returns the whole amount, fee included. |
| Passkey threshold | $10: payments above it need a passkey |
| Tokens on Arc testnet | USDC only. We may test our own meme token later. |
| Circle audit funding | Already requested; waiting for Circle's reply |
| Custody risk | The terms say plainly that Circle controls the private keys, so a breach at Circle could lose user funds |
| "join.fun" in the call | A design reference whose look suits Dots. Payments from the chat box come later. |
