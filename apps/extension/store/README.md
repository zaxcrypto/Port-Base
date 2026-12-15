# Chrome Web Store kit

Everything the store asks for, ready to paste into the developer dashboard, with how to build the zip.

## This submission

| Field | Value |
| --- | --- |
| Site | `https://fazer.pro` |
| Package | `apps/extension/release/fazer-extension-0.2.7.zip`, built from main for that site |
| Privacy policy URL | `https://fazer.pro/privacy` |
| Homepage URL | The site; the build writes it into the manifest as `homepage_url` |

The site's address is in the package: the extension asks for access to it, and the side panel frames it. The site lives at fazer.pro since 0.2.4, so no host-access change comes with this release.

## Build the package

1. Deploy the website and note its https address.
2. Build and zip. The build refuses anything but a deployed https site, so a store package can't point at a dev server.

   ```bash
   FAZER_WEB_ORIGIN=https://your-site.example pnpm --filter @fazer/extension package
   ```

   In PowerShell: `$env:FAZER_WEB_ORIGIN="https://your-site.example"; pnpm --filter @fazer/extension package`

3. Upload `apps/extension/release/fazer-extension-<version>.zip`. Raise `version` in `apps/extension/package.json` for every new upload; the build copies it into the manifest.

To try a package before uploading: unzip it into a folder, open `chrome://extensions`, turn on Developer mode, and use **Load unpacked** on that folder.

## Listing

**Name:** Fazer

**Summary** (the manifest's description, 114 of 132 characters):
USDC companion wallet to pay people directly from supported social profiles and manage balances from your browser.

**Category:** Social Networking

**Language:** English

**Description:**

> Fazer is a USDC wallet that lives in your browser. It puts a small Pay button on supported social profiles, so you can pay a person straight from the profile you are already looking at - no copying addresses, no switching apps.
>
> Press the Pay button and Fazer opens beside the page in Chrome's side panel, showing who you are paying. Pick an amount, see exactly what they receive after the fee, and send. Larger payments ask for your passkey first. If the recipient already uses Fazer the payment lands in their wallet at once; if not, it is held safely for them to claim, and it returns to you automatically if they do not claim it within the time you choose.
>
> A small floating wallet button can follow you around the web: your balance, your address, and your latest payments in a card you can drag anywhere or turn off entirely in Settings. The toolbar icon opens the same wallet in a popup or the side panel, whichever you prefer.
>
> The wallet surfaces are the Fazer website itself, signed in with your Google account. The extension holds no wallet keys or money, it never posts, comments, or sends messages anywhere on your behalf, and it shows no advertising.
>
> You can run the wallet on Base mainnet or on Arc testnet, where the USDC is test money with no real value.
>
> Before you use it, read the terms: wallet keys are held inside third-party infrastructure (Coinbase CDP smart accounts on mainnet, Circle wallets on testnet) and signing is coordinated by Fazer's backend under your verification, Fazer takes a small fee on each payment, and anyone who takes over one of your linked social accounts could claim what was sent to it.

## Images

| Store field | File | Size |
| --- | --- | --- |
| Store icon | `../public/icons/icon-128.png` (96px of artwork in 16px of padding) | 128 × 128 |
| Screenshot 1 | `screenshot-1-1280x800.png`: the Pay button on an X profile, and the side panel paying them | 1280 × 800 |
| Screenshot 2 | `screenshot-2-1280x800.png`: the wallet on X's page, opened from the orb | 1280 × 800 |
| Screenshot 3 | `screenshot-3-1280x800.png`: the Pay button on a GitHub profile, and the side panel | 1280 × 800 |
| Screenshot 4 | `screenshot-4-1280x800.png`: the Pay button on a Farcaster profile, and the side panel | 1280 × 800 |
| Small promo tile | `promo-small-440x280.png` | 440 × 280 |

The pages in the screenshots are real captures with the extension installed. The X ones show Fazer's own account, @UseFazer, seen from another account, and the others show GitHub's @octocat and Farcaster's @farcaster. The side panel and the wallet are the Fazer site with demo data, so no real person's wallet or payments appear. The icons come from `node scripts/icons.mjs`, which draws the white Fazer F on a cobalt tile.

## Privacy practices tab

**Single purpose:**
Fazer is a USDC payments wallet. It adds a Pay button to supported social profiles that opens the wallet in Chrome's side panel for the account you are viewing, offers a floating wallet button you can open on web pages, and opens the wallet from the toolbar icon in a popup or the side panel.

**Permission justifications:**

- **`activeTab`:** reads only the current tab's address at the moment the toolbar icon is clicked, so the click can tell ordinary web pages (where the floating wallet button can open) apart from browser-internal pages (where the side panel opens instead). Nothing else is read or stored from the tab.
- **`sidePanel`:** the wallet opens in Chrome's side panel beside the page, instead of a separate window.
- **`storage`:** remembers the wallet's display preferences - whether the floating button is on, where it was moved to, and whether the wallet opens in the popup or the side panel - plus the local sign-in hint the wallet surfaces share. It stays on the device.
- **`idle`:** pauses the wallet's background polling while the browser is locked or idle, so a sleeping machine does not keep network activity running.
- **`offscreen`:** keeps one internal document for realtime incoming-call signaling so calls ring even while the extension's service worker is suspended.
- **`notifications`:** shows system notifications only for the signed-in user's own account events: incoming calls and received payments. It is never used for advertising, promotions, or re-engagement messages.
- **Host access to the Fazer site** (`https://fazer.pro/*`): the wallet surfaces frame the Fazer website, and Chrome only lets that site use its own sign-in inside an extension's frames when the extension has access to it. The extension does not read or change anything on the site beyond what the site's own pages do.
- **Host access to `https://discord.com/*` and `https://mail.google.com/*`:** places the Pay button on profiles and message senders there, the same integration as on other supported sites.
- **Content script on web pages** (`http://*/*`, `https://*/*`): draws the floating wallet button only - a small draggable button that opens the wallet card on the page. It reads nothing from the page beyond what the button needs to position itself, and it can be turned off in Settings.
- **Content scripts on supported social sites:** add the Pay button to profile headers and tell the side panel which profile is open. They read only the page address and the profile header area - never posts, messages, or other content.
- **Remote code:** none. Everything runs from the package; the wallet surfaces frame the Fazer website, which is a page, not code the extension runs.

**Data usage:**

The extension's own code keeps nothing beyond the last handle you tapped Pay for, or that you opened the wallet, until the browser closes, and on your device, whether the floating button is on, where you moved it and where the wallet opens. But the side panel, the popup and the wallet on X are the Fazer website, and the form asks about data the extension's pages handle, so declare what the site collects through them:

- **Personally identifiable information:** the name, email address and photo of the Google account someone signs in with.
- **Financial and payment information:** the wallet's address and balance, and the payments sent and received.
- **Authentication information:** the sign-in session, and the public key of each passkey.
- **Website content:** the X handle, Farcaster username or GitHub username a Pay button passes from the page address to the site.

Leave everything else unticked. Tick all three certifications: the data isn't sold, isn't used for purposes unrelated to the single purpose, and isn't used for creditworthiness or lending. The privacy policy lists what the site keeps.

**Privacy policy URL:** `https://fazer.pro/privacy`

## Test instructions tab

A test account is provided for review (fill in the credentials before submitting):

> 1. Click the Fazer toolbar icon on any ordinary web page (for example example.com): a small floating wallet button opens the wallet card on the page. Click the same icon on a browser-internal page such as the New Tab page: the wallet opens in Chrome's side panel instead.
> 2. Sign in with the test account email [REVIEWER TEST EMAIL] - choose the email code option and enter [STANDING TEST CODE], or sign in with the test Google account [TEST GOOGLE ACCOUNT]. A wallet is created automatically on first sign-in.
> 3. Once signed in, the wallet shows its balance, settings, and payment history. Visiting a supported social profile shows the round Pay button the extension adds next to the profile's own action buttons; pressing it opens the payment sheet pre-filled to that person.
> 4. To execute a payment with no real money, open Settings and switch the network to Arc testnet, then add free test USDC from Circle's public faucet. Payments always require the account's passkey or payment PIN - the extension never moves money with only a browser session.
> 5. The extension never posts, comments, or sends messages on any site, and shows no advertising.

## Distribution tab

## Distribution tab

**Visibility:** *Unlisted* installs only from the listing's link and stays out of search, which suits the closed beta (#30). *Public* puts it in search.

**Note for the resubmission:** 0.2.6 was rejected under reference ID Yellow Nickel (Spam and Placement). The 0.2.7 listing copy above is the fix: no enumerations of the sites the extension works on anywhere in the metadata, one tight description paragraph set, and reviewer instructions that reach real functionality. The extension package itself changed only in ways already present in the approved 0.2.5. If it is rejected again with the same reference, appeal through the One Stop Support form noting that 0.2.5 with the same surfaces is currently live.

## Before you submit

- [x] The website is deployed, and `/terms` and `/panel` load on it.
- [x] The zip was built with that site's `FAZER_WEB_ORIGIN`.
- [x] The team has approved the terms wording (#34). The terms were updated on October 30, 2026 for every platform and pay from X replies (#119).
- [x] The store screenshots show the Pay button, the floating wallet and the side panel.
- [ ] A Chrome Web Store developer account: a one-time US$5 fee and a verified contact email. Its publisher name shows on the listing, so use Fazer.
- [ ] The trader or non-trader declaration on the account, which the store asks for under EU law.
- [ ] Visibility chosen on the Distribution tab.
