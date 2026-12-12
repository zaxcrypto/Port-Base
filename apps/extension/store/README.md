# Chrome Web Store kit

Everything the store asks for, ready to paste into the developer dashboard, with how to build the zip.

## This submission

| Field | Value |
| --- | --- |
| Site | `https://dots-web-production.up.railway.app`, until the move to fazer.pro |
| Package | `apps/extension/release/fazer-extension-0.2.3.zip`, built from main for that site |
| Privacy policy URL | `https://fazer.pro/privacy` |
| Homepage URL | The site; the build writes it into the manifest as `homepage_url` |

The site's address is in the package: the extension asks for access to it, and the side panel frames it. If the site moves to fazer.pro after the extension is published, the next version asks for access to fazer.pro instead, and Chrome turns the extension off for everyone who has it until they accept. Before the move, a rebuild with the new address is all it takes.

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

**Summary** (the manifest's description, 128 of 132 characters):
Pay anyone on X, Farcaster or GitHub in USDC from a Pay button on their profile, and open your wallet in one click. Arc testnet.

**Category:** Social Networking

**Language:** English

**Description:**

> Fazer lets you send USDC to anyone on X, Farcaster or GitHub by their handle or username, and to people on Discord and Telegram through the Fazer bot.
>
> On any X profile, tap the blue Fazer $ button next to Follow. Fazer opens in Chrome's side panel, right beside the profile, showing who you're paying. Pick an amount, see what they get after the fee, and send. Big payments ask for your passkey first. If they're already on Fazer, it lands in their wallet at once. If not, it waits for them to claim it with their X account, and comes back to you if they don't claim it in the time you pick, a week unless you change it.
>
> On Farcaster and GitHub, the same button sits on every profile at farcaster.xyz and github.com. Someone not on Fazer yet claims by signing in with that account, and can link it so the next payment lands in their wallet at once.
>
> On every X page, the Fazer orb sits above X's Grok and Chat buttons, its eyes following your pointer. It opens your Fazer wallet right on the page, a card you can drag anywhere: your balance, your address for adding test USDC, and your latest payments. Every payment you send from there asks for your passkey. New to Fazer? It takes you to the website to make a wallet with your Google account. Drag the orb to either side of the window and it stays there, or turn it off in Settings. The Fazer icon in your toolbar opens the wallet in a popup. Rather have the wallet in the popup or beside the page? Choose the popup or the side panel in Settings.
>
> You can also pay from a reply on X. Turn on pay from X replies in Fazer's Settings, then reply to someone's post with @UseFazer and an amount, like "@UseFazer 5", and its author gets 5 USDC.
>
> The side panel is the Fazer website itself, signed in with your Google account. The extension holds no wallet, keys or money, and it never posts or does anything on X, Farcaster or GitHub for you.
>
> This release runs on Arc testnet. The USDC is test money with no real value.
>
> Before you use it, read the terms: Circle holds the keys to every Fazer wallet, Fazer takes 0.8% of each payment, and someone who takes over your X, Farcaster, GitHub, Discord or Telegram account could claim what was sent to it.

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
Opens Fazer, a website for sending USDC to X, Farcaster and GitHub accounts: a Pay button on X, Farcaster and GitHub profiles opens it in Chrome's side panel for the account you're viewing, a wallet button on X opens your Fazer wallet right on the page, and the toolbar icon opens it in a popup, or both open the popup or the side panel if you choose that in Settings.

**Permission justifications:**

- **`sidePanel`:** Fazer opens in Chrome's side panel, beside X, Farcaster or GitHub, instead of a separate window.
- **`storage`:** tells the side panel what was pressed (Pay, with the handle or username, or the wallet button), in session storage that's cleared when the browser closes, and remembers whether the floating wallet button is on, where it was moved to, whether the wallet opens on the page, in the popup or in the side panel, and where the wallet on the page was dragged to, in local storage.
- **Host access to the Fazer site** (`https://dots-web-production.up.railway.app/*`): the side panel shows the Fazer website, and Chrome only lets that site use its own sign-in inside an extension's panel when the extension has access to it. The extension doesn't read or change anything on the site.
- **Content script on `https://x.com/*`** (the store treats this as host access): adds a Pay button to X profiles and a wallet button above X's floating Grok and Chat buttons, draws your Fazer wallet on the page when you open it there, and tells the side panel which profile is open. It reads only the page address, the profile header's buttons and name, and where X's floating buttons are and how they look, not posts, messages or anything else.
- **Content script on `https://farcaster.xyz/*`** (host access too): adds the same Pay button to Farcaster profiles and tells the side panel which profile is open. It reads only the page address and the profile header (its photo row, its buttons and its followers link), not casts, messages or anything else.
- **Content script on `https://github.com/*`** (host access too): adds the same Pay button beside Follow on GitHub profiles and tells the side panel which profile is open. It reads only the page address and the profile sidebar (the username and the Follow row), not code, issues or anything else.
- **Remote code:** none. Everything runs from the package; the side panel, the popup and the wallet on X frame the Fazer website, which is a page, not code the extension runs.

**Data usage:**

The extension's own code keeps nothing beyond the last handle you tapped Pay for, or that you opened the wallet, until the browser closes, and on your device, whether the floating button is on, where you moved it and where the wallet opens. But the side panel, the popup and the wallet on X are the Fazer website, and the form asks about data the extension's pages handle, so declare what the site collects through them:

- **Personally identifiable information:** the name, email address and photo of the Google account someone signs in with.
- **Financial and payment information:** the wallet's address and balance, and the payments sent and received.
- **Authentication information:** the sign-in session, and the public key of each passkey.
- **Website content:** the X handle, Farcaster username or GitHub username a Pay button passes from the page address to the site.

Leave everything else unticked. Tick all three certifications: the data isn't sold, isn't used for purposes unrelated to the single purpose, and isn't used for creditworthiness or lending. The privacy policy lists what the site keeps.

**Privacy policy URL:** `https://fazer.pro/privacy`

## Test instructions tab

No test account is needed:

> 1. Open https://github.com/octocat. Signing in to GitHub isn't needed. Press the round blue $ button beside Follow, and Fazer opens in the side panel, ready to pay that account. The same button is on X profiles (while signed in to X) and on farcaster.xyz profiles.
> 2. Sign in with any Google account when Fazer asks. It makes a wallet on Arc testnet, a test network, so nothing here is real money.
> 3. To send, first add free test USDC: press Add USDC in the wallet, which copies its address and opens Circle's faucet (https://faucet.circle.com), and pick Arc Testnet there. A payment of up to 10 USDC from the side panel needs no passkey. Someone not on Fazer yet gets theirs held for them, and it comes back after the time you choose.
> 4. On any x.com page, the blue orb above X's Grok and Chat buttons opens the same wallet on the page. Payments from there ask for a passkey, which you can add under Settings.

## Distribution tab

**Visibility:** *Unlisted* installs only from the listing's link and stays out of search, which suits the closed beta (#30). *Public* puts it in search.

## Before you submit

- [x] The website is deployed, and `/terms` and `/panel` load on it.
- [x] The zip was built with that site's `FAZER_WEB_ORIGIN`.
- [x] The team has approved the terms wording (#34). The terms were updated on October 30, 2026 for every platform and pay from X replies (#119).
- [x] The store screenshots show the Pay button, the wallet on X and the side panel.
- [ ] A Chrome Web Store developer account: a one-time US$5 fee and a verified contact email. Its publisher name shows on the listing, so use Fazer.
- [ ] The trader or non-trader declaration on the account, which the store asks for under EU law.
- [ ] Visibility chosen on the Distribution tab.
