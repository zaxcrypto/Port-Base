> **Archived v1 (Historical Dots Pay - Arc Testnet):** This file tracks the historical v1 `dots-pay` milestones (M1-M8) and is kept for reference only. Do not use it as the active Fazer task queue. For current parallel milestone specs, see `docs/specs/README.md`.

# Roadmap and work split

Frontend is owned by [@Vasanthdev2004](https://github.com/Vasanthdev2004) and backend by [@gnanam1990](https://github.com/gnanam1990); both are developers. [@zaxcrypto](https://github.com/zaxcrypto) is the planner: the roadmap, product decisions and beta coordination, with no code issues. Scope is Arc testnet only ([PRD](PRD.md)). The live tracker is the [milestones page](https://github.com/Vasanthdev2004/dots-pay/milestones); this file is the one-page overview.

## How we work in parallel

- Backend publishes request and response types with mock responses first ([#2](https://github.com/Vasanthdev2004/dots-pay/issues/2)), so frontend can build screens before the routes are wired.
- Each milestone finishes before the next one starts its integration work; screens can be built ahead against the mocks.
- One branch and one pull request per issue. CI must pass before merging into `main`.
- An issue closes only when its "Done when" line holds.

## Milestones

### [M1 · Accounts and wallets](https://github.com/Vasanthdev2004/dots-pay/milestone/1)

A user signs in with Google and sees their Arc testnet wallet and USDC balance.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
| [#6](https://github.com/Vasanthdev2004/dots-pay/issues/6) Sign-in screen and signed-in header | [#1](https://github.com/Vasanthdev2004/dots-pay/issues/1) Database and schema |
| [#7](https://github.com/Vasanthdev2004/dots-pay/issues/7) Wallet page: address and USDC balance | [#2](https://github.com/Vasanthdev2004/dots-pay/issues/2) Shared API types and mock responses |
| [#8](https://github.com/Vasanthdev2004/dots-pay/issues/8) App shell and shared UI components | [#3](https://github.com/Vasanthdev2004/dots-pay/issues/3) Google sign-in and sessions |
|  | [#4](https://github.com/Vasanthdev2004/dots-pay/issues/4) Create a Circle wallet on first sign-in |
|  | [#5](https://github.com/Vasanthdev2004/dots-pay/issues/5) Deploy the escrow to Arc testnet |

Together: [#9](https://github.com/Vasanthdev2004/dots-pay/issues/9) Decide the open product questions.

### [M2 · Link X](https://github.com/Vasanthdev2004/dots-pay/milestone/2)

A signed-in user links their X account and Fazer stores its numeric user ID.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
| [#12](https://github.com/Vasanthdev2004/dots-pay/issues/12) Link and unlink X | [#10](https://github.com/Vasanthdev2004/dots-pay/issues/10) X OAuth: start and callback |
|  | [#11](https://github.com/Vasanthdev2004/dots-pay/issues/11) Resolve an X handle to its user ID |

### [M3 · Send](https://github.com/Vasanthdev2004/dots-pay/milestone/3)

Sending to an @handle lands in the recipient's wallet if they are on Fazer, and otherwise locks it in escrow with a claim link.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
| [#16](https://github.com/Vasanthdev2004/dots-pay/issues/16) Send flow: preview, review, passkey, status | [#13](https://github.com/Vasanthdev2004/dots-pay/issues/13) Wire the send API |
| [#17](https://github.com/Vasanthdev2004/dots-pay/issues/17) Share the claim link | [#14](https://github.com/Vasanthdev2004/dots-pay/issues/14) Track Circle transactions and escrow deposits |
| [#18](https://github.com/Vasanthdev2004/dots-pay/issues/18) Activity page | [#15](https://github.com/Vasanthdev2004/dots-pay/issues/15) Passkey step-up above the threshold |

### [M4 · Claim and refund](https://github.com/Vasanthdev2004/dots-pay/milestone/4)

A recipient with no account claims on the website, and unclaimed deposits go back to the sender after 30 days.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
| [#22](https://github.com/Vasanthdev2004/dots-pay/issues/22) Claim page | [#19](https://github.com/Vasanthdev2004/dots-pay/issues/19) Claim API with signed claims |
| [#23](https://github.com/Vasanthdev2004/dots-pay/issues/23) Expiry and refund states for senders | [#20](https://github.com/Vasanthdev2004/dots-pay/issues/20) Relayer and refund keeper |
|  | [#21](https://github.com/Vasanthdev2004/dots-pay/issues/21) Escrow event indexer and reconciliation |

### [M5 · Extension and settings](https://github.com/Vasanthdev2004/dots-pay/milestone/5)

The extension opens Fazer from any X page, and security settings persist and are enforced.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
| [#24](https://github.com/Vasanthdev2004/dots-pay/issues/24) Extension polish and Chrome Web Store package | [#26](https://github.com/Vasanthdev2004/dots-pay/issues/26) Settings API and enforcement |
| [#25](https://github.com/Vasanthdev2004/dots-pay/issues/25) Settings page wired to the API | [#27](https://github.com/Vasanthdev2004/dots-pay/issues/27) Claim by X reply |

### [M6 · Testnet beta](https://github.com/Vasanthdev2004/dots-pay/milestone/6)

Testers run real send-and-claim flows on Arc testnet with no stuck funds.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
| [#29](https://github.com/Vasanthdev2004/dots-pay/issues/29) End-to-end tests and QA pass | [#28](https://github.com/Vasanthdev2004/dots-pay/issues/28) Hardening: limits, abuse checks, logging, alerts |
| [#34](https://github.com/Vasanthdev2004/dots-pay/issues/34) Terms of use with the custody risk disclosure |  |
| [#119](https://github.com/Vasanthdev2004/dots-pay/issues/119) Get the extension ready to submit to the Chrome Web Store |  |

Together: [#30](https://github.com/Vasanthdev2004/dots-pay/issues/30) Closed beta on Arc testnet, [#121](https://github.com/Vasanthdev2004/dots-pay/issues/121) Claim what's waiting for your linked accounts, without signing in again, and [#122](https://github.com/Vasanthdev2004/dots-pay/issues/122) Approve with a password as well as a passkey, as [@zaxcrypto](https://github.com/zaxcrypto) asked.

### [M7 · More platforms and wallets](https://github.com/Vasanthdev2004/dots-pay/milestone/7)

People pay anyone on X, Farcaster, GitHub, Discord and Telegram, from a Fazer wallet that lives on the page. Those five are the main platforms (decided by @Vasanthdev2004 after #85); Google stays how people sign in to Fazer. Instagram, Reddit and WhatsApp come later.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
| [#91](https://github.com/Vasanthdev2004/dots-pay/issues/91) The floating wallet button on X becomes the Fazer orb | [#86](https://github.com/Vasanthdev2004/dots-pay/issues/86) Decide what MPC wallets mean for Fazer, then build it |

Together: [#84](https://github.com/Vasanthdev2004/dots-pay/issues/84) One identity for every platform, with Farcaster first. [#98](https://github.com/Vasanthdev2004/dots-pay/issues/98) One module per platform, so adding a platform is small and safe. Then: [#99](https://github.com/Vasanthdev2004/dots-pay/issues/99) GitHub, [#101](https://github.com/Vasanthdev2004/dots-pay/issues/101) Discord, through a Fazer bot, and [#103](https://github.com/Vasanthdev2004/dots-pay/issues/103) Telegram, through a Fazer bot, and [#117](https://github.com/Vasanthdev2004/dots-pay/issues/117) paying from a reply on X ("@bot 5"). Later: [#104](https://github.com/Vasanthdev2004/dots-pay/issues/104) Instagram business and creator accounts (once @zaxcrypto's ID check passes and Meta's app review is done), [#100](https://github.com/Vasanthdev2004/dots-pay/issues/100) Reddit (once Reddit approves Fazer's API access), and [#110](https://github.com/Vasanthdev2004/dots-pay/issues/110) paying a WhatsApp number. Planner (@zaxcrypto): [#85](https://github.com/Vasanthdev2004/dots-pay/issues/85) Decide the platforms after Farcaster (decided).

### [M8 · Mainnet](https://github.com/Vasanthdev2004/dots-pay/milestone/8)

Fazer runs on Arc mainnet with an outside audit, keys in a KMS behind a multisig, and a legal view on custody.

| Frontend (@Vasanthdev2004) | Backend (@gnanam1990) |
| --- | --- |
|  | [#88](https://github.com/Vasanthdev2004/dots-pay/issues/88) Mainnet keys: the claim signer in a KMS, the owner a multisig behind a timelock |

Together: [#87](https://github.com/Vasanthdev2004/dots-pay/issues/87) An outside security audit before mainnet, then [#90](https://github.com/Vasanthdev2004/dots-pay/issues/90) Launch on Arc mainnet. Planner (@zaxcrypto): [#89](https://github.com/Vasanthdev2004/dots-pay/issues/89) A legal view on custody before mainnet.
