# Fazer Design System (FDS)

> **The Authoritative Single Source of Truth for Fazer UI/UX Architecture, Design Tokens, Component Standards, Permanent Corrections, and Anti-Regression Rules.**
> 
> *Mandatory Instruction: Every frontend contributor and AI coding agent MUST read this document before implementing or modifying ANY user interface in Fazer. Previously corrected mistakes must NEVER be reintroduced.*

---

## 0. Golden Anti-Clutter & `Fazer_Wizard` Laws (Read First)

These 6 non-negotiable rules apply to **every** page, card, flow, and drawer in Fazer before anything else is designed or edited:

1. **Zero "Kasa-Kasa" Verbose Text**: Never dump multi-line explanatory paragraphs, redundant subtitles, `"Going to 0x… on Arc Network"` helper sentences, or filler descriptions inside cards. Keep labels to 2-4 words; if a secondary notice is needed, hide it behind a compact 1-line expandable toggle (e.g. `Private payments are hidden ∨` revealing one unbroken action link).
2. **Use `Fazer_Wizard` Bottom Sheets - Never Dump Details Inline**: Full payment details, transaction history drawers, and multi-field inspection views MUST open inside a canonical bottom-connected `Fazer_Wizard` (`DrawerPortal`, `rounded-t-[36px]`, top drag handle, centered header) triggered from a compact 1-line summary card (`PaymentSummaryHero`) or header action (`<History />` on `/send`), never splayed across the page.
3. **Zero Duplicate Information Across Cards or Steps**: If an amount (`1,000.00 USDC`), platform, sender/recipient, or signed-in handle is already visible in the top summary card or Step 1, **NEVER** repeat it inside Step 3 (`ClaimDestination`) or inside an expanded `ActivityList` accordion drawer.
4. **Strict Single-Line Row Discipline (Zero Icon/Badge Overlap)**: List rows (`Waiting payments`, `ActivityList`, `TokenChainList`) MUST stay on one line (`min-w-0 overflow-hidden` on the left, `shrink-0` on the right). Never prefix handles with filler words like `"Payment from @..."` or `"From @..."` inside list rows - render `@handle` directly so badges (`<EyeOff />`, `<Lock />`, USDC amount) never collide on mobile or half-screen windows.
5. **Center Overlays Over `<main>` (`max-w-lg`), Never in the Right Aside**: Step-up approval sheets (`FloatingApprovalSheet`) and bottom drawers (`DrawerPortal`) MUST center cleanly over the middle `<main>` column (`placement="main-center"`), never floating over the right aside sidebar.
6. **Visible Fixed-Width Skeletons & Full-Bleed Scroll Viewports**: Never put `w-full` on a `<Skeleton />` inside a horizontal flex `<Row>` (it collapses to `0px`); always give input and switch skeletons explicit widths (`h-10 w-[136px] sm:w-[152px] rounded-full`, `h-5 w-9 rounded-full`). Every scrollable page route MUST use `flex-1 min-h-0 overflow-y-auto no-scrollbar pb-0 xl:pb-6` on the outer scroll container and `pb-28 xl:pb-0` on the inner content wrapper.

7. **Consumer Copy & Terminology - Never Say "Escrow"**: User-facing copy (UI labels, headings, toasts, errors, notifications, emails, bot replies, OG tags) must read like a consumer payment app, never Web3/legal jargon. The word "escrow" must never appear in any user-visible string. Use this mapping: "escrow payment" → "pending payment" or "payment link"; "deposited to escrow" → "payment sent" / "waiting to be claimed"; "claim/release escrow" → "claim payment"; "escrow refund" → "refund" / "unclaimed payment"; "escrow balance" → "pending" / "unclaimed"; "escrow ID" → "payment ID" (or keep it inside an expandable receipt drawer). Internal identifiers - DB tables, columns, API routes, type literals like `route: "escrow"`, contract names, dedupe keys - keep the escrow name; the rule applies only to strings a user can read.

### 0.1 Canonical Component Registry (Reuse Before Building Anything New)

Every new flow, modal, sheet, verification step, lock gate, card, or loading state MUST import and reuse these existing components. Do NOT build custom standalone pages, custom square popups, or new modal/sheet wrappers.

| UI Need | Component | File Path | Usage Rule |
| --- | --- | --- | --- |
| Wizard / Modal / Sheet | `DrawerPortal` (FAZER_WIZARD) | `apps/web/src/components/drawer-shell.tsx` | Always wrap multi-step, inspection, and verification flows in this bottom-connected sheet (`rounded-t-[36px]`, drag handle, centers over `<main>` on xl+). |
| Stacked Card Deck Lists | `STACKED_CARD_CLASS`, `STACKED_CARD_OVERLAP` | `apps/web/src/lib/stacked-card.ts` | Mandatory overlapping card-deck styling (`rounded-[24px]`, `-mt-3` overlap, subtle top shadow) inside `<ul className="flex flex-col">` for all token, activity, notification, refund, and history lists. Tapping any row opens full details in a `DrawerPortal` (`FAZER_WIZARD`) bottom sheet - never an inline slide-down accordion. |
| 2FA / PIN / Passkey / TOTP Verification | `MfaLockGate`, `PinPad`, `ApprovalPrompt`, `FloatingApprovalSheet`, `AppLockGate` | `apps/web/src/components/mfa-lock-gate.tsx`, `apps/web/src/components/pin-pad.tsx`, `apps/web/src/components/approval-prompt.tsx`, `apps/web/src/components/floating-approval-sheet.tsx`, `apps/web/src/components/app-lock-gate.tsx` | Reuse for every unlock, step-up approval, and method-chooser flow - never hand-roll a new verification UI. |
| Boot / Splash Screen | `FazerBootScreen` | `apps/web/src/components/fazer-boot.tsx` | The ONLY allowed initial loading view: original rounded-edge `/brand/fazer-icon-3d.svg` logo + live shimmer `Fazer` wordmark, light/dark aware. Never a blank white screen. |
| Loading / Locked Background | `BlurredHomeSkeleton` | `apps/web/src/components/mfa-lock-gate.tsx` | Required background behind every locked/gated/loading state - never blank or white screens. |
| Toast / Notification | `toast`, `useToast`, `DynamicIslandToastProvider` | `apps/web/src/components/dynamic-island-toast.tsx` | All ephemeral confirmations and errors go through the frosted-glass toast, never custom banners. |
| Brand Logo | `Wordmark`, `FazerMark`, `LogoMark`, `FazerMark3D`, `/brand/fazer-icon-3d.svg` | `apps/web/src/components/wordmark.tsx`, `apps/web/public/brand/` | Never recolor or restyle the logo - use these exports or the static asset as-is. |
| Theme Tokens | `bg-theme-btn`, `--theme-*` vars, FDS palettes | `apps/web/src/app/globals.css`, this document | All colors, pills, and surfaces come from design tokens - no raw hex, cyan, teal, or neon. |
| Profile / Identity Card | Existing profile card patterns | `apps/web/src/features/profile/`, `apps/web/src/features/profile/use-self-profile.ts` | Neutral surface + hairline border + subtle neutral shadow only - no colored glow or tinted border. |

**Hard bans:** no custom `fixed inset-0` overlay boxes or standalone white screens when `DrawerPortal` applies; never recolor the Fazer logo or introduce unapproved cyan/teal/neon colors; never blank backgrounds behind locked/loading states - cold boots and session hydration use `FazerBootScreen` (rounded-edge logo + shimmer wordmark), gated content uses `BlurredHomeSkeleton`; always support Light + Dark Mode on mobile, desktop, and Telegram Mini App viewports; ASCII hyphens only (`-`), never em/en dashes. In every UI plan and summary, list which registry components were reused.

**Permanent credential-sheet rule:** PIN, passcode, password, 2FA, and payment confirmation prompts must NEVER render as centered floating modals (`items-center justify-center`, `sm:items-center`, or floating desktop boxes). They MUST use bottom-anchored sliding sheets through `DrawerPortal`, flush at `bottom: 0`, centered over `<main>` at `max-w-lg w-full`, with `rounded-t-[28px]`, the top light-gray grabber pill, the flat 2D Fazer mark beside a clear title, and `translateY(100%)` to `translateY(0)` slide-up plus `translateY(100%)` slide-down. The closing sheet must keep its final content mounted until the exit transition completes; never unmount the content first and never snap closed.

---

## 1. Core Design Philosophy & Visual Identity

Fazer is an institutional-grade, consumer-delightful Web3 financial application natively engineered for the Arc network. Its visual identity balances cryptographic precision with organic, tactile warmth through the **"Porcelain & Midnight"** design system:

1. **Porcelain Canvas (`Light Mode`)**: A calm porcelain foundation (`#f4f5f7`) with ink-colored typography (`#0d1017`), clean white surface cards (`#ffffff`), crisp 1px borders (`#e3e6eb`), and a single electric cobalt accent (`#315cff`).
2. **Midnight Canvas (`Dark Mode`)**: A deep, luminous night foundation (`#0a0c11`) with low-glare card surfaces (`#12151c`), refined slate borders (`#232835`), and high-readability text hierarchy.
3. **The "Glossy Cobalt Sphere"**: Fazer’s monetary mark - representing fluid digital money. Rendered via CSS radial gradients (`dot-sphere`) or flat indicators (`dot-flat`).
4. **Organic Curved Radii Hierarchy**:
   - Mobile Hero Cards: `rounded-b-[40px]`
   - Mobile Header Bars: `rounded-b-[28px]`
   - Drawers & Bottom Sheets: `rounded-t-[36px]` (flush with screen bottom)
   - Large Surface Wrapper Cards: `rounded-[28px]` or `rounded-[32px]`
   - Section Groups & Aside Cards: `rounded-[24px]`
   - Token & History Item Cards: `rounded-[22px]`
   - Input Containers & Sub-cards: `rounded-2xl` (`16px`)
   - Action Buttons, Pills, Badges & Toggles: `rounded-full` (`9999px`)
5. **No AI Attribution & Strict Craftsmanship**: Every component is strictly typed in TypeScript, conforms to Next.js 16 and Tailwind CSS v4 conventions, and contains zero `Co-Authored-By` or AI generator tags.

---

## 2. Color System & Visual Consistency Rules

### 2.1 Design Tokens (`apps/web/src/app/globals.css`)

| Token Name | Light (Porcelain) | Dark (Midnight Obsidian) | Semantic Usage |
| :--- | :--- | :--- | :--- |
| `--background` | `#f4f5f7` | `#080610` | Root page canvas |
| `--foreground` | `#0d1017` | `#f4f2f8` | Primary ink text |
| `--card` | `#ffffff` | `#0d0916` | Surface card background |
| `--card-foreground` | `#0d1017` | `#f4f2f8` | Card text color |
| `--popover` | `#ffffff` | `#100a1b` | Drawers, popovers, menus |
| `--primary` | `#33b7dd` | `#33b7dd` | Primary accent (Default: Arc Cyan #33B7DD) |
| `--primary-foreground` | `#ffffff` | `#ffffff` | Text on primary brand |
| `--secondary` | `#ffffff` | `#0d0916` | Secondary button/card bg |
| `--muted` | `#eceef2` | `#140d22` | Subtle background / chips / tracks |
| `--muted-foreground` | `#5e6573` | `#a39bb2` | Hints, metadata, secondary labels |
| `--border` | `#e3e6eb` | `rgba(255, 255, 255, 0.1)` | Standard structural borders (no neon/color reflection on outside borders) |
| `--input` | `#d5d9e0` | `rgba(255, 255, 255, 0.14)` | Input container border |
| `--ring` | `#33b7dd` | `#33b7dd` | Focus ring outline color |
| `--destructive` (`--color-danger`) | `#dc2626` | `#dc2626` | Canonical danger red (extracted from Profile Sign Out) - errors, failed states, destructive actions |
| `--destructive-hover` | `#b91c1c` | `#b91c1c` | Hover for solid destructive buttons |
| `--success` (`--color-success`) | `#15803d` | `#16a34a` | Canonical paired fintech emerald - positive amounts, completed checkmarks, verified states |
| `--success-hover` | `#166534` | `#15803d` | Hover for solid success actions |
| `--hero-grad-from/via/to` | `#33b7dd` / `#2ba6c9` / `#2192b3` | `#33b7dd` / `#2ba6c9` / `#2192b3` | Pure Arc Cyan blend (`#33B7DD`) with zero black mixing |
| `--btn-grad-from/via/to` | `#33b7dd` / `#2ba6c9` / `#2192b3` | `#33b7dd` / `#2ba6c9` / `#2192b3` | Action button gradient with pure Arc Cyan |

### 2.2 Permanent Color Consistency Rules

- ❌ **No Yellow, Orange, or Arbitrary Saturated Icons**: Never introduce yellow, orange, amber, or bright neon icons (e.g. yellow lightning bolts next to Direct Mint or Forwarding Service). All icons must adhere to established monochrome (`text-neutral-900 dark:text-white`), muted (`text-muted-foreground`), or semantic blue/emerald tones.
- ❌ **No Extra Borders or Background Bubble Containers Behind Brand Logos**: Never wrap official brand SVG logos (X, Telegram, Google, Discord, GitHub, Farcaster, Arc) inside unnecessary circular borders, glassmorphic outline bubbles, or gray background containers (e.g. `size-8 rounded-full bg-muted/60 border border-border/50`). The official circular SVGs (`/brand/[platform].svg`) are already designed to be rendered directly at full size (`size-7` or `size-8`) with zero nested padding or outer rings, ensuring optimal visibility and clarity.
- ❌ **No Colored Background Containers for Icons**: Do not place circular yellow, orange, or blue background bubbles behind icons unless explicitly specified in an approved design blueprint.
- ❌ **One Danger Red & One Success Green - Semantic Tokens Only**: Fazer has exactly one danger red (`--destructive` / `--color-danger`: `#DC2626` light & dark, hover `#B91C1C`) and one paired fintech emerald (`--success` / `--color-success`: `#15803D` light, `#16A34A` dark, hover `#166534` / `#15803D`). Always use the tokens (`text-destructive`, `bg-destructive`, `border-destructive`, `text-success`, `bg-success`, `bg-success/10`, `border-success/20`…). ❌ Never hardcode reds (`#ff3b30`, `#ff4d5e`, `#ef4444`, `#b91c1c`…) or greens (`#3dd68c`, `#10b981`, `#34d399`…), and never use ad-hoc Tailwind `red-*`/`rose-*`/`green-*`/`emerald-*` scales.
- ❌ **No Red/Pink Background Highlights on Error Messages**: Never wrap error messages, alerts, or validation warnings in red/pink tinted background boxes or red borders (`bg-red-50`, `bg-red-100`, `bg-red-950`, `bg-destructive/8`, `bg-destructive/10`, `border-red-*`). Always display errors as clean red text (`text-destructive`) with no red background fill.
- ❌ **No Arbitrary Color Inventions**: Never hardcode arbitrary hex values like `#eab308`, `#f59e0b`, `#3b82f6`, or `#6366f1` in component classes. Always reuse design tokens.
- **Theme-Adaptive Highlighting**: Active tabs and primary actions use `.bg-theme-btn` (`linear-gradient(to bottom, var(--hero-grad-from), var(--hero-grad-via), var(--hero-grad-to))`) or high-contrast theme cards. Status in-progress uses subtle sky-blue (`text-[#0284c7] dark:text-[#38bdf8]`), and completion uses the canonical semantic green (`text-success`).

### 2.3 Theme Palettes & Selector Standards

Fazer supports 7 curated color palettes selectable via Settings / Quick Settings:
1. **Arc Cyan (`cyan`)**: **Default Brand Theme**. Pure `#33B7DD` (Vivid Sky Blue / Turquoise Cyan). Strictly **zero black mixing** - solid luminous `#33B7DD` across hero, header, and button surfaces. (Positioned at Top #1).
2. **Dark Purple (`purple`)**: Obsidian & Rich Violet (`#8B3DFF`). Preserved as the dedicated aesthetic for the Sign-in (`/sign-in`) and Setup (`/setup`) onboarding experience.
3. **Dark Blue (`blue`)**: Classic Royal Blue & Midnight (`#315CFF`).
4. **Dark Red (`red`)**: Crimson Wine & Dark Burgundy (`#E63946`).
5. **Dark Green (`green`)**: Emerald & Deep Forest (`#2A9D8F`).
6. **Dark Brown (`brown`)**: Espresso & Warm Bronze (`#C68B59`).
7. **Black & White (`mono`)**: Monochrome & Slate (`#71717A`).

**Theme Selector UI Rules**:
- **Clean Text-Only Minimalist Selector**: The theme dropdown and trigger pill use clean typography without color dots, matching the minimalist Fazer typography standards.
- **Native Popper Scrolling**: The theme selector dropdown uses native viewport scrolling (`overflow-y-auto overscroll-contain max-h-[min(26rem,var(--radix-select-content-available-height))]`) with zero trapping scroll buttons, so all 7 options display cleanly and scroll smoothly on all viewports.

---

## 3. Typography & Text Hierarchy

Fazer strictly uses **Instrument Sans** (`var(--font-instrument)`). No other fonts (Inter, Roboto, Poppins, Geist) may ever be imported.

| Role | Classes | Desktop Size | Mobile Size | Weight | Tracking | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Hero Big Number** | `font-bold tracking-tight leading-none` | `64px` | `54px` | `700` | `-0.02em` | Main wallet balance display |
| **Desktop Page Title** | `text-[22px] font-semibold tracking-[-0.03em]` | `22px` | `18px` | `600` | `-0.03em` | Centered PageHeader title |
| **Mobile Header Title** | `text-[17px] sm:text-lg font-semibold tracking-tight` | `18px` | `17px` | `600` | `-0.01em` | Mobile curved header bar |
| **Modal / Drawer Title** | `text-[18px] font-semibold tracking-tight` | `18px` | `18px` | `600` | `-0.01em` | Bottom drawer headers |
| **Asset / Token Name** | `text-[15px] sm:text-[16px] font-bold tracking-tight` | `16px` | `15px` | `700` | `-0.01em` | Chain rows, asset balances |
| **Standard Body Text** | `text-[14px] sm:text-[15px] text-foreground` | `15px` | `14px` | `400` / `500` | `0` | Form labels, descriptions |
| **Section Label** | `text-[13px] font-medium text-muted-foreground` | `13px` | `13px` | `500` | `0` | Super-headers, field group hints |
| **Metadata / Subtitle** | `text-[12px] sm:text-[13px] text-muted-foreground` | `13px` | `12px` | `400` / `500` | `0` | Timestamps, execution modes, hashes |
| **Micro Badge / Tag** | `text-[11px] font-semibold tracking-wider uppercase` | `11px` | `11px` | `600` | `+0.04em` | Status chips, network tags |

### 3.1 Text & Background Highlight Restrictions
- ❌ **No Highlighting Ordinary Text**: Do not place colored backgrounds (yellow, blue, purple, or gray pills) behind normal text descriptions.
- ❌ **No Over-Bolding**: Primary balance super-headers (e.g. `Your Gateway Balance :`) must use refined medium weight (`font-medium` / `font-semibold`), never heavy `font-black` that looks visually aggressive.
- **Visual Balance Equality**: In progress footers, left-side status labels (e.g. `Status : Completed`) and right-side amounts (e.g. `100 USDC`) must have identical font sizes and matching bold weights (`text-[13.5px] font-bold`) for visual symmetry.

### 3.2 Row, Number & Hairline Craft

Quiet fintech list styling shared by activity, claim, refunds, wallet, profile, vaults, settings and receipts. All utilities are token-derived (`apps/web/src/app/globals.css`) and work in light and dark.

| Utility | Meaning | Use |
| :--- | :--- | :--- |
| `.fazer-num` | `tabular-nums lining-nums` + `font-feature-settings` + `-0.01em` tracking | Every aligned number: amounts, balances, counts, fees, percentages. Primary values stay right-aligned and bold. |
| `.fazer-mono` | System mono stack with tabular digits | Codes, addresses, hashes, tickers, contract strings (e.g. `0x3d69...aabd`). |
| `.fazer-meta` | `--muted-foreground`, 12px, regular weight | Secondary metadata: timestamps, network names, counts, footnotes. |
| `.fazer-hairline` | `border-color: var(--hairline)` | The 1px row separator color, quieter than `--border`; pair with `border-t`. |
| `.fazer-divide` | `border-top: 1px solid var(--hairline)` on siblings | Hairline separators between stacked rows inside one card. |
| `.fazer-row` | flex row, `gap-3`, `py-3.5` | Consistent vertical rhythm for stacked list rows. |

Rules: rows inside one card separate with hairlines, never boxes, gaps or heavy borders; primary values keep their existing semantic colors (success/destructive/ink) with the sign attached; labels and metadata stay clearly secondary; card containers and curved glass edges stay exactly as they are.

---

## 4. Layout, Cards & Single-Line Discipline

### 4.1 Strict Single-Line Discipline
- **Mandatory Single Line**: Information cards, balance cards (e.g. `Ready To Mint : 100.00 USDC` and `Balance Indexing : 0.00 USDC`), and collapsed history rows must stay strictly on a single line on both mobile and desktop viewports.
- **CSS Rules**: Always combine `whitespace-nowrap overflow-hidden text-ellipsis` on containers and `truncate` on text spans. Never allow text to wrap into awkward 2-line paragraphs inside metric rows.

### 4.2 Elevation, Borders & Glassmorphism
- **Standard Surface (`.surface`)**: Card background with 1px border and soft drop shadow (`box-shadow: 0 0 0 1px var(--border), var(--shadow-soft)`).
- **Liquid Glassmorphic Tier**: Multi-layer frosted glass for shortcuts and quick actions (`bg-gradient-to-b from-white/90 via-white/60 to-white/35 dark:from-white/[0.14] dark:via-white/[0.07] dark:to-white/[0.02] backdrop-blur-xl border border-white/80 dark:border-white/15`).
- **No Heavy Outer Glows**: Never use saturated blue, purple, or neon outer drop-shadows.

---

## 5. Buttons, Inputs & Interactive Elements

### 5.1 Fazer Standard Theme Pill Button
Used for primary confirmation actions (`[ Start Bridge ]`, `[ Review > ]`, `[ Deposit ]`, `[ Mint ]`):
```tsx
<button
  type="button"
  onClick={onAction}
  className="h-10 min-w-[130px] px-8 rounded-full bg-theme-btn text-white text-[13.5px] sm:text-[14px] font-semibold tracking-tight shadow-sm hover:opacity-90 active:scale-95 transition-all cursor-pointer flex items-center justify-center gap-1.5 select-none"
>
  <span>Action Label</span>
</button>
```

### 5.2 Theme-Matched Action Buttons (The "White on White, Black on Black" Rule)
❌ **CRITICAL ANTI-PATTERN**: Never render solid pitch-black buttons (`bg-foreground text-background`) on light porcelain pages. It looks cheap, disjointed, and breaks the design system.

**Approved Rule**:
- **Light Theme (White Mode)**: Action pills (such as `[ Done ]`, active segmented pills, and mode toggles) MUST use **Pure White Glass**:
  ```tsx
  className="bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50 active:scale-95"
  ```
- **Dark Theme (Midnight Mode)**: Action pills MUST use **Midnight Deep Card Glass**:
  ```tsx
  className="dark:bg-[#12151c] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#1a1e27] active:scale-95"
  ```

### 5.3 Segmented Filter Controls & Pill Toggles
- **Theme Adaptation**: The active pill must be **Pure White** in light mode and **Dark/Black** in dark mode.
- ❌ **Never use inverted solid black pills on light surfaces**.
- **Toggle Mechanism**: Clicking an already active tab or option must cleanly toggle it off (unselect), collapsing the underlying section smoothly.

### 5.4 Flip Input & In-Button Selector Dropdowns
- **Layout Order**: The numeric Amount Input always sits on **TOP** (`58px-66px font-light`), and the Selectors sit **BELOW** on a single row:
  ```
  [ Amount Input: 100 USDC ]
  [ Select Chain ▾ ]    [ Select Token ▾ ]
  ```
- **Dynamic In-Button Labels**:
  - Before selection: `Select chain ▾`
  - After selection: `[Chain Icon] Arc ▾`
  - Eliminates separate, floating label rows above the dropdowns.
- **Progressive Disclosure**: Details panels and action buttons stay collapsed until both network and token are selected and their popovers are closed.
- **Drop-Up Popovers**: In bottom drawers and desktop popups near the bottom of the viewport, popovers must open as **DROP-UP** (`bottom-full mb-2` / `bottom-12.5`), never dropping downwards where they clip off the screen edge.

---

## 6. Transaction History & List Rows - Overlapping Stacked Card Deck + `Fazer_Wizard`

### 6.1 Architectural Principle
Transaction history, token, notification, refund, and DeFi activity items must NEVER display every piece of metadata inline and must NEVER use old flat `space-y-2` inline-accordion rows. Every list uses Fazer's signature overlapping stacked card deck, and tapping any row opens a clean bottom-anchored `Fazer_Wizard` (`DrawerPortal`) detail sheet.

### 6.2 Signature Overlapping Stacked Card Deck (Default Collapsed State)
Always import `STACKED_CARD_CLASS` and `STACKED_CARD_OVERLAP` from `apps/web/src/lib/stacked-card.ts` inside `<ul className="flex flex-col">` (never `space-y-2`):
```tsx
<li className={cn(STACKED_CARD_CLASS, index > 0 && STACKED_CARD_OVERLAP)}>
  <button type="button" onClick={() => setSelected(item)} className="flex w-full items-center justify-between gap-2.5 px-[18px] py-4 sm:px-5 sm:py-[18px] text-left cursor-pointer">
    ...
  </button>
</li>
```
- **Left**: Official circular/squircle avatar or token icon, bold primary title (`@handle`, asset name, or event title), and 1 concise muted subtitle line (`Sent · Dec 19`, `Swap · Completed`, `USDC · $1.00`).
- **Right**: Crisp bold amount (`fazer-num`, `whitespace-nowrap`) with optional muted token unit (or relative timestamp for Notifications).
- **No inline chevrons or dumps**: No `ChevronDown` accordion toggle, no visible hash, no transfer ID, and no inline details drawer inside the list.
- **Canonical reference surfaces**: Home Tokens (`token-chain-list.tsx`), Activity (`activity.tsx`), Notifications (`notifications-drawer.tsx`), Vault Activity (`vault-activity-list.tsx`), Asset Detail History (`asset-detail-sheet.tsx`), and Refunds (`refunds-view.tsx`).

### 6.3 Detail Inspection via `Fazer_Wizard` (`DrawerPortal`) Bottom Sheet
Clicking any stacked card opens a canonical bottom-anchored `DrawerPortal` sheet (`rounded-t-[36px]`, drag handle, centered title, circular `X` close button):
1. **Hero**: Avatar/logo, primary title, large signed amount (`text-[26px] font-bold fazer-num`), and concise status line.
2. **Grouped Metadata Card** (`rounded-[22px] bg-muted/40 dark:bg-muted/20 border border-border/60 px-4 py-3 space-y-2.5 text-[12.5px] sm:text-[13px]`): single occurrence of each property (Status, To/From with copy, Network icon + name, Date/Time, Transaction Hash with copy + explorer link, optional Code/Payment ID).
3. **Pinned Bottom Action**: Render the primary action (`Claim`, `Copy Claim Link`, `View Transaction`, etc.) inside `WizardFooter` so it stays anchored at the bottom of the sheet.
4. **Hard Ban on Inline History Accordions**: Never build new inline slide-down accordions for transaction, notification, refund, or activity lists. (Only non-obvious Settings rows like Internal limits / Daily limit keep a 1-line inline expansion.)

### 6.4 Pagination Rules (10 Transactions per Page)
- **Strict Limit**: History must be paginated at strictly **10 transactions per page** (`PAGE_SIZE = 10`).
- **Centered Controls**: Rendered at the bottom of the list when `totalPages > 1`:
  ```
  [ < Previous ]   [ 1 ]   [ 2 ]   [ Next > ]
  ```
- **Button States**:
  - `Previous` is disabled on Page 1 (`opacity-35 cursor-not-allowed`).
  - `Next` is disabled on the last page.
  - Active page pill is highlighted in `.bg-theme-btn text-white`.
  - Switching pages automatically collapses open drawers to maintain a clean layout.
- **Header Live Status**: Displays `(14 transactions • Page 1 of 2)`.

---

## 7. Quick Actions Section (Desktop Right Aside)

The Right Aside Quick Action component (`@/components/aside-quick-start.tsx`) provides 1-click access to core Fazer utilities without page navigation:

### 7.1 Default State & First 3 Actions
- **First 3 Visible Actions (Collapsed State)**: Strictly **Settings | Send | Portfolio**.
  ```
  [ Settings ]   [ Send ]   [ Portfolio ]
                     ∨
  ```
- **Center Chevron Toggle**: Collapsed card displays a single centered chevron down button (`ChevronDown`). ❌ Never use bulky text buttons like `More ▾`.

### 7.2 Expanded 3x3 Grid
- Expanding reveals the full 9 actions:
  - Row 1: `Settings`, `Send`, `Portfolio`
  - Row 2: `Claim`, `Add USDC`, `Bridge`
  - Row 3: `Vault`, `Chat`, `Gateway`
- **Bottom Control Bar**:
  - **Left**: `Reset` button (`RotateCcw`). ⚠️ **STRICT VISIBILITY RULE**: The Reset button is ONLY shown when the user is in Edit mode AND has customized their order (`isEditing && isCustomized`). When "Done" is clicked, Reset is completely hidden!
  - **Center**: Chevron Up (`ChevronUp`) collapse button.
  - **Right**: `Edit` / `Done` button. Must have balanced inward padding (`pr-2` on `w-20` wrapper), never pinned directly against the right border.
  - **Done Button Theme Styling**: Follows Section 5.2 (White on white theme, Black on black theme).

### 7.3 Edit Mode & Reordering Rules (Tap to Rearrange)
- ❌ **No Clunky HTML5 Native Drag**: Do not use native HTML5 drag-and-drop (`draggable={true}`). Native HTML5 drag renders blurry, jagged browser ghost clones and triggers glitchy drag events.
- **Approved Interaction: Tap to Rearrange**:
  - Tapping `Edit` starts a gentle, subtle iOS/Android app launcher jiggle animation (`animate-jiggle-1` and `animate-jiggle-2`).
  - Tapping any icon selects it with a primary glowing ring halo (`ring-2 ring-primary ring-offset-2`).
  - Tapping a second icon smoothly swaps their positions using Framer Motion physics-based spring layout transition (`stiffness: 420, damping: 28`).
  - **Instruction Line**: In edit mode, render a clean, subtle pill: `Tap items to rearrange`. When an item is selected, it dynamically reads: `Tap another item to swap places`. When Done is clicked, the instruction pill disappears.
- **Per-User Scoped Storage**: Custom orders are persisted in `localStorage` under `fazer_quick_actions_order_<address>` so every user wallet remembers its own layout.
- **Route Navigation Reset (Zero Auto-Extend Bug)**: The aside card must be keyed with `${storageKey}-${pathname}`. Whenever the user clicks a route on the left rail (`Chat`, `Bridge`, `Vaults`, etc.), the right aside card unconditionally resets to its closed/collapsed state. It must NEVER auto-extend or stay open across route transitions.

---

## 8. Mobile Send Flow & Custom Virtual Keypad Standards

The Send experience (`@/app/send/compose.tsx` and `@/components/send-drawer.tsx`) is engineered as a zero-scroll, high-polish native app interface:

### 8.1 Zero-Scroll Viewport Discipline
- ❌ **No Scrollbars**: The Send screen/drawer must NEVER show a vertical scrollbar. Everything (recipient, amount, asset badge, balance, quick chips, virtual keypad, review button) must fit cleanly into the viewport height (`overflow-hidden`).
- **Vertical Spacing Rhythm**: Balanced `gap-3` to `gap-4` between rows to ensure buttons never cramp or overlap.

### 8.2 Clean Top Area & Recipient Positioning
- ❌ **No Redundant Header**: Remove redundant `Enter Amount` header text above the form.
- **Recipient Chip as Header**: The top section displays the recipient chip directly:
  ```
  [Back Button]          [ (Icon) Paying 0xd448...F178 ]
  ```
- **Elevated Big Amount**: The numeric amount display sits directly underneath the recipient chip, cleanly centered and prominent (`text-5xl sm:text-6xl font-light tracking-tight`).

### 8.3 Over-Balance Dynamic Red State
- When entered amount is **less than or equal to** available balance: Amount renders in neutral foreground (`text-neutral-900 dark:text-white`).
- When entered amount **exceeds** available balance: Amount IMMEDIATELY transitions to vibrant error red (`text-destructive`), signaling insufficient funds before submission.
- The `Review >` action button stays disabled until a valid amount within balance is entered.

### 8.4 Virtual Numeric Keypad (No Native Mobile Keyboard)
- ❌ **Never trigger mobile OS keyboard popups** for amount entry. Native mobile keyboards push page elements off-screen and break viewport layouts.
- **Approved Virtual Keypad**: Built directly into the UI with a 4-row 3-column layout:
  ```
  1    2    3
  4    5    6
  7    8    9
  .    0    ⌫
  ```
- Keys use smooth tactile feedback (`active:scale-95 duration-100`), liquid glass styling, and support standard backspace and single decimal point.

### 8.5 Asset Quality & High-Fidelity Vector SVGs
- ❌ **No Low-Res PNGs, Pixelated Icons, or Cheap Emojis**: Never use generic emoji or blurry image captures for blockchains and tokens.
- **Mandatory SVG Brand Assets**: Always use official, crisp vector SVGs from `public/brand/`:
  - `arc.svg`, `ethereum.svg`, `arbitrum.svg`, `base.svg`, `optimism.svg`, `polygon.svg`, `solana.svg`, `avalanche.svg`
  - Social brands: `x.svg`, `farcaster.svg`, `github.svg`, `discord.svg`, `telegram.svg`

### 8.6 Mode Selection Layout Symmetry (Social Profile vs Crypto Wallet)
- **Labeling Symmetry**:
  - Option 1: `Social Profile`
  - Option 2: `Crypto Wallet`
- **Strict 5-Logo Non-Overlapping Alignment**:
  - ❌ **No Overlapping (`-space-x-*`)**: Never overlap social icons while keeping crypto icons spaced. Both rows must have identical, clean non-overlapping spacing (`gap-1.5 shrink-0 pl-1`).
  - **Social Profile (5 Logos)**: `X` (`/brand/x.svg`), `Telegram` (`/brand/telegram.svg`), `Discord` (`/brand/discord.svg`), `GitHub` (`/brand/github.svg`), `Farcaster` (`/brand/farcaster.svg`).
  - **Crypto Wallet (5 Logos)**: `Ethereum` (`/brand/ethereum.svg`), `Solana` (`/brand/solana.svg`), `Arc` (`/brand/arc.svg`), `Base` (`/brand/base.svg`), `Optimism` (`/brand/optimism.svg`).
  - Both rows render circular `size-6 sm:size-[26px]` official vector brand SVGs with soft shadows (`shadow-2xs`), completely separated and symmetrically balanced.

---

## 9. Chat Module Standards & Privacy Polish

The Chat module (`@/features/chat/` and `@/components/chat-drawer.tsx`) reflects private, direct Web3 communication:

### 9.1 Skeleton Loading Experience
- When conversations or contacts are loading, render smooth, pulsing skeleton placeholders (`rounded-full size-10 bg-muted/60` for avatars, `h-3 rounded-full bg-muted/50` for lines).
- Avoid displaying static fake hardcoded faces during transition states.

### 9.2 Privacy Header & Clutter Removal
- ❌ **No Redundant Footer Banners**: Remove duplicate 2-line promo banners like `Direct E2E Chat & Instant USDC Transfer` or `End to end encrypted` from bottom cards.
- **Single E2E Indicator**: A single, clean `E2E Encrypted` lock badge at the top right of the messages card is sufficient.

---

## 10. Left Navigation Rail Order

The main navigation rail (`@/components/app-nav.tsx`) must strictly follow the canonical order across both desktop rail and mobile navigation:

1. **Home** (`/wallet` - `House`)
2. **Send** (`/send` - `Send`)
3. **Claim** (`/claim` - `ArrowDownToLine`)
4. **Bridge** (`/bridge` - `ArrowLeftRight`)
5. **Vault** (`/vaults` - `ShieldCheck`)
6. **Gateway** (`/gateway` - `Landmark`)
7. **Chat** (`/chat` - `MessageSquare`)
8. **Settings** (`/settings` - `Settings`)

---

## 11. Desktop Drawer Middle Alignment & Backdrops

### 11.1 Desktop Main-Section Alignment (`DrawerPortal`)
- **Root Problem**: On desktop, the Left RailNav (`252px`) and Right Aside (`340px`) have asymmetric widths. Standard screen-wide viewport centering pushes modals 44px to the right of website content.
- **Approved Solution**: Always render bottom sheet drawers through `DrawerPortal` (`apps/web/src/components/drawer-shell.tsx`) with matching `AppShell` geometry (left spacer `w-[88px]/w-[252px]`, center wrapper `max-w-[620px]`, right spacer `w-[340px]`).

### 11.2 Pure Glassmorphic Blur Backdrops
- ❌ **No Dark/Grey Overlay Tint**: Never use `bg-black/60` or opaque grey tint overlays.
- **Approved Treatment**: Pure glassmorphic blur `backdrop-blur-md bg-transparent`. Preserves underlying theme colors without washing the page in dull grey.

### 11.3 Zero-Jitter Scrollbar Gutter Stabilization
- ❌ **Never toggle `overflow: hidden` on root `html`/`body` on desktop**: Setting `overflow: hidden` collapses the reserved scrollbar gutter, causing centered pages to jump horizontally.
- **Approved Treatment**: Keep desktop scrollbars permanently active; intercept non-modal background wheel and touch events via `useLockBodyScroll`.

---

## 12. Previously Corrected Mistakes - Never Reintroduce

| Rejected Implementation | Approved Permanent Replacement | Permanent Design Rule |
| :--- | :--- | :--- |
| **Solid black Done button in light mode (`bg-foreground`)** | Pure white glass button with soft shadow & border (`bg-white text-neutral-900`) | Buttons must match active theme surface (white on white theme, black on dark theme). Never use inverted solid black buttons. |
| **Reset button visible after exiting Edit mode** | Reset button ONLY visible when `isEditing && isCustomized` | When user taps "Done", Reset button must immediately hide. |
| **Social media icons overlapping while crypto icons spaced** | Both rows render exactly 5 non-overlapping logos (`gap-1.5`) | Social Profile (X, TG, Discord, GH, FC) and Crypto Wallet (ETH, SOL, Arc, Base, OP) must have matching non-overlapping spacing. |
| **Clunky native HTML5 drag ghost & broken reordering** | Buttery smooth Tap-to-Rearrange with Framer Motion spring physics | Never use native HTML5 drag. Use smooth tap-to-swap with spring layout animations. |
| **Missing "Tap items to rearrange" instruction line** | Subtle instruction pill visible exclusively during Edit mode | Provide clear, minimal feedback during rearrangement; remove on Done. |
| **Right Quick Action card expanding automatically on left nav click** | Keyed Aside with `${storageKey}-${pathname}` and route change reset | AsideQuickStart must unconditionally collapse on navigation; never stay open or auto-extend. |
| **Quick Action order defaulting to Send / Claim / Add USDC** | Default order: strictly `Settings`, `Send`, `Portfolio` as top 3 | Top 3 quick actions must be Settings, Send, Portfolio. |
| **`More ▾` / `Less ▴` text buttons in Quick Actions** | Clean single chevron icons (`ChevronDown` to expand, `ChevronUp` to collapse) | Expansion controls must be sleek centered chevron icons without text buttons. |
| **Send screen cramped with vertical scrollbar** | Zero-scroll layout with balanced vertical rhythm | Send modal must fit 100% within viewport height with zero vertical scrollbars. |
| **Mobile browser keyboard popping up on amount input** | Custom on-screen virtual keypad (1-9, ., 0, ⌫) | Never pop up OS keyboard on mobile amount screen; use integrated virtual keypad. |
| **Duplicate "Enter Amount" header on Send screen** | Removed header; replaced with `Paying 0x...` recipient chip | Keep send header minimal; use recipient chip as top identifier. |
| **Over-balance amount remaining neutral color** | Dynamic error red transition (`text-destructive`) when amount > balance | Instantly warn user when entered amount exceeds balance by turning amount red. |
| **Low-res or missing chain/social SVGs** | Official crisp vector SVGs from `public/brand/` | Always use official brand SVGs; never low-res images or emojis. |
| **Chat section showing static hardcoded contacts on load** | Shimmer skeleton loading cards and avatar circles | Render smooth pulsing skeleton loading states during mock/API retrieval. |
| **Redundant "Direct E2E Chat & Instant USDC Transfer" footer banner** | Removed footer banner completely | Single E2E lock badge in card header is sufficient; remove redundant promo footers. |
| **Left RailNav random item order** | Canonical order: Home, Send, Claim, Bridge, Vault, Gateway, Chat, Settings | Strictly maintain the canonical 8-item navigation rail order. |
| **Yellow / orange lightning icon next to Direct Mint & Forwarding** | Removed yellow icons; clean text labels with neutral indicators | Never introduce yellow, orange, or arbitrary bright icon colors without an explicit design token requirement. |
| **Arbitrary colored text & background highlights** | Clean typography on porcelain/midnight canvas | Never highlight ordinary text using colored background containers or decorative badges. |
| **All transaction details shown immediately in history** | Compact 2-line overlapping stacked card (`STACKED_CARD_CLASS` + `STACKED_CARD_OVERLAP`) | Keep every list row clean and compact; reveal full metadata only inside a `DrawerPortal` (`FAZER_WIZARD`) detail sheet on click. |
| **Static or old inline-accordion transaction/refund rows (`space-y-2` + `ChevronDown`)** | Overlapping stacked card deck opening a `DrawerPortal` (`FAZER_WIZARD`) detail sheet with pinned `WizardFooter` | Never use flat `space-y-2` inline accordions for Tokens, Activity, Notifications, Refunds, or History - always use `STACKED_CARD_CLASS` / `STACKED_CARD_OVERLAP` + `DrawerPortal`. |
| **Duplicate "Date and Time" & "Execution Mode" lines in drawer** | Single occurrence of each metadata property in logical order | Audit drawer items to ensure zero duplicated property rows. |
| **Infinite transaction loading causing clutter and lag** | Paginated list with 10 transactions per page (`PAGE_SIZE = 10`) | Never render unbounded transaction lists; provide clean centered `(< Previous) [1] [2] (Next >)` controls. |
| **Bright blue lightning icon in Quick Actions header** | Clean text-only `Quick Action` header | Do not add bright colored icons or badges to clean section headers. |
| **"Instant Actions" subtitle in Quick Actions** | Removed subtitle completely | Avoid redundant explanatory subtitles when the title is self-evident. |
| **Action-count badges (`3 ACTIONS` / `9 ACTIONS`)** | Removed count badges | Do not clutter section headers with unnecessary numerical tags. |
| **Desktop 4-shortcut bar (`CCTP`, `Gateway`, `Vault`, `Chat`) below Hero** | Completely hidden on desktop (`md:hidden`); preserved on mobile | Desktop uses the right sidebar Quick Actions; avoid duplicating feature shortcuts in the main column. |
| **Clunky slide-to-transfer bar in CCTP Bridge** | Fazer standard action pill button `[ Start Bridge ]` | Use standard 1-click action buttons with clear validation states rather than friction-heavy sliders. |
| **Abrupt bridge execution layout jump** | Smooth accordion shrink of top card & downward slide-out of tracker | Animate transaction state changes smoothly without component pop-in or sudden layout jumps. |
| **Dropdown popovers cutting off at bottom of desktop drawer** | Drop-up popovers (`bottom-full mb-2` / `bottom-12.5`) | Popovers positioned near the bottom of drawers must open upwards to prevent viewport clipping. |
| **Inverted black filter pill in light theme (`bg-foreground`)** | Pure white active pill in light theme, dark/black pill in dark theme | Filter pills must match the active surface theme, never solid black on light mode. |
| **Overlaid network badges on USDC icons** | Pure standalone USDC token logo | Do not clutter primary asset icons with overlaid badges when network is already stated in the row. |
| **Countdown timer & fast-forward demo buttons in Gateway** | Clean pulsing `In Progress...` attestation state | Production indexing is webhook-driven; never display artificial countdown timers in the UI. |
| **Duplicate 2x/3x balance additions & stacked notifications** | Dedicated `useEffect` hooks with unique ID tracking refs | State updater functions must be pure; never dispatch side effects inside `setState((prev) => ...)`. |
| **Desktop bottom drawers biased 44px right (`mx-auto`)** | `DrawerPortal` with matching `AppShell` grid geometry | Bottom sheet drawers must align directly over the middle content column (`<main>`). |
| **Heavy dark grey/black backdrop overlay (`bg-black/60`)** | Pure glassmorphic blur (`backdrop-blur-md bg-transparent`) | Backdrops must preserve underlying theme colors without dull grey/black tinting. |
| **Horizontal page jumping on drawer open/close** | Stable desktop scrollbar gutter + event-based `useLockBodyScroll` | Never toggle `overflow: hidden` on root `html`/`body` on desktop. |
| **Desktop `PageHeader` clutter (theme toggle & subtitles)** | Centered page title with zero toggles or subtitles | Keep desktop headers perfectly symmetrical and minimal. |
| **Desktop right aside "Arc testnet" / "Test USDC only" card** | Removed completely from `<aside>` in `AppShell` | Desktop right sidebar contains only `AsideQuickStart`; remove redundant testnet disclaimer cards. |
| **Quick Action card sitting higher than middle column cards** | Aligned `<aside>` with `pt-16` matching `PageHeader` height (64px) | The top of the desktop Quick Action card must be level with the top of middle section cards. |
| **"Quick Action" title font & top divider line cluttering card** | Removed title font and top line; render clean logos directly | Quick Action card displays pure action buttons directly with balanced padding. |
| **Blue outline or blue text on quick action pills** | Pure white porcelain button in light mode, dark card in dark mode | Quick action pills next to protocol names must strictly follow theme cards (`bg-white dark:bg-card text-foreground border border-border shadow-2xs`). Never use blue text or blue borders. |
| **Blue/purple blur on `WITHDRAW ALL` / `MAX` input buttons** | Theme-matched pure white pill in light theme, midnight dark card in dark theme | Input micro-actions must never use `bg-primary/10 text-primary`; always use theme-matched cards (`bg-white dark:bg-card text-foreground border border-border/80 shadow-2xs`). |
| **Left-aligned `AMOUNT` column in 3-column metric cards** | Centered alignment (`text-center`) for the middle column | Middle column metric must use `text-center` for perfect geometric balance between left-aligned asset and right-aligned USD value. |
| **Undersized floating pills or giant full-width action buttons in expanded positions** | Balanced 2-column grid (`grid grid-cols-2 gap-2.5 pt-2 border-t border-border/40`) with `h-10 rounded-full` | Action buttons in expanded positions must use VaultCard parity: `[ View Details ↗ ]` (left) and `[ Withdraw ]` (right) spanning equal halves. |
| **Blue tint on `[ Yield ]` badges** | Monochrome porcelain badge (`bg-white dark:bg-card text-foreground border border-border/80 shadow-2xs`) | Status tags and yield indicators must never use saturated blue backgrounds; adhere strictly to porcelain theme styling. |

---

## 13. DeFi Vault Positions & Portfolio Standards

### 13.1 Collapsed Position Row Discipline
- **Monochrome & Theme-Matched Quick Actions**: The collapsed `Withdraw` pill button next to protocol name must match the surface theme (`bg-white dark:bg-card border border-border shadow-2xs text-foreground`). ❌ **Never render blue, orange, or colored outline buttons** in collapsed list rows.
- **Single-Line Metric Format**: Collapsed rows show only essential summary: Protocol Logo (40px circular container) + Protocol Name + Theme-Matched `Withdraw` Pill, with right-aligned USD value and animated Chevron indicator.

### 13.2 Expanded Accordion Details & 3-Column Metric Geometry
- **3-Column Metric Box Geometry & Alignment Rules**:
  - `SUPPLIED`: Left column (`text-left`) showing official SVG token badge + symbol.
  - `AMOUNT`: Middle column **MUST BE `text-center`** (`text-[11px] font-semibold text-muted-foreground uppercase` and `text-[13px] font-bold text-foreground mt-1.5`). Never `text-left`, ensuring it sits in the true geometric center between `Supplied` and `USD Value`.
  - `USD VALUE`: Right column (`text-right`) showing current formatted dollar value.
- **Yield & Status Badges**:
  - ❌ **No Blue Tint on Text Badges**: Never use `bg-primary/10 text-primary` or `dark:text-blue-300` for badges like `[ Yield ]`.
  - Must use theme surface: `bg-white dark:bg-card text-foreground border border-border/80 shadow-2xs` in light theme, and dark card glass in dark theme.

### 13.3 Action Buttons Sizing & VaultCard Parity
- ❌ **No Giant Full-Width Action Buttons**: Never render an oversized, full-width `w-full` button spanning the entire card width for single actions in expandable rows.
- ❌ **No Undersized Floating Pills**: Never render small `h-8.5 px-4` pills floating awkwardly to the side.
- **Two Balanced 2-Column Action Buttons (`grid grid-cols-2 gap-2.5`)**:
  ```
  [      View Details ↗      ]   [         Withdraw         ]
  ```
  - **VaultCard Geometry Parity**: Expanded actions use the exact same balanced 2-column grid geometry as `VaultCard` (`grid grid-cols-2 gap-2.5 pt-2 border-t border-border/40`).
  - `[ View Details ↗ ]`: Left action button (`h-10 rounded-full border border-border/80 bg-white dark:bg-card text-foreground shadow-2xs`) deep-linking to the specific vault page (`/vaults?vault=<id>`).
  - `[ Withdraw ]`: Right primary action button (`h-10 rounded-full bg-theme-btn text-white shadow-md`) triggering the instant withdrawal drawer.
- **Theme-Matched Micro Action Pills (`WITHDRAW ALL`, `MAX`)**:
  - ❌ **No Blue Blur or Saturated Highlighting**: Pills like `WITHDRAW ALL` and `MAX` inside input containers must never use blue/purple blur (`bg-primary/10 text-primary`).
  - **Pure Theme Surface**: Rendered in pure white in light mode (`bg-white text-foreground border border-border/80 shadow-2xs`) and midnight dark card glass in dark mode (`dark:bg-card dark:text-white dark:border-white/15`).
- **Fault-Tolerant Withdrawal Handling**: Vault lookup must use fuzzy matching and fallback synthesis so clicking `Withdraw` immediately opens `VaultWithdrawDrawer` with zero lag or unhandled exceptions.

---

## 14. Pre-Implementation Design Checklist

Before marking any UI task complete, the developer or agent MUST verify:

- [ ] **Design System Audited**: Have I reviewed `docs/FAZER_DESIGN_SYSTEM.md` for existing patterns?
- [ ] **Theme-Matched Buttons**: Are action buttons pure white on white theme and midnight black on dark theme (NO solid inverted black pills)?
- [ ] **No Blue Blur or Blue Outlines on Action Pills**: Are pills (`Withdraw`, `WITHDRAW ALL`, `MAX`, `Yield`) pure white in light mode and dark card in dark mode (NO `bg-primary/10 text-primary` or `border-blue-500`)?
- [ ] **3-Column Metric Balance**: Is the middle column (`AMOUNT`) centered with `text-center`?
- [ ] **Position Action Geometry**: Do expanded position action buttons use the balanced 2-column grid (`grid grid-cols-2 gap-2.5`) with `h-10 rounded-full` matching `VaultCard` parity?
- [ ] **Quick Action Rules**: Are the first 3 actions strictly Settings | Send | Portfolio? Does Reset hide on Done?
- [ ] **Tap to Rearrange**: Does quick action reordering use clean tap-to-swap with spring physics (NO native HTML5 drag)?
- [ ] **Send Screen Zero-Scroll**: Does the send screen fit 100% into the viewport without scrollbars?
- [ ] **Virtual Numeric Keypad**: Is the virtual keypad used on mobile instead of native OS keyboard?
- [ ] **Dynamic Over-Balance State**: Does amount turn red (`text-destructive`) when amount > available balance?
- [ ] **SVG Assets Enforced**: Are official vector SVGs used for all network logos and platform badges?
- [ ] **Navigation Order**: Does left rail follow canonical order (Home, Send, Claim, Bridge, Vault, Gateway, Chat, Settings)?
- [ ] **Visual Consistency**: Are all icons monochrome or established semantic colors (no yellow/orange icons)?
- [ ] **Single-Line Discipline**: Are balance cards, metric rows, and history items strictly on a single line?
- [ ] **Expandable History Pattern**: Does transaction history collapse to a compact 1-line view and expand only on click?
- [ ] **Pagination Enforced**: Is transaction history paginated at 10 items per page with centered controls?
- [ ] **Drop-Up Popovers**: Do selectors inside bottom drawers open upwards without clipping off-screen?
- [ ] **Desktop Drawer Alignment**: Are bottom sheets centered over `<main>` via `DrawerPortal`?
- [ ] **Pure Glassmorphic Backdrops**: Are drawer backdrops pure blur with zero dark grey tint?
- [ ] **Zero Layout Shift**: Are desktop scrollbar gutters permanently stable with 0px horizontal jitter?
- [ ] **No AI Attribution**: Are all commit messages and code files free of `Co-Authored-By` or AI tags?
- [ ] **No Decorative Inline Icons**: No sparkle/star (`Sparkles`) or other decorative icons inside text lines, notes or labels.
- [ ] **Reuse Existing Flows**: Onboarding is Sign in → `/setup` (wallet → password → passkey). Never build a parallel replacement UI for an existing flow.
- [ ] **Typecheck Clean**: Does `pnpm -r typecheck` pass with 0 errors?

## 16. Functional Elements Color Discipline & Anti-Regression Rules

### 16.1 Toggle Switches (`Switch`) & Agreement Checkboxes
- ❌ **No Purple Glow or Neon Smoke on Checkboxes**:
  - Never wrap checkboxes in fuzzy purple drop shadows or neon smoke effects (`shadow-[0_2px_8px_rgba(128,80,181,0.4)]`).
  - Active checkboxes MUST use crisp flat standard blue (`#2563eb` / `bg-blue-600`) with zero fuzzy glow or neon smoke blur (`shadow-none`).
- ❌ **No Purple On Switches / Toggles**:
  - Even if the app's brand theme or header palette is Dark Purple, interactive system toggles (`SwitchPrimitive.Root`) MUST be standard clean blue (`data-[state=checked]:bg-[#2563eb]`).
  - Do NOT inherit `--primary` for functional switches. System toggles indicate state (ON/OFF) and must remain familiar and crisp.

### 16.2 Links & Tertiary Navigation (`terms of use`, `Go Claim Here Instantly >`)
- ❌ **No Unreadable Deep Violet or Pinkish-Purple on Inline Links**:
  - Hyperlinks, terms links (`terms of use`), and action redirect lines (`Got Paid ? Go Claim Here Instantly >`) MUST use standard accessible blue (`--link: #2563eb` in light mode, `#3b82f6` in dark mode).
  - Never style text links with low-contrast dark purple or saturated violet that blends into dark card backgrounds.

### 16.3 Single Wallet Address Field in Claim Flow
- ❌ **No Redundant Double Wallet Address Confirmation**:
  - Never force users to paste the exact same `0x…` address twice into a second "Confirm wallet address" box.
  - Users enter their Arc EVM wallet address (`0x…`) once in a single input with a compact header row showing `Wallet address` on the left and `/brand/arc.svg` + `Arc Network` on the right.
  - Never repeat the big USDC amount, `"Signed in with ..."` banner, `"Going to ..."` helper text, or a `Cancel` button inside `ClaimDestination`, because the top `PaymentSummaryHero` and `ClaimStepper` already show the payment amount and auth state.

---

## 17. Pre-Implementation Design Checklist

- ❌ **Never** put a sparkle/star icon (`Sparkles`, `Star`, `Wand`) or any other decorative icon inside a text line, note, hint or label. Text stays plain text.
- ❌ **Never** add "Local Demo" / developer banners to user-facing screens.
- ✅ Sign-in continues into the existing `/setup` page (wallet, password, optional passkey). Dummy/mock behaviour lives in the API mocks only, never as a new UI on the sign-in page.
- ✅ `/setup` uses the same split layout as `/sign-in` (BrandPanel with the Fazer logo on the left, the steps on the right). Never a lone empty page.
- ✅ Onboarding is strict: Google sign-in always returns to `/setup`. Home or any other app page never renders, and other API routes refuse (proxy), until the wallet and password are done.
- ❌ No light blue (`bg-primary`) on step badges or primary buttons. Use the dark blue `bg-theme-btn text-white`.
- ✅ `/setup` is two stages with a `1 --- 2` stepper and no long intro paragraph: (1) wallet, password, optional passkey; (2) profile: a unique `@username`. Home opens only after both.
- ✅ The username field types sample names (`steve`, `ella`, `vitalik.eth`…) and deletes them as a placeholder animation, which stops once the field is focused. Keep it to a title, the `@` field and one button, with no extra instructions.
- ✅ Setup buttons are white glass in light theme (`bg-white/70 backdrop-blur-md border border-border/80`) and dark card in dark theme.

---

## 18. Onboarding, Setup Flow & Sign-In Permanent Corrections

### 18.1 Sign-In Agreement Checkbox Alignment & Clean Typography
- ❌ **Never use `items-start` with top-margin offsets on single-line checkboxes**: Placing `mt-0.5` on the checkbox span with `items-start` misaligns the box from the text baseline.
- ✅ **Always use `items-center`**: `<label className="flex items-center gap-2.5 ...">` with NO top-margin offset on the checkbox span. The checkbox and text MUST share the exact same horizontal center axis.
- ❌ **Never place a trailing period (`.`) after inline legal links**: `By signing in you agree to the terms of use` must end cleanly without a trailing dot that looks awkwardly detached from the linked text.

### 18.2 Sign-In Bottom Tertiary Link & Disclaimer Cleanup
- ❌ **No Clutter Disclaimers on Sign-In**: Never clutter the sign-in card with `Arc testnet only. Test USDC has no real value.`
- ✅ **Single Clean Bottom Link**: Place the claim redirect at the bottom of the right panel:
  ```tsx
  <p className="mt-auto pt-4 text-center text-[13.5px] text-muted-foreground">
    Got Paid Already ?{" "}
    <Link href="/claim" className="font-semibold text-[#2563eb] dark:text-[#3b82f6] underline-offset-4 hover:underline">
      Claim Here
    </Link>
  </p>
  ```

### 18.3 Claim Destination Hero Amount Hierarchy (No Squished Pills)
- ❌ **Never squish amount and subtitle horizontally inside a capsule**: Placing `(Logo) 24.80 USDC Ready To Claim` side-by-side inside an elongated pill with grey highlight background and borders looks clumsy and broken.
- ✅ **Standard Vertical Hero Hierarchy**:
  - Remove all pill backgrounds and borders.
  - **Top Row**: Big, bold balance (`24.80 USDC`, `text-[28px] sm:text-[32px] font-bold tracking-tight`) with crisp official USDC coin icon (`size-8.5`, 34px) beside it.
  - **Bottom Row**: Subtle, centered subtitle (`Ready to claim`, `text-[12.5px] font-medium text-muted-foreground`) directly beneath the balance.

### 18.4 Setup Card 2: Password Setup Cleanliness
- ❌ **Never duplicate card headers as input labels**: If the step card header already states `② Choose a password`, never add an immediate duplicate label `Choose a Password` right below it.
- ✅ **Clean Input Structure**:
  - The first input renders with a clean placeholder (`Password`) and screen-reader accessible label (`sr-only`).
  - Second input label: `Re Enter Password`.
  - Helper rule text: Strictly `At least 8 characters` - remove verbose phrases like `. A short phrase is easy to remember and hard to guess.`
  - Remove verbose explanatory paragraphs like `It approves payments above your limit, on any device. Fazer keeps only a scrambled form of it, never the password.`

### 18.5 Setup Action Buttons & Step Badges
- ❌ **Never use solid black pills (`bg-slate-900`) or bright neon purple (`bg-primary`)**:
- ✅ **Canonical Fazer Midnight Gradient**: Setup action buttons (`Save password`, `Add a passkey`, `Continue`, `Complete Setup`) and active step badges (`state === "now"`) MUST use `bg-theme-btn text-white shadow-sm hover:opacity-90 select-none` (`--btn-grad-from/via/to`).

### 18.6 Step 2: Fazer ID (Payment Handle) & Live Typewriter Animation
- ❌ **Never treat Step 2 as a generic "Display Name"**: Step 2 is explicitly **Claim your Fazer ID** - a unique handle used directly for sending and receiving payments.
- ✅ **Strict Validation Rules**:
  - Length: 3 to 20 characters.
  - Must contain at least 3 letters (e.g., `zax`, `zax_`, `zax_01` are valid; `98765`, `Vi`, `dev@` are invalid).
  - Allowed characters: Strictly lowercase letters `[a-z]`, digits `[0-9]`, and underscore `_`. No special characters.
  - Live feedback: Emerald border + `✓ @{id} is available` when valid; red border with specific error when invalid.
- ✅ **Live Typewriter Placeholder Animation**:
  - While empty, dynamically types, pauses, and backspaces rotating sample handles:
    `Claim your Id @steve` → `Claim your Id @foxy` → `Claim your Id @edward` → `Claim your Id @elon`.
  - Disappears immediately on focus/typing with `@` prefix inside the input.

### 18.7 Full Session & Mock Lifecycle Reset on Logout
- ❌ **Never allow stale mock data across sign-outs**: Never let a previous test session or static `0x1111...1111` address persist into a new login.
- ✅ **Complete Wipe on Sign-Out**: `POST /api/auth/sign-out` wipes all session cookies (`fazer_mock_session`, `fazer_mock_wallet`, `better-auth.session_token`) with `Max-Age=0` and 1970 expiration dates, while client-side `signOut` clears all local storage. Every subsequent login generates a 100% fresh, random dynamic wallet address.

---

## 19. User Profile Page Architecture & Standards

### 19.1 Identity Header & Visual Hierarchy
- **Header Avatar & Information Structure**:
  - Top: Large clean avatar (`size-20` / 80px) with subtle ring border (`ring-2 ring-primary/20`) and fallback uppercase initial.
  - Middle: Fazer ID prominently displayed as `@fazerid` (`text-xl font-bold tracking-tight text-foreground`).
  - Secondary: User display name / email if available in muted subtle tone (`text-xs text-muted-foreground`).
  - Action Row: Clean pill buttons for **Edit Profile** and **Profile Settings** (`bg-theme-btn text-white` for primary action, `variant="secondary"` for settings).

### 19.2 Expandable Wallet Address & Social Accounts Row (Floating Overlay Popups)
- ❌ **Anti-Pattern (Fixed)**: 
  - Never allow accordions to push page content down when opening.
  - Never display green "Active" badges next to native wallets or repetitive text subtitles.
  - Never render unstyled raw links or force vertical scrollbars inside dropdowns.
  - Never let dark mode cards blend into the page canvas with identical background colors.
- ✅ **Standard (Correct Implementation)**:
  - **Single Row Layout**: `Wallet Address` and `Social Accounts` buttons sit side-by-side in a responsive grid (`grid-cols-1 sm:grid-cols-2 gap-3`).
  - **Floating Overlay Popovers**: Opening either dropdown renders an absolute floating popup (`z-40 absolute top-full mt-2 surface rounded-[24px] shadow-2xl border border-border/80 dark:border-white/15 dark:bg-[#120c1e]`) with a transparent fixed backdrop to dismiss on click outside.
  - **Wallet Address Popover**:
    - Clean header `Fazer Wallet` without extra badges.
    - Multi-network list for all bridge-supported chains (Arc, Base, Arbitrum, Polygon, Optimism, Avalanche, Ethereum, Solana).
    - Each row contains the verified network logo, network name, monospace truncated address, and an icon-only circular copy button (`size-7 rounded-full shadow-xs`).
  - **Social Accounts Popover**:
    - Displays connected accounts at the **top** and not-connected accounts at the **bottom**.
    - Connected row: Brand icon + `@handle` + clean chevron `>` redirecting to profile in new tab. No platform name header or green "Connected" badge.
    - Not connected row: Brand icon + `Not Connected`.
    - No vertical scrollbars; all platforms fit comfortably in view.
  - **Button Header Overlapping Brand Avatars**:
    - The Social Accounts button displays overlapping circular brand icons (`-space-x-2`) representing supported accounts (Google, X, Farcaster, GitHub, Discord, Telegram).
  - **Dark Mode Contrast**:
    - Cards use distinct surfaces `dark:bg-[#0f0b18]/80` with `dark:border-white/10` to stand out clearly against the `#080610` canvas.

---

## 20. Google Identity & Email-Based Payment Support

### 20.1 Core Standard
In addition to crypto addresses and decentralized social handles (X, Farcaster, GitHub, Discord, Telegram), Fazer supports **Google / Email-based identity** across Send, Claim, and Profile:

1. **Send (`SendWizard`)**:
   - `Select Social Platform` screen lists **Google** alongside X, Telegram, Discord, GitHub, and Farcaster.
   - Branded with the authentic multi-colored Google "G" icon (`GoogleLogo`).
   - Title: `Google`, Subtitle: `Email ID`, Chevron: `>`.
   - In Step 3A (`social-handle`), input label shows `Google Email Address`, prepends the Google icon, and accepts standard email addresses (`e.g. user@gmail.com`).
   - Validates email format before enabling the `Next` action.
   - Review and Status screens display the recipient email address with the Google brand badge.
2. **Claim (`LinkedClaims`)**:
   - `Your accounts` dropdown accordion includes **Google** at the top with the official Google logo and the authenticated user's email address.
   - Header shows the Google brand avatar in the connected account avatar stack.
3. **Profile**:
   - The `Social Accounts` dropdown popup lists **Google** at the top with the user's verified sign-in email.
   - Header button avatar stack includes Google.

---

## 21. Payment Protection Architecture (`SendWizard`)

### 21.1 Core Standard
- ❌ **Anti-Pattern (Fixed)**: 
  - Never display single isolated security toggles like `Claim by X reply` directly under the numeric amount keypad. Keypad screens must stay purely dedicated to numerical input and fast ergonomics.
- ✅ **Standard (Correct Implementation)**:
  - After entering the amount in Step 3B, clicking **Next** transitions into **Step 4: Payment Protection** before the final review.
  - Payment Protection consolidates all 4 security & delivery safeguards in a dedicated card:
    1. **Claim with X Reply** (Accordion + Switch, for X recipients):
       - Explanation: *"Recipient claims by replying or posting on X with `@usefazer claim (address)`."*
    2. **Password Protection** (Accordion + Switch + 8+ char password input):
       - Explanation: *"Recipient must enter this secret password before submitting their payout address."*
       - When enabled, validates that the user enters at least an 8-character password before proceeding to Review.
    3. **Private Payment** (Accordion + Switch):
       - Explanation: *"Hides payment details from public search; visible strictly to the recipient after social login."*
    4. **Expiry Time** (Accordion + Pill Selector):
       - Explanation: *"Unclaimed escrow automatically refunds back to your wallet after the chosen expiry duration."*
       - Selector options: `24 hrs` (default), `3 days`, `7 days`, `14 days`.
  - Review screen reflects active protection badges (`Password`, `Private`, `24h Expiry`).

---

## 22. Strict Curved Overlay Architecture for Option Selectors & Dropdowns

### 22.1 Mandatory Visual Standard
- ❌ **Strict Anti-Pattern (PROHIBITED)**:
  - **Never use sharp rectangular or square containers** (`rounded-none`, `rounded-sm`, `rounded-md`, or raw boxes) for any option selector, dropdown menu, popover, or slide.
  - **Never use harsh right angles** on selectable option rows inside popups.
- ✅ **The Fazer Curved Slide Standard**:
  - Whenever an option selector or dropdown popover appears (e.g. Token Selector USDC/EURC, Expiry Time, Network selector, Social popover):
    1. **Outer Container**: MUST be deeply curved with organic tactile radius (`rounded-[24px]` or `rounded-[22px]`).
    2. **Inner Option Items**: Individual rows MUST have matching smooth curved corners (`rounded-xl` or `rounded-[16px]`), soft padding, and smooth tactile background changes (`hover:bg-muted/50`).
    3. **Floating & Shadows**: Always float with layered elevation (`shadow-xl` or `shadow-2xl`) and subtle crisp borders (`border border-border/80 dark:border-white/10`).
    4. **Active Selection State**: Active item uses rounded pill highlight (`rounded-xl bg-muted font-semibold`) with subtle checkmark.

---

## 23. Color Discipline & Strict Anti-Clutter Rules (Permanent Registry)

> **MANDATORY INSTRUCTION FOR ALL AGENTS & CONTRIBUTORS**:
> *Every mistake and correction listed below was caught through exhaustive design iterations. You MUST NOT re-introduce any of these anti-patterns under ANY circumstances.*

### 23.1 Strict Color Constraints: No "Carnival/Rainbow" Multi-Color Badges
- ❌ **Anti-Pattern (Caught & Fixed)**:
  - Never render colorful pastel or multi-color badges (e.g. blue badges for password, purple badges for private, yellow/orange pills, amber warning text, neon borders).
  - Just because the app has a purple brand ambient does NOT mean UI elements, toggles, or username text should be painted purple!
  - Never paint usernames or IDs purple: `@username` must NOT be purple.
  - Never paint toggle switches purple: Active switches must ALWAYS be Fazer's authentic electric blue (`#0066ff`), never purple or lavender.
- ✅ **The Correct Standard**:
  - **Identities & Usernames (`@id`)**: Always ink-black in light mode (`text-foreground` / `#0d1017`) and crisp off-white in dark mode (`dark:text-foreground` / `#f4f2f8`). Zero purple tint.
  - **Toggle Switches**: Active toggle track is strictly electric blue (`bg-[#0066ff]`), inactive is neutral muted track (`bg-muted-foreground/30`).
  - **Protection Badges & Chips**: Strictly **Monochrome** porcelain/midnight pills (`bg-muted/80 text-foreground border border-border/60`). Clean, uniform, no random colors.
  - **Payment & Transaction Status Containers**: Strictly **Monochrome** neutral surfaces (`bg-muted/40 dark:bg-muted/20 text-foreground border border-border/60`). **PROHIBITED**: Never use green/emerald or blue/purple background tint highlights or tinted borders for confirmation banners ("Successfully Sent..."). Keep status banners strictly neutral monochrome matching the rest of the Fazer design tokens.
  - **Lines, Borders & Accents**: 
    - Never use yellow, amber, orange, or colorful lines.
    - Standard borders: Crisp neutral subtle line (`border-border/80` in light, `dark:border-white/10` in dark).
    - Important accent / highlights: Fazer Electric Blue (`#0066ff` / `dark:text-[#4d94ff]`). Zero yellow anywhere in the product.

### 23.2 Profile Page: Mistakes Made vs Permanent Corrections
| UI Area | Mistake Made (Anti-Pattern) | Correct Implementation (Permanent Rule) |
| :--- | :--- | :--- |
| **Accordions & Popups** | Accordion opened inline and pushed all bottom content / portfolio down. | Converted to floating overlay popovers (`z-40 absolute top-full rounded-[24px] shadow-2xl`) with backdrop dismissal. |
| **Accordion Headers** | Cluttered with redundant sub-labels ("Fazer native smart wallet", "Receive payments..."). | Simplified to clean bold titles: `Wallet Address` and `Social Accounts`. |
| **Social Dropdown List** | Unnecessary platform name headers ("X", "GitHub") and green "Connected" badges. Long scrollbar. | Removed platform text headers and green badges. Connected accounts show `@handle` + clean chevron `>` (links to profile). Sorted connected to **top**, not-connected to **bottom**. Zero vertical scrollbars. |
| **Social Stack on Button** | Button header was plain text or had spaced-out icons taking too much space. | Clean overlapping brand avatar stack (`-space-x-2`) showing supported brands (Google, X, Farcaster, GitHub, Discord, Telegram). |
| **Wallet Address Dropdown** | Showed an unnecessary green "Active" badge and only 1 network. | Removed "Active" badge. Expanded to full bridge-supported multi-network list (Arc, Base, Arbitrum, Polygon, Optimism, Avalanche, Ethereum, Solana) with clean round copy icon buttons. |
| **Dark Mode Contrast** | Cards blended into the base page background with identical dark colors. | Distinct elevated surface `dark:bg-[#0f0b18]/80` with `dark:border-white/10`, and popovers use `dark:bg-[#120c1e]`. |

### 23.3 Send Page & Payment Protection: Mistakes Made vs Permanent Corrections
| UI Area | Mistake Made (Anti-Pattern) | Correct Implementation (Permanent Rule) |
| :--- | :--- | :--- |
| **Numeric Keypad Screen** | Placed a lone "Claim by X reply" toggle directly below the balance, cluttering the keypad. Quick amount pills (5, 10, 25, 50) cluttered the space. | Removed isolated toggle and quick pills. Moved numeric keypad comfortably down closer to bottom `Next >` button. Big amount at top, balance in middle, and twin pills side-by-side: `(USDC v)` and fixed `(Arc) Arc`. |
| **Security Configuration** | Toggles were scattered across Settings and Send screens. | Settings only holds account spending limits and approvals. Send screen has a dedicated **Step 4: Payment Protection** card before Review. |
| **Explanations** | Walls of text or cluttered descriptions. | Clean collapsible accordions with sleek **1-line clear explanations**. |
| **Mutual Exclusivity Logic** | Allowed enabling both Password Protection and Claim with X Reply simultaneously, breaking X reply security. | Enabling Password Protection automatically turns OFF Claim by X Reply and disables it with a helpful electric blue note. |
| **Password Input Validation** | Plain single input box with no live feedback. | 1. Empty field on click has clean soft blue blur border (`focus:border-[#0066ff]`).<br>2. 1 to 7 characters turns border RED (`border-destructive`) with live counter hint.<br>3. 8+ characters turns border GREEN (`border-emerald-500`).<br>4. Re-enter password confirmation box to eliminate spelling errors.<br>5. Eye / Eye-off toggle icons on both inputs. |
| **Review Badges** | Rendered colorful blue and purple tags. | Replaced with clean monochromatic neutral pills (`bg-muted/80 text-foreground border border-border/60`). |

### 23.4 Brand Badges, Settings & Token Selectors: Mistakes Made vs Permanent Corrections
| UI Area | Mistake Made (Anti-Pattern) | Correct Implementation (Permanent Rule) |
| :--- | :--- | :--- |
| **Brand Badge Optical Ratio (Google Logo)** | Google logo was stretched edge-to-edge on transparent PNG without breathing room, looking oversized and unpolished next to other brand discs. | Enforced official 50% scale optical ratio (`translate(25, 25) scale(2.0833)`) with solid circular white disc (`fill="#FFFFFF"`) and subtle crisp stroke (`stroke="rgba(0,0,0,0.06)"`) matching X, Telegram, and Discord standards. |
| **Duplicated Security Settings** | "Pay from X replies" was configured in Settings page AND in Send screen, causing confusion about where to activate it. | Removed completely from Settings. Settings stays focused on account security (`Spending`, `Approvals`), while Send flow configures per-payment protection. |
| **Option Selector Slides & Menus** | Rendered with standard rectangular/sharp borders or harsh right-angled option rows. | Strictly enforced **deep organic curved radius (`rounded-[22px]`)** for popover containers and **`rounded-[16px]`** for internal selection pills with layered shadow elevation (`shadow-xl`). |

### 23.5 Action Buttons & Secondary Button Theme Standards (Permanent Rule)
- ❌ **Anti-Pattern (Caught & Fixed)**:
  - Inverting secondary action buttons (e.g. rendering black buttons in light mode and white buttons in dark mode).
  - Painting all secondary/action buttons with dark purple gradient.
- ✅ **The Correct Theme-Adaptive Standard**:
  - **Primary Brand Actions (e.g. `Claim All`, `Next >`, `Connect More >`)**: Use Fazer's authentic brand gradient (`bg-theme-btn text-white`).
  - **Secondary & Detailed Action Buttons (e.g. `Settings`, `Manage Accounts`, `Claim [amount] USDC`, `Confirm`, `View Fazer Profile >`)**:
    - **Light Theme (Porcelain)**: **Pure White Button** (`bg-white text-neutral-900 border border-black/10 shadow-[0_2px_8px_rgba(0,0,0,0.06),inset_0_1px_0_rgba(255,255,255,0.95)] hover:bg-neutral-50`).
    - **Dark Theme (Midnight/Dark Purple)**: **Pure Dark Button** (`dark:bg-[#181226] dark:text-white dark:border-white/15 dark:shadow-[0_2px_8px_rgba(0,0,0,0.4)] dark:hover:bg-[#201833]`).
    - **Rule**: Light mode has white buttons; Dark mode has dark/black buttons. Never invert them.

### 23.6 Status Badges & Chips: Monochromatic Standard (No Green Dots)
- ❌ **Anti-Pattern (PROHIBITED)**:
  - **Never use green badges with pulsing colored dots** (e.g. `bg-emerald-500/10 text-emerald-600` with `<span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />`).
  - **Never introduce pulsing green or colored status lights** anywhere in Fazer UI.
- ✅ **The Fazer Monochromatic Status Standard**:
  - All status indicators (`Pending`, `Held`, `Claimed`, `Completed`) MUST be strictly clean **monochrome / neutral grey**:
    - **Pill style**: `inline-flex items-center px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold bg-muted text-foreground border border-border/60`.
    - **No dots**: Clean typography alone (`Pending`), without green/colored indicator dots or pulses.
    - High contrast, dark-and-white harmony, zero clutter.

---

## 24. Claim Page Architecture & Instant Claim Standard

### 24.1 Layout Hierarchy (`apps/web/src/app/claim/claim-flow.tsx`)
- ❌ **Anti-Pattern (Caught & Fixed)**:
  - Displaying platform icons inside the primary action boxes on `/claim`.
  - Stacking action boxes or expanding content across full monitor width.
  - Jumping straight to X claim on `/instantclaim` instead of letting users pick their platform.
- ✅ **The Correct Standard**:
  - **Centered Standard Container**: The claim page content is strictly bounded by `max-w-lg mx-auto w-full`.
  - **Top Anchor**: Full, clean **Claim Summary Banner** (`ClaimSummaryBanner`) displaying total USDC Available To Claim, "Claim All" button, and downward arrow to toggle individual accounts.
  - **Bottom Action Cards (Same Line, No Logos)**:
    - Positioned side-by-side at the bottom (`grid grid-cols-2 gap-3 mt-auto pt-6`).
    1. **`Connected Accounts >`**: Zero logos. Clean curved box (`rounded-[22px]`). Clicking opens the **Slide-Up Bottom Sheet Drawer** (`DrawerPortal`) with background blur.
       - Inside Drawer: Lists all 6 social identities with connection status (`Connected` or `Not Connected`).
       - Bottom actions inside drawer: Twin curved buttons:
         - **`Manage Accounts`**: Curved tactile white/black porcelain button linking to `/settings#accounts`.
         - **`Connect More >`**: Curved Fazer theme button (Dark Purple / Brand Gradient) linking to `/settings#accounts`.
    2. **`Instant Claim >`**: Zero logos. Clean curved box (`rounded-[22px]`). Clicking navigates to `/instantclaim`.
  - **Dedicated Multi-Platform Instant Claim Route (`/instantclaim`)**:
    - **`/instantclaim`**: Opens the Platform Selection List (`X`, `Farcaster`, `GitHub`, `Discord`, `Telegram`) with clean chevron `>` matching image standard. Clicking any platform advances to handle search & auth.
    - **Direct Shareable Links (`/instantclaim/[platform]`)**:
      - `fazer.pro/instantclaim/x`
      - `fazer.pro/instantclaim/telegram`
      - `fazer.pro/instantclaim/discord`
      - `fazer.pro/instantclaim/github`
      - `fazer.pro/instantclaim/farcaster`
      - Automatically opens the specific platform's handle search & auth flow directly for external recipients without a Fazer account!

---

## 25. Desktop App Shell, Header Architecture & Pure Optical Blur (Permanent Anti-Regression Rules)

### 25.1 Main Content Column Geometry & Container Parity
- **Container Parity (`max-w-lg`)**:
  - The desktop main column container in `<main>` inside `apps/web/src/components/app-shell.tsx` is strictly bounded to `md:max-w-lg` (`32rem` / `512px`).
  - This guarantees 1:1 pixel parity with the hero cards, CCTP Bridge cards, Claim cards, and Settings groups (`max-w-lg mx-auto w-full`).
  - ❌ **Anti-Pattern**: Using `md:max-w-[620px]` creates awkward right/left overhang margins where sticky headers or cards appear misaligned or truncated against the sidebar and aside rail.
- **Aside Quick Start Alignment**:
  - The `<aside>` column in `app-shell.tsx` starts with `pt-6` (or `pt-[72px]` when aligning to standard card baselines).

### 25.2 Desktop Page Header & Pure Optical Blur Standards (`PageHeader`)
- **Location**: `apps/web/src/components/page-header.tsx`
- ❌ **Anti-Patterns (Caught & Permanently Forbidden)**:
  - **No Tinted `.bar` Utility**: Never apply `color-mix(in srgb, var(--background) 78%, transparent)` or background color tints to the sticky desktop header bar. On dark themes, this creates an ugly opaque rectangular patch/box with a noticeable color discrepancy against the page canvas and grain.
  - **No Hard Alpha Gradient Masks on Blur**: Never apply `[mask-image:linear-gradient(to_bottom,black_60%,transparent_100%)]` or similar alpha masks over `backdrop-filter: blur(...)`. In modern browsers (Chromium/WebKit), combining an alpha mask with backdrop blur creates a grayish, milky, cloudy discoloration film over underlying gradient elements.
  - **No Hard-Edged Tint Boxes**: Never wrap the desktop title in a separate colored box.
- ✅ **The Pure Optical Blur Standard**:
  - Desktop header bar uses **completely transparent background** with **pure optical blur**:
    ```tsx
    <header className="sticky top-0 z-30 hidden md:flex h-16 shrink-0 items-center justify-between px-6 lg:px-8 mb-2 select-none relative backdrop-blur-xl">
      <div className="min-w-28 shrink-0" aria-hidden="true" />
      <h1 className="text-[20px] lg:text-[22px] font-semibold tracking-[-0.03em] text-center text-foreground absolute left-1/2 -translate-x-1/2 pointer-events-none">
        {title}
      </h1>
      <div className="min-w-28 shrink-0 flex items-center justify-end">
        {rightAction}
      </div>
    </header>
    ```
  - **Result**:
    1. Zero background color (`bg-transparent`) ensures zero color discrepancy in Dark or Light mode.
    2. Zero mask artifacts ensures pure optical refraction without milky or cloudy discoloration.
    3. Content beneath it (cards, tokens, lists) blurs smoothly and naturally as it scrolls underneath the header.
    4. Titles (`Home`, `Settings`, `CCTP Bridge`, etc.) remain razor-sharp and centered directly above the blur.

### 25.3 Summary of Layout & Header Regressions & Permanent Fixes
| UI Area | Mistake Made (Anti-Pattern) | Correct Implementation (Permanent Rule) |
| :--- | :--- | :--- |
| **Desktop Header Background** | `.bar` had 78% opacity color-mix creating a visible dark/light square patch. | `bg-transparent backdrop-blur-xl` with zero background color tint. |
| **Blur Fade Transition** | Applied CSS `mask-image: linear-gradient` causing milky grayish discoloration over colored cards. | Pure `backdrop-blur-xl` without CSS mask-image alpha gradient. |
| **Middle Column Width** | Main was `max-w-[620px]` while cards were `max-w-lg`, causing blurred overhang. | Both aligned strictly to `max-w-lg` for flush edges. |
| **Aside Widget Top Offset** | Aside widget was pushed down arbitrarily or misaligned. | Balanced top padding aligning with the top card baseline. |

---

## 26. Theme Palettes, Global Dark Canvas & Interactive Controls (Permanent Anti-Regression Rules)

### 26.1 Unified Global Dark Canvas Across All Palettes (No Canvas Tinting)
- ❌ **Anti-Pattern (Caught & Permanently Forbidden)**:
  - Tinting the entire application background canvas and navigation bars based on the selected theme palette (e.g. turning the whole page dark red `#0c0607`, dark blue `#031d44`, dark green `#060b08`, or dark brown `#0b0806`).
  - This made the app look muddy, washed-out, and inconsistent.
- ✅ **The Permanent Universal Dark Canvas Rule**:
  - In Dark Mode, the root page background, card surfaces, sidebars, and popovers MUST ALWAYS use **pure charcoal black** (`#09090b` / `#111114`) regardless of which palette is active:
    ```css
    --background: #09090b;
    --card: #111114;
    --sidebar: #09090b;
    --popover: #16161a;
    --muted: #1b1b20;
    --border: rgba(255, 255, 255, 0.1);
    ```
  - Selecting "Dark Purple", "Dark Blue", "Dark Red", "Dark Green", or "Dark Brown" ONLY styles dedicated brand elements (Hero Card, Primary Action Buttons, Active Nav indicators) - **NEVER** the general canvas or card background.

### 26.2 Secondary Controls, Dropdowns & Input Fields in Dark Theme (No Pitch-Black Holes)
- ❌ **Anti-Pattern (Caught & Permanently Forbidden)**:
  - Applying `bg-background` to dropdown select triggers (`SelectTrigger`) or inputs (`UsdcField`, text fields) inside card surfaces.
  - In dark mode, card surfaces are `#111114` while `--background` is `#09090b`. Setting `bg-background` creates an awkward, sunken **pitch-black hole** that looks unfinished, as if styling or background color was forgotten.
- ✅ **The Elevated Control Capsule Standard**:
  - Interactive dropdown pills, select triggers, and input capsules inside cards MUST use **`bg-muted/60 hover:bg-muted`** with a crisp border **`border border-border/80`**:
    ```tsx
    // Select Trigger / Dropdown Pill
    <SelectTrigger className="h-9 rounded-full px-4 border border-border/80 bg-muted/60 hover:bg-muted text-[13.5px] font-semibold shadow-xs">
      <SelectValue />
    </SelectTrigger>

    // Settings / Numeric Input Capsule
    <Input className="h-10 rounded-full pr-13 text-[14px] font-semibold tabular-nums text-right border-border/80 bg-muted/60 hover:bg-muted/80 focus:bg-background shadow-xs transition-colors" />
    ```
  - **Result**:
    1. Dropdown pills and input capsules clearly stand out from the card surface as sleek, elevated glass capsules.
    2. Zero dark-hole contrast drop.
    3. Perfect tactile feel across both Light and Dark themes.

### 26.3 Primary Theme Action Buttons (`bg-theme-btn`) Border & Shadow Discipline
- ❌ **Anti-Pattern (Caught & Permanently Forbidden)**:
  - Combining `border: 1px solid ...` with an internal top shadow `inset 0 1px 0 ...`. This produces an ugly duplicate white line along the top edge while the bottom edge appears to have no border against dark backgrounds.
  - Leaving dark theme buttons with zero border (`border: none; box-shadow: none;`), causing them to blend awkwardly into surrounding dark surfaces.
- ✅ **The Uniform Border Ring Standard**:
  - Always use an inset ring box-shadow:
    ```css
    .bg-theme-btn {
      border: none;
      box-shadow:
        inset 0 0 0 1px rgba(255, 255, 255, 0.16),
        0 2px 6px rgba(0, 0, 0, 0.3);
    }
    ```
  - **Result**: Exactly 1px crisp, uniform glass border running 360° around the pill with zero duplicate top lines and zero missing bottom lines.

### 26.4 Desktop Slide-Up Drawers: Centered Titles & No Clutter Explanations
- ❌ **Anti-Pattern (Caught & Permanently Forbidden)**:
  - Left-aligning drawer titles while the drawer is a centered bottom sheet.
  - Adding redundant filler explanations under drawer titles (e.g. *"Fazer checks these before every payment..."* or *"Tokens & DeFi vault positions"*).
- ✅ **The Centered Minimal Drawer Header Standard**:
  - Drawer titles (`Settings`, `Portfolio`, `CCTP Bridge`, `Vaults`, `Circle Gateway`) MUST be **strictly centered horizontally** (`text-center`) directly underneath the top drag handle.
  - Titles must be clean and unadorned without redundant subheadings or paragraphs.
  - Left and right sides contain only balanced icon actions (Close button on right, external deep-link button on left where applicable).

### 26.5 Summary of Theme & Control Regressions & Permanent Fixes
| UI Area | Mistake Made (Anti-Pattern) | Correct Implementation (Permanent Rule) |
| :--- | :--- | :--- |
| **Dark Theme Canvas Tint** | Changing palettes tinted whole background & sidebars red, green, brown, blue. | Global dark canvas is strictly pure charcoal `#09090b` for ALL palettes. |
| **Settings Inputs & Dropdowns** | Used `bg-background` resulting in pitch-black sunken holes inside dark cards. | Uses `bg-muted/60 hover:bg-muted border border-border/80` for elevated sleek capsules. |
| **Theme Buttons (`bg-theme-btn`)** | Top edge had double line while bottom edge was invisible. | Pure 360° ring `inset 0 0 0 1px rgba(255,255,255,0.16)` with soft drop-shadow. |
| **Drawer Header Titles** | Titles left-aligned and cluttered with redundant explanation sentences. | Titles strictly centered (`text-center`), zero redundant explanatory filler text. |

---

## 27. Dark Mode Card Surface Visibility & Contrast Elevation Standards

### 27.1 The Surface Invisibility Bug (Caught & Permanently Forbidden)
- ❌ **Anti-Pattern (Root Cause)**:
  - In Light mode (`Porcelain`), `--background: #f4f5f7` vs `--card: #ffffff` gives a distinct lightness delta of ~6%, reinforced by crisp light borders `#e3e6eb` and soft ambient shadows. Every card, container box, and list item is immediately and unmistakably visible.
  - In Dark mode (`Midnight`), setting `--background: #09090b` and `--card: #111114` produced barely ~2.5% lightness difference. Furthermore, dark drop shadows (`rgb(0 0 0 / 0.35)`) are pitch-black against a pitch-black canvas, providing zero optical separation.
  - As a result, outer wrapper cards (e.g. `md:surface md:rounded-[28px]` on `/vaults`, `/wallet`, `/chat`, and `/bridge`) and inner cards (`VaultCard`, `TokenChainList` rows, `SecuritySettings` containers) blended into an invisible void where card boundaries could not be distinguished.

### 27.2 The Multi-Tier Elevation Hierarchy Standard
- ✅ **The Rule**:
  To ensure cards in Dark Mode have the exact same clear structural visibility as in Light Mode, the dark color tokens and surface utilities must maintain a multi-tier luminance hierarchy:
  1. **Canvas Foundation (`--background`)**: `#09090b` (Deep charcoal canvas).
  2. **Primary Card Surface (`--card`)**: `#15151a` (Noticeably lifted dark charcoal, providing a clean ~7% contrast jump from canvas).
  3. **Elevated Popovers & Drawers (`--popover`, `--secondary`)**: `#1a1a22` (Higher elevation for overlays, bottom sheets, and dialogs).
  4. **Sub-surfaces & Nested Cards (`--muted`)**: `#202028` (Crisp nested cards, segmented pill tracks, and interactive input containers).
  5. **Card Borders (`--border`)**: `rgba(255, 255, 255, 0.12)` (Delicate yet distinct 1px hairline stroke).
  6. **Optical Top Edge Highlight (`.dark .surface`)**:
     ```css
     .dark .surface {
       box-shadow:
         0 0 0 1px var(--border),
         inset 0 1px 0 0 rgba(255, 255, 255, 0.05),
         var(--shadow-soft);
     }
     ```
     This micro-bevel creates a subtle specular top rim light, giving surfaces physical presence and depth without any color contamination.

### 27.3 Contrast Comparison Matrix
| Token | Light Mode Value | Old Dark (Invisible) | Correct Dark Standard (Elevated) |
| :--- | :--- | :--- | :--- |
| **`--background`** | `#f4f5f7` | `#09090b` | `#09090b` |
| **`--card`** | `#ffffff` | `#111114` (3.4% L) | **`#15151a` (8.5% L - Clear contrast)** |
| **`--border`** | `#e3e6eb` | `rgba(255,255,255,0.1)` | **`rgba(255,255,255,0.12)`** |
| **`--muted`** | `#eceef2` | `#1b1b20` | **`#202028`** |
| **`--popover`** | `#ffffff` | `#16161a` | **`#1a1a22`** |

---

## 28. Desktop 3-Column Layout Separation & Breathing Room Standards

### 28.1 The Congested Column Bug (Caught & Permanently Forbidden)
- ❌ **Anti-Pattern (Root Cause)**:
  - Previously, the outer container in `AppShell` (`apps/web/src/components/app-shell.tsx`) was constrained to `max-w-[1280px]` with zero column gap (`gap-0` or flush boundaries).
  - This forced Left Rail Navigation (`RailNav`), Middle Main Content (`<main>`), and Right Quick Action Sidebar (`AsideQuickStart`) to hug directly against each other with zero gutter/breathing space.
  - On desktop screens, it felt uncomfortably packed and cramped, lacking the spacious elegance seen in modern multi-column Web3/fintech web apps and platforms like X/Twitter.

### 28.2 The Responsive 3-Column Breathing Space Standard
- ✅ **The Rule**:
  - The desktop layout container in `AppShell` must provide generous horizontal margin and explicit flex gaps separating the three columns:
    ```tsx
    <div className="mx-auto flex h-dvh w-full max-w-[1380px] justify-center overflow-hidden px-4 md:px-6 lg:px-8 xl:gap-12 lg:gap-8 md:gap-4">
      <RailNav />
      <main className="min-w-0 flex-1 flex flex-col h-dvh overflow-y-auto no-scrollbar md:thin-scrollbar pb-36 md:max-w-lg md:pb-10">
        {children}
      </main>
      <aside className="sticky top-0 hidden h-dvh w-[340px] shrink-0 flex-col gap-4 overflow-y-auto no-scrollbar md:thin-scrollbar pt-[72px] pb-6 xl:flex">
        <AsideQuickStart />
      </aside>
      <TabBar />
    </div>
    ```
  - **Key Attributes**:
    1. **Outer Width Expansion**: Expanded to `max-w-[1380px]` with responsive horizontal gutters (`px-4 md:px-6 lg:px-8`).
    2. **Explicit Column Gaps**: `xl:gap-12 lg:gap-8 md:gap-4` cleanly shifts the Middle Content and Right Quick Actions smoothly to the right, perfectly balancing the wider Left Rail Navigation (`252px`).
    3. **Center Main Integrity**: `<main>` maintains its exact readable card boundary (`md:max-w-lg`) without stretching.

---

## 29. Subpixel Rendering & 360° Physical Border Enclosure Standards

### 29.1 The Missing Vertical Border Bug (Caught & Permanently Forbidden)
- ❌ **Anti-Pattern (Root Cause)**:
  - Defining card surfaces with `box-shadow: 0 0 0 1px var(--border)` instead of a true physical CSS border (`border: 1px solid var(--border)`).
  - In browser rendering engines (Chromium/WebKit) on fractional display scaling (e.g. 125%, 150%, 175% Windows DPI scaling) or zoom levels, spread shadows (`0 0 0 1px`) suffer from **subpixel clipping and antialiasing truncation**.
  - On dark backgrounds (`#09090b`), this causes the left and right vertical edges of the card to completely vanish or skip pixels, leaving an ugly severed horizontal line on top and bottom without visible side walls.
- ✅ **The Physical Border Standard**:
  - All `.surface` and `.surface-lift` utilities MUST use a true physical CSS border:
    ```css
    @utility surface {
      background-color: var(--card);
      border: 1px solid var(--border);
      box-shadow: var(--shadow-soft);
    }

    .dark .surface {
      background-color: var(--card);
      border: 1px solid var(--border);
      box-shadow:
        inset 0 1px 0 0 rgba(255, 255, 255, 0.05),
        var(--shadow-soft);
    }
    ```
  - **Result**:
    1. True hardware-accelerated 360° border enclosure regardless of zoom, display DPI scaling, or monitor resolution.
    2. Zero missing left or right lines.
    3. Seamless and uniform enclosure matching light theme quality.

---

## 30. Twitter (X) Pitch-Black Dark Theme Standards

### 30.1 The Muddy Charcoal & Grain Anti-Pattern
- ❌ **Anti-Pattern (Root Cause)**:
  - Applying grainy SVG noise filters (`--grain`) over dark mode surfaces, giving a cloudy, dusty, low-contrast appearance.
  - Using muddy charcoal `#09090b` canvas with poorly contrasted `#15151a` cards and faint white borders, causing cards to look washed out rather than deeply embedded and crisp like X/Twitter.
- ✅ **The Twitter (X) OLED Black Standard**:
  - **Canvas Background (`--background`)**: Pure deep pitch black `#000000` (`#000000`).
  - **Card Surface (`--card`)**: `#0d0d11` (Ultra-refined subtle dark obsidian elevation).
  - **Sub-surfaces & Nested Rows (`--muted`)**: `#16161c` (For inner cards, metric rows, dropdowns).
  - **Twitter Hairline Borders (`--border`, `--input`)**: `#202327` (Twitter's exact structural slate-gray hairline border).
  - **Grain Filter Disabled in Dark Mode**: `--grain: none;` on `.dark` to ensure silky smooth, pitch-black OLED background with zero noise.
  - **Link & Focus Accent**: `#1d9bf0` (Twitter electric sky blue) for verified links, or royal brand violet (`#8050b5`).

---

## 31. Responsive Viewport Card Sizing (`h-[calc(100dvh-...)]`) Standards

### 31.1 The Stumpy Fixed Height Container Bug (Caught & Permanently Forbidden)
- ❌ **Anti-Pattern (Root Cause)**:
  - Using hardcoded pixel heights (e.g. `h-[600px]`) for primary page containers like `/chat` or `/send` on desktop.
  - On modern desktop monitors (1080p, 1440p, 4K), a fixed 600px container leaves an ugly, awkward empty black gulf at the bottom of the screen while cutting off content prematurely inside the box.
- ✅ **The Adaptive Viewport Standard**:
  - Primary desktop containers MUST dynamically size according to the screen viewport height while aligning with the bottom edge of the left navigation profile card:
    ```tsx
    className="rounded-[28px] sm:rounded-[32px] bg-card border border-border/80 shadow-xs overflow-hidden flex flex-col h-[580px] sm:h-[620px] md:h-[calc(100dvh-108px)] transition-all"
    ```
  - **Key Attributes**:
    1. **Dynamic Scaling & Perfect Bottom Alignment**: `md:h-[calc(100dvh-108px)]` automatically expands down to match the exact baseline of the left user account card.
    2. **Zero Outer Page Scroll (`overscroll-contain`)**: Inner contacts and chat message lists scroll natively with `overscroll-contain`, preventing scroll chaining so the outer window never moves.
    3. **Mobile Integrity**: Keeps `h-[580px] sm:h-[620px]` on small screens with smooth touch interaction.

---

## 32. Universal Native Apple iOS Emoji Rendering Standards

### 32.1 The Flat Windows Segoe Emoji Bug (Caught & Permanently Forbidden)
- ❌ **Anti-Pattern (Root Cause)**:
  - Allowing browser-default text rendering for Unicode emojis without standardisation.
  - On Windows PCs, browsers default to Segoe UI Emoji, which renders flat, low-detail, unglossy, cartoonish emojis (e.g. flat laptops, dull sparkles, low-contrast rockets).
  - This severely ruins the premium, institutional iOS-grade tactile aesthetic of Fazer.
- ✅ **The Native Apple iOS Emoji Standard**:
  - All user names, messages, transaction notes, and chat rows MUST render emojis via the custom high-definition Apple iOS emoji pipeline (`<AppleEmojiText text={...} />` or `renderWithAppleEmoji(text)`).
  - Uses authentic Apple high-resolution 64px 3D asset sprites (`/apple-emoji/[unified].png` from `emoji-datasource-apple`).
  - Emojis seamlessly scale with inline font sizes (`1.25em`), maintain precise baseline alignment (`align-[-0.2em]`), and are fully accessible with `alt` attributes and lazy loading.
  - Emojis look 100% identical to native iPhone/macOS iOS emojis on every device, platform, and browser.

---

## 33. WhatsApp / Telegram Style Interactive Apple Emoji Picker Standards

### 33.1 The Missing Emoji Keyboard in Web Chat (Caught & Permanently Added)
- ❌ **Anti-Pattern (Root Cause)**:
  - Having a static or non-functional `Smile` icon inside chat input bars, forcing users to rely on OS-level keyboards (e.g. Windows `Win+.`), which breaks UI immersion and inserts flat Windows emojis.
  - Adding redundant, cluttered labels like "✨ Apple Emojis" inside consumer dialogs.
- ✅ **The Interactive Apple Emoji Picker Specification**:
  - Located in `apps/web/src/components/apple-emoji-picker.tsx` and integrated across [`ChatPageView`](apps/web/src/features/chat/chat-page-view.tsx) and [`ChatDrawer`](apps/web/src/components/chat-drawer.tsx).
  - **Features**:
    1. **Clean, Minimalist Header**: No cluttered marketing headers or sparkles icons. Instant search bar with clear/close button at top.
    2. **Comprehensive WhatsApp / Telegram Style Categorized Tabs**: Bottom tab bar supporting quick category switching:
       - 😃 *Smileys & Emotion*
       - 👍 *Hands & Gestures*
       - ❤️ *Hearts & Love*
       - 🐶 *Animals & Pets* (Dogs, cats, lion, tiger, horse, unicorn, birds, aquatic, reptiles, etc.)
       - 🚀 *Web3 & Money / Crypto*
       - ☕ *Objects & Food*
    3. **Live Instant Search**: Real-time keyword filter across emoji names (e.g. typing "dog", "rocket", "fire", "cat").
    4. **Authentic Apple Visuals**: Every emoji cell displays the authentic Apple glossy 3D icon from `/apple-emoji/[unified].png` with interactive hover scale and active spring feedback.
    5. **Direct Insertion & Cursor Focus**: Tapping any emoji inserts the Unicode symbol directly into the active message input without losing input focus.
    6. **Click Outside & Escape Support**: Automatically dismisses on outside clicks or `Escape` key press.

---

## 34. Universal Curved Floating Options Dropdown & Popover Standards

### 34.1 The Rigid / Sharp Dropdown Anti-Pattern (Caught & Permanently Forbidden)
- ❌ **Anti-Pattern (Root Cause)**:
  - Using stiff, boxy radii (e.g. `rounded-md`, `rounded-lg`, or rigid `rounded-xl`) on floating dropdown menus, context slides, and popovers.
  - Adding semi-transparent or muddy blurred backgrounds (`bg-card/60`) that let underlying search bars, inputs, or text bleed through and destroy readability.
- ✅ **The Authoritative Fazer Smooth Curved Dropdown Standard**:
  - Every floating options dropdown, context slide menu, and selection popover across the entire platform MUST strictly conform to the **Smooth Curved Pill Standard**:
    1. **Outer Container Curvature**: **`rounded-[28px]`** (smooth pebble-curved bubble) with `p-2 bg-card border border-border shadow-[0_12px_32px_rgba(0,0,0,0.08)] dark:shadow-[0_16px_36px_rgba(0,0,0,0.6)]`.
    2. **Inner Item Buttons**: **`rounded-[20px]`** (smoothly nested inside the 28px curvature) with `px-4 py-3 text-[13.5px] font-semibold`.
    3. **Solid Background (Zero Bleed-Through)**: 100% solid opaque `bg-card` surface. Underlying inputs, text, or background elements must NEVER bleed through.
    4. **Smooth Slide Motion**: Downside entry slide via `motion.div`:
       ```tsx
       initial={{ opacity: 0, y: -6, scale: 0.95 }}
       animate={{ opacity: 1, y: 0, scale: 1 }}
       exit={{ opacity: 0, y: -6, scale: 0.95 }}
       transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
       ```
    5. **Applied Universally Across Components**:
       - Chat Messages Dropdown & Search Filter Menu ([`chat-page-view.tsx`](apps/web/src/features/chat/chat-page-view.tsx))
       - Platform & Asset Pickers ([`compose.tsx`](apps/web/src/app/send/compose.tsx))
       - Wallet Filter Dropdown ([`wallet-tabs-section.tsx`](apps/web/src/components/wallet-tabs-section.tsx))
       - Vaults Sorting Menu ([`vault-filters-bar.tsx`](apps/web/src/features/vaults/components/vault-filters-bar.tsx))
       - Core Radix Select Content ([`select.tsx`](apps/web/src/components/ui/select.tsx))
       - Settings Dropdowns ([`personalization-settings.tsx`](apps/web/src/app/settings/personalization-settings.tsx))
       - Expiry Selection Popover ([`send-wizard.tsx`](apps/web/src/app/send/send-wizard.tsx))

---

## 35. The "Fazer_Wizard" Standard (Canonical Bottom-Connected Slide-Up Sheet)

### 35.1 The Middle-Popup Anti-Pattern (Strictly Forbidden)
- ❌ **Anti-Pattern (Root Cause)**:
  - Rendering sensitive wizards, detail inspections, payment receipts, or settings as floating dialog boxes centered in the dead middle of the viewport (`fixed inset-0 flex items-center justify-center`).
  - Using cheap green checkmark bubbles, heavy dark overlays, or disconnected modal cards.
  - Floating centered cards break mobile thumb ergonomics, feel like generic desktop popups, and violate Fazer's tactile "connected-to-canvas" philosophy.

### 35.2 The Authoritative "Fazer_Wizard" Specification
Every full-screen or sub-flow inspection wizard (such as **Payment History / Details Wizard**, **Quick Settings**, **Circle Gateway**, **CCTP Bridge**, **Receive Wizard**, and **Send Wizard**) MUST strictly implement the **`Fazer_Wizard`** architectural pattern:

```tsx
// Canonical Fazer_Wizard Architecture
<DrawerPortal isOpen={isOpen} onClose={onClose} zIndex="z-50">
  <motion.div
    layout
    role="dialog"
    aria-modal="true"
    initial={{ y: "100%" }}
    animate={{ y: 0 }}
    exit={{ y: "100%" }}
    transition={{
      y: { duration: 0.22, ease: [0.16, 1, 0.3, 1] },
      layout: { duration: 0.3, ease: [0.16, 1, 0.3, 1] },
    }}
    className="relative z-10 w-full max-w-lg bg-card border-t border-border shadow-2xl rounded-t-[36px] overflow-hidden flex flex-col max-h-[85dvh] sm:max-h-[90dvh] transform-gpu"
  >
    {/* 1. Top Native Drag Handle Pill */}
    <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0" />

    {/* 2. Canonical Wizard Header */}
    <div className="relative flex items-center justify-between px-5 sm:px-6 pt-3.5 pb-3 border-b border-border/40 shrink-0">
      <button
        type="button"
        onClick={onClose}
        className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
        aria-label="Back"
      >
        <ArrowLeft className="size-4 stroke-[2.2]" />
      </button>

      <h2 className="text-[17px] sm:text-[18px] font-bold tracking-tight text-foreground text-center">
        [Wizard Title]
      </h2>

      <button
        type="button"
        onClick={onClose}
        className="size-8 rounded-full bg-muted/60 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
        aria-label="Close"
      >
        <X className="size-4" />
      </button>
    </div>

    {/* 3. Scrollable Wizard Body */}
    <div className="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-5 sm:p-6 space-y-4">
      {/* Content */}
    </div>
  </motion.div>
</DrawerPortal>
```

### 35.3 Core Invariant Rules of `Fazer_Wizard`
1. **Always Connected Directly to Screen Bottom**:
   - The container is ALWAYS anchored flush to the bottom edge (`flex flex-col justify-end items-center`).
   - Radii must be **`rounded-t-[36px]`** (strictly curved top corners, with zero border-radius at the bottom touching the screen frame).
2. **Top Native Drag Handle**:
   - Must contain a centered pill drag handle (`w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto mt-3 shrink-0`).
3. **Smooth Slide Motion & Physics**:
   - `initial={{ y: "100%" }}`, `animate={{ y: 0 }}`, `exit={{ y: "100%" }}` with cubic bezier curve `[0.16, 1, 0.3, 1]`. Never zoom/scale or fade in from the viewport center.
4. **Monochrome Porcelain & Midnight Palette (No Cheap Rainbow Colors)**:
   - Status indicators and confirmation banners must use clean monochrome cards (`bg-card border border-border/70 text-foreground`) or subtle muted surfaces (`bg-muted/40 dark:bg-muted/20 border-border/60`).
   - ❌ Never introduce cartoonish green dots, yellow tags, or neon containers inside detail rows.
5. **Backdrop & Outside Dismissal**:
   - Pure glassmorphic blur with NO grey/black tint (`backdrop-blur-md bg-transparent` provided by `DrawerPortal` in `drawer-shell.tsx`). Tapping anywhere outside or pressing `Escape` dismisses the wizard downward.
6. **Primary Action Pinned to the Sheet Bottom**:
   - Every wizard's primary action (Next / Review / Confirm / Done / Approve) MUST render in a `WizardFooter` (`apps/web/src/components/wizard-footer.tsx`) as the LAST child of the sheet, OUTSIDE the scrolling step body - never floating directly under short content with empty space below it.
   - The sheet is `flex flex-col` with its fixed/min height kept as-is; the step body is `flex-1 min-h-0 overflow-y-auto`; the footer is `shrink-0 px-5 sm:px-6 pt-3 pb-[max(20px,env(safe-area-inset-bottom))]`, optionally `hairline` (`border-t border-border/40`) only on sheets that already separate with hairlines. Long content scrolls while the footer stays visible.
   - Any flex wrapper between the sheet and the wizard frame must carry `flex-1 min-h-0` (a bare `flex-1` inside a non-flex parent collapses to content height and reintroduces the floating button).
   - ❌ Do NOT pin: pure list/history drawers with no primary action, the PIN/passkey/approval sheets, lock screens, QR scanner overlays, and the chat composer (already bottom-anchored).
   - Receipts: `FazerReceiptCard` takes `hideActions` and the sheet renders `FazerReceiptActions` inside `WizardFooter` so Done stays pinned in every flow.

### 35.4 Comprehensive Anti-Regression Catalog: Cheap UI Mistakes & Mandatory Fixes
Every contributor and AI agent MUST avoid these specific mistakes that were previously caught and permanently banned:

| # | Caught Cheap UI Anti-Pattern | Root Problem / Why It Was Rejected | Mandatory Fazer Solution |
| :--- | :--- | :--- | :--- |
| **1** | **Floating Centered Modals / Middle Dialogs** | Disconnected from screen bottom, breaks mobile thumb reach, looks like generic bootstrap/desktop popups. | **Canonical `Fazer_Wizard` / `DrawerPortal`**: Always bottom-connected sheet (`rounded-t-[36px]`, `w-12 h-1.5` drag handle, smooth spring slide-up from bottom). |
| **2** | **Dark Pitch-Black Modals / Overlays (`bg-black/60`+)** | Heavily dims canvas, feels oppressive, cheap, and aggressive. | **Light Soft Blur Backdrop**: Always use subtle glass blur (`backdrop-blur-sm bg-black/20 dark:bg-black/40`) with clean transparent dismissal. |
| **3** | **Big Cartoonish Icon Bubbles in Confirmation Modals** | Clutters the interface with giant red trash cans or green checkmarks inside circular badge containers. | **Minimal Text-Only Dialogs**: Remove all bulky icon containers. Focus strictly on clean bold typography (`text-[17px] font-bold text-foreground`), descriptive subtext, and clear action buttons. |
| **4** | **Unwanted Drop Shadows & Outer Glows on Action Buttons** | Saturated outer box-shadows, glow halos, and heavy drop shadows (`shadow-md`, `0 2px 6px`) look tacky and break flat minimalism. | **Zero Outer Shadows**: Action pills (like `Claim All`) MUST use `shadow-none! [box-shadow:none]!` with flat/clean borders. |
| **5** | **Colorful / Cluttered Payment Cards in Chat Bubbles** | Dark slate bubbles with neon green badges, raw tx hashes, and tiny explorer links packed into one bubble create visual chaos. | **GPay Minimal Payment Bubble**: White card on light mode, black card on dark mode (`rounded-[22px] bg-card border border-border/80`). Contains ONLY: 1. `Payment to [Name]`, 2. `(USDC Logo) 100 USDC`, 3. `(Solid Green Tick) Paid · [Time] >`. |
| **6** | **Faded / Muted Green Ticks with Outline Icons** | Light washed-out green bubbles (`bg-emerald-500/15 text-emerald-600`) look low-contrast and unverified. | **Solid Emerald Circle with Pure White Checkmark**: Solid `bg-emerald-500 text-white` circle with bold white stroke (`stroke-[3.2]`), providing immediate cryptographic clarity like GPay verified badges. |
| **7** | **Rainbow / Green Status Dots in Detail Views** | Neon green dots (`● Completed`) or colorful status banners look amateurish and clash with the theme. | **Pure Monochrome Status Surfaces**: Neutral surface card (`bg-card border border-border/70 text-foreground`) or subtle muted chip (`bg-muted/40 dark:bg-muted/20`). No colored dots. |
| **8** | **Direct/Accidental Deletions Without Confirmation** | Tapping delete immediately wipes out selected chats or thread messages without user consent. | **Mandatory Bottom Sheet Confirmation**: Every sensitive delete (single message, bulk messages, bulk conversations) must open a `Fazer_Wizard` confirmation drawer before committing. |
| **9** | **Outdated Forked Mockups in Quick Action Drawers (`ChatDrawer`)** | Duplicating legacy JSX instead of embedding the canonical page component creates out-of-sync features and broken UX. | **Canonical View Embedding (`inDrawer`)**: All bottom drawers (`ChatDrawer`, `VaultsDrawer`, `CctpBridgeDrawer`) MUST embed the canonical view (`<ChatPageView inDrawer onCloseDrawer={onClose} />`) with shared context, so all new features stay 100% in sync. |

---

## 36. Promo Action Banners (Mobile & Desktop Placement Standards & Zero-Shift Rules)

### 36.1 Purpose & Role in UI Architecture
The promo action banner (`WalletPromoBanner`) spotlights rich, high-engagement features (e.g. Morpho Vault yield, CCTP Zero-Gas USDC Bridge) across both screen form factors:
- **Mobile Viewports (`xl:hidden`)**: Placed directly below the main balance card in the scroll viewport, replacing redundant small shortcut pills.
- **Desktop Viewports (`xl:flex`)**: Placed in the right aside column (`<aside className="... w-[340px] ...">`) directly below the Quick Action box (`AsideQuickStart`), maintaining visual symmetry and filling empty desktop space with high-value actions.

### 36.2 The Zero-Layout-Shift Rule (Strict Invariant)
❌ **Anti-Pattern (Root Cause of Page Jumps)**:
- Letting one slide's height be determined automatically by its text or content while another slide uses a different height (e.g. Morpho banner rendering at 116px and Bridge banner rendering at 102px).
- When the carousel transitions or rotates between slides, this causes the entire page below (tabs, token list, transaction history) to shift, contract, or jump up and down.

✅ **Mandatory Invariant Specifications**:
1. **Strict Fixed Container & Card Height**:
   - The outer carousel wrapper MUST define a fixed slot: `h-[116px] sm:h-[124px] w-full relative`.
   - Every `<Link>` card MUST use `h-full p-4 rounded-[24px] sm:rounded-[26px] bg-card border border-border/80 dark:border-white/10`.
   - Every slide rendered inside `AnimatePresence mode="wait"` MUST have `w-full h-full` so transitions happen horizontally with zero vertical recalculation.
2. **Left Content Layout & Alignment**:
   - Left container: `flex-1 min-w-0 pr-1 flex flex-col justify-between h-full py-0.5`.
   - Headline: `text-[14px] sm:text-[15.5px] font-bold tracking-tight text-foreground leading-snug line-clamp-2`.
   - Action Link: pinned strictly at bottom baseline across ALL slides with `inline-flex items-center gap-1 text-[13px] font-bold text-foreground group-hover:text-foreground/80`.
3. **Right Visual Slot: Uniform `size-[84px] sm:size-[92px]` Footprint**:
   - Every slide MUST allocate the exact same right slot footprint: `w-[84px] sm:w-[92px] h-[84px] sm:h-[92px] shrink-0`.
   - **Slot Variant A: Square Graphic / Artwork**: `relative size-[84px] sm:size-[92px] rounded-[20px] overflow-hidden shrink-0 border border-border/70 dark:border-white/10 bg-slate-100 dark:bg-slate-900/50` with `fill className="object-cover" unoptimized priority`.
   - **Slot Variant B: Live UI / Token Pair Indicator**: Direct token pair on card surface with zero outer border rings or background container fills (pure full logos at `size-[34px] sm:size-[38px] rounded-full overflow-hidden`).
   - Official CCTP chains rotation: Base, Arbitrum, Ethereum, Optimism, Polygon, Avalanche.
4. **Carousel Auto-Rotation & Indicators**:
   - Auto-rotates every 6 seconds with smooth horizontal slide.
   - Bottom pagination pills: `h-1 rounded-full`, active slide expands to `w-4 bg-foreground dark:bg-white`, inactive stays `w-1.5 bg-muted-foreground/30`.

---

## 37. Settings & Admin Expandable Row Standards (Desktop & Mobile)

When building Settings, Admin, or multi-rule configuration pages using `Group` and `Row` (`apps/web/src/app/settings/rows.tsx`), every row MUST stay minimal when collapsed and reveal rich controls only inside the expanded drawer.

### 37.1 Mandatory Anti-Patterns (Never Repeat)
1. ❌ **Cluttered Collapsed Rows**: Never render multi-line descriptions, inline `<input>` fields, or multiple metrics directly on the collapsed `Row` surface. Keep collapsed rows to **Icon + Short Title** on the left and **one Switch or single-line summary** on the right.
2. ❌ **Duplicate / Unlabelled Toggles Across Header & Body**: Never put an unlabelled toggle on the collapsed row header if another toggle also lives inside the expanded body - it looks like a UI bug. Put only a clean status label (`Active` / `Paused`) on the header and place all clearly labelled switches inside the expanded card.
3. ❌ **Floating Nested Pill Boxes (`bg-muted/35` multiple boxes)**: Never stack 2-3 separate `bg-muted/35 rounded-2xl` pill boxes inside an already-rounded `Row`. On mobile this looks washed-out and doubly boxed.
4. ❌ **Unaligned Inline Inputs**: Never leave `<input>` + `<button>` wrapping unevenly below an indented `hint`. Always use a full-width CSS grid inside one unified sub-card.
5. ❌ **Orange/Gradient Brand Assets**: Official brand logos (such as `/brand/avalanche.svg`) must use their true brand colors (solid `#E84142` for Avalanche, never orange gradients).

### 37.2 Canonical Collapsed + Expanded Pattern (Desktop & Mobile)
- **Outer Scroll Container**:
  ```tsx
  <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar w-full xl:max-w-2xl mx-auto px-4 sm:px-6 md:px-8 xl:px-0 pb-0 xl:pb-6">
    <div className="pb-28 xl:pb-0 space-y-7">{/* Group sections */}</div>
  </div>
  ```
- **Single Unified Sub-Card Inside Expanded `Row`**:
  Use ONE `rounded-2xl border border-border bg-background/60 dark:bg-white/[0.03] divide-y divide-border overflow-hidden` container inside `children`:
  - **Info Section (`px-3.5 py-2.5`)**: Full name, balance, and today's spend.
  - **Toggle Rows (`flex items-center justify-between px-3.5 py-2.5`)**: Clearly labelled switches (`Enable <Chain> Bridge`, `Free Auto-Mint on <Chain>`).
  - **Responsive Input Grid (`p-3.5 grid ... gap-2 items-end`)**:
    - **2 inputs + Save**: `grid-cols-2 sm:grid-cols-[1fr_1fr_auto]` (`Save` uses `col-span-2 sm:col-span-1 h-9 px-6 rounded-full bg-theme-btn text-white`).
    - **3 inputs + Save**: `grid-cols-3 sm:grid-cols-[1fr_1fr_1fr_auto]` (`Save` uses `col-span-3 sm:col-span-1 h-9 px-5 rounded-full bg-theme-btn text-white`).
    - Inputs use `h-9 w-full rounded-xl border border-input bg-card px-2.5 sm:px-3 text-[13px] sm:text-[13.5px] font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring`.

---

## 38. No Decorative Status Dots Rule

- **Strictly Forbidden**: Never add small colored circular status dots (`size-1.5 rounded-full bg-amber-300`, `size-2 rounded-full bg-emerald-500`, etc.) inside status pills, alert banners, badges, or list rows.
- **Keep Labels Pure**: Express status cleanly with typography and semantic text color alone (e.g., `text-emerald-600`, `text-destructive`, or crisp white text inside glassmorphic pills) without leading dots. (The only exception is the unread indicator dot on the top-right notification bell icon.)

---

## 39. Smooth Slide & Layout Transitions Rule

- **No Sudden Height or Content Jumps**: Paginated lists, multi-step wizards, drawers, and expandable cards must **never** snap abruptly in height or swap content without motion.
- **Directional Slide for Pagination & Wizard Steps**: Use `<AnimatePresence mode="wait" initial={false}>` with a subtle directional horizontal slide (`x: ±24px`, `opacity: 0 -> 1`, `duration: 0.24s`, easing `[0.16, 1, 0.3, 1]`).
- **Smooth Container Height**: Pair dynamic height changes with `layout` (`layout: { duration: 0.28, ease: [0.16, 1, 0.3, 1] }`) or `height: 0 -> "auto"` transitions so the outer drawer or card glides smoothly instead of snapping smaller/bigger.

---

## 40. Multi-Step Transaction Execution, Scroll Discipline & Live Proof Standards (Bridge & Gateway Parity)

All multi-step on-chain flows (Bridge, Gateway Deposit, Gateway Mint, and future DeFi/Cross-Chain wizards) MUST follow these layout, motion, scroll, and verification invariants:

### 40.1 Desktop Middle-Column Scroll & Bottom Clearance
- **Never put `pb-*` on `<main>` in `AppShell`**: `<main>` in `apps/web/src/components/app-shell.tsx` must stay `pb-0` (`xl:max-w-lg`) so scrolling cards are never truncated by a flat horizontal strip above the bottom edge.
- **Inner Scroll Clearance for Auto-Scroll Flows**: Place bottom clearance on the inner content wrapper inside the `overflow-y-auto` pane (e.g., `pb-28 xl:pb-44` on `/gateway`) so `scrollIntoView({ block: "start" })` has enough scrollable room to glide top summary cards cleanly out of view when details expand.

### 40.2 Progressive Disclosure & Clean Auto-Scroll on Amount Entry
- **No Premature Details Expansion**: Never expand the Fee/Quote Details box or action section when `amount` is empty or `0`. Expand smoothly ONLY after Chain + Token + valid `amount > 0` (within available balance) + live backend quote (when applicable) are ready.
- **Scroll Form Card to Top (`block: "start"`)**: When details expand, scroll `formCardRef` with `scrollIntoView({ behavior: "smooth", block: "start" })` (never `block: "end"` on the bottom button) so the top Balance/Summary card scrolls cleanly out of the viewport instead of sitting half-cut at the top edge.

### 40.3 Bridge-Style Shrinking Form Card + Slide-Down Progress Card
- **Never Stack 3 Full-Height Cards Simultaneously**: Do not leave a full-height input form (with balance pills and fee breakdown) stacked between a top balance card and a progress card, and do not abruptly unmount/replace the form card.
- **Shrink-to-Summary During Execution**: When a transaction is active, completed, or failed (`isActive || isCompleted || isFailed`):
  - Smoothly collapse the Balance pill and Fee Details inside the Form Card and shrink the amount container (`min-h-[96px] -> min-h-[56px]`), leaving a compact **`[Amount + Chain + Token]`** summary card.
  - Smoothly slide open the **Progress Card** (`height: 0 -> "auto"`, `duration: 0.35s`, `[0.16, 1, 0.3, 1]`) directly below it.
- **Dropdown Overflow Safety**: Never wrap an active form containing absolute dropdown menus in `overflow-hidden` while a picker is open.

### 40.4 Upward Collapse Without Browser Scroll-Clamp Snap (`lockedMinHeight` Pattern)
- **The Browser Clamp Trap**: When clicking **Done** while scrolled down, collapsing the Progress Card shrinks `scrollHeight`, which forces the browser to clamp `scrollTop` downward in 1 frame - visually pushing the Progress Card downward and snapping the top Balance card back in abruptly.
- **Mandatory Fix**:
  1. On **Done** click, capture `wrapperRef.current.getBoundingClientRect().height` into `lockedMinHeight` so `scrollTop` stays pinned while the Progress Card smoothly collapses **upward** (`exit={{ opacity: 0, height: 0, transition: { duration: 0.48, ease: [0.16, 1, 0.3, 1] } }}`).
  2. Inside `<AnimatePresence onExitComplete={...}>`, call `scroller.scrollTo({ top: 0, behavior: "smooth" })` **first** while `lockedMinHeight` is still held.
  3. Clear `setLockedMinHeight(null)` ~380ms later after the smooth scroll settles.

### 40.5 Full-Line Progress Headers, Clean Red Errors & Proof-First Steps
- **Full-Line Header Titles (No Pill Badges)**: Progress card headers use a single clean full-line title (e.g., `100 USDC on Arc Deposit in Progress` → `100 USDC Deposited on Arc` / `100 USDC Deposit on Arc Failed`).
- **Clean Inline Error State**:
  - On failure (`isFailed`), immediately stop all spinners (`!isCompleted && !isFailed && currentStep === s.step`), display a red `AlertCircle` (`text-destructive`) on the exact failed step, and render the error message as **plain red text (`text-[12.5px] font-medium text-destructive`) with zero red background fill or border**, paired with a `Try Again` pill button.
- **Real Backend Proof-First Streaming & Live Tx Links**:
  - Stream real backend stages (`application/x-ndjson`) and never tick an on-chain step as complete until the transaction is confirmed **and** verified on-chain (`receipt.status === "success"`).
  - Render inline explorer links (`Approve Tx ↗`, `Deposit Tx ↗`, `Delegate Tx ↗`, `Mint Tx ↗`) directly next to their verified step label.

---

## 41. Social Send, Claim Stepper, Activity & Approval UI Permanent Anti-Regression Catalog

Every social payment, claim stepper, activity row, approval sheet, and settings skeleton regression caught during product testing MUST NEVER be reintroduced:

### 41.1 Mandatory Flow & Component Specifications

1. **Claim Top Hero (`PaymentSummaryHero`) + `Fazer_Wizard` Details Sheet (`apps/web/src/app/claim/claim-flow.tsx`)**:
   - Keep a compact 1-line summary hero at the top; clicking opens full Payment Details inside a canonical `Fazer_Wizard` bottom sheet (`DrawerPortal`).
   - `[Private]` inside `PaymentSummaryHero` renders as a compact `<EyeOff />` icon beside `<Lock />` (never a full-width pill badge) so `@handle` remains readable on half-screen desktop and mobile widths.
2. **Claim Handle Search (`AccountClaims` `enter-id`)**:
   - ❌ Never render a duplicate `"Available to claim"` summary card above `Waiting payments` or a bulky `"Private payments are hidden... [Auth X >]"` box.
   - Use a compact centered expandable toggle (`Private payments are hidden ∨`) that reveals a single unbroken blue action link (`Sign in with {Platform} to reveal private funds →`). After OAuth sign-in, return directly to `Waiting payments` (`fazer_claim_oauth_step = "enter-id"`) with private funds revealed.
3. **`Waiting payments` Row Layout**:
   - Left side (`min-w-0 overflow-hidden`): `[Avatar] @handle` + optional compact `Private` chip (❌ never prefix handles with `"Payment from"` or `"From"` in list rows).
   - Right side (`shrink-0`): `[Lock] [USDC Logo] [Amount] [ChevronRight]`, preventing icons or pills from colliding on narrow viewports.
4. **Claim Stepper (`1 Sign-in auth - 2 Password - 3 Claim address`)**:
   - **Step 1 (`Sign-in auth`)**: Wrong-account warnings display as plain red text (`text-destructive`, no red background highlight). When already authenticated in `AccountClaims`, Step 1 shows a green check + `"Verified as @..."` + `[ Next > ]` + `Switch account`.
   - **Step 3 (`ClaimDestination` in `apps/web/src/app/claim/claim-destination.tsx`)**: Contains ONLY the `External Wallet | Fazer Wallet` segmented toggle, the destination input (`Wallet address` on left, `/brand/arc.svg` + `Arc Network` on right - settling directly on Arc Network without a multi-chain CCTP selector dropdown), and the centered `Claim [amount] USDC` button. Never repeat `"Signed in with ..."`, duplicate USDC totals, `"Going to ..."` helper text, or a `Cancel` button.
   - **Session Lifecycle & Auto-Reset**: Temporary claim sessions (`dots_claim`, 30-minute TTL) are revoked via `DELETE /api/claim` (`signOutClaimSession()`) on `Done` (when no unclaimed payments remain in `AccountClaims`) and on `Switch account`. Whenever `POST /api/claim/verify-password` or `POST /api/claim` returns `401` / `CLAIM_SESSION_REQUIRED`, or when the tab regains `focus` / `visibilitychange` after expiry, clear the stale client session (`session.set({ account: null, payments: [] })`) and automatically return to **Step 1 (`Sign-in auth`)**.
5. **Send Approval Overlay (`FloatingApprovalSheet`) & Review Button Feedback (`apps/web/src/components/floating-approval-sheet.tsx`, `apps/web/src/app/send/send-wizard.tsx`)**:
   - Center the approval card cleanly over the `<main>` column (`placement="main-center"`, `max-w-[400px]`) with backdrop blur - never offset into the right aside column.
   - While awaiting user approval on Review, show `"Complete passkey…"` or `"Waiting for password…"` in the primary Review button before transitioning to `"Sending..."` once submitted.
6. **Send Receipt (`Successfully Sent`) & Header `<History />` `Fazer_Wizard` (`send-wizard.tsx`, `send-page-client.tsx`)**:
   - Keep the Claim Link container compact (`max-w-[330px] sm:max-w-[350px]`) with `Copy` / `Copied` embedded inside the right side of the URL pill and clean vertical clearance above the centered `Done` button.
   - `PageHeader` on `/send` exposes a top-right circular `<History />` button that opens `<ActivityList inDrawer />` inside a `Fazer_Wizard` bottom sheet.
7. **Activity Expanded Details (`PaymentRow` in `apps/web/src/components/activity.tsx`)**:
   - Expanded accordion shows only `Status`, `Network`, `Date and Time`, `Transaction Hash`, optional `Claim Tx Hash`, and an unclaimed footer `Copy Claim Link` pill. Never duplicate `Type`, `Platform`, `Sent to`/`Received from`, or raw inline `Claim Link` URLs inside the expanded body.
8. **Settings Skeletons (`SecuritySettings`) & `/instantclaim` Scroll Viewport (`security-settings.tsx`, `instantclaim/page.tsx`, `instantclaim/[platform]/page.tsx`)**:
   - Never use `w-full` on `<Skeleton />` inside a horizontal flex `<Row>`. Use fixed-width pill skeletons (`h-10 w-[136px] sm:w-[152px] rounded-full bg-muted/70 border border-border/60`) for `UsdcField` rows and `h-5 w-9 rounded-full` for switch rows.
   - `/instantclaim` and `/instantclaim/[platform]` must use `flex-1 min-h-0 overflow-y-auto no-scrollbar pb-0 xl:pb-6` on the outer scroll container and `pb-28 xl:pb-0` on the inner content wrapper so pages never stall mid-scroll.

### 41.2 Social Send, Claim & Activity Anti-Regression Table (14 Permanent Fixes)

| # | Caught Anti-Pattern | Where It Occurred | Mandatory Permanent Fix |
| :--- | :--- | :--- | :--- |
| **1** | **Full `"Private"` pill colliding with sender `@handle` on half-screen** | `PaymentSummaryHero` (`claim-flow.tsx`) | Render `<EyeOff />` icon next to `<Lock />` in `PaymentSummaryHero`. |
| **2** | **Duplicate `"Available to claim"` summary card & bulky private-funds banner** | `AccountClaims` `enter-id` (`claim-flow.tsx`) | Remove summary card; use compact centered `"Private payments are hidden ∨"` toggle + 1-line sign-in link returning directly to `Waiting payments`. |
| **3** | **`"Payment from"` prefix overlapping `"Private"` / `<Lock />` icons** | `Waiting payments` rows (`claim-flow.tsx`) | Render `[Avatar] @handle` with `min-w-0 overflow-hidden` on left and `[Lock] [USDC] [Amount] [>]` `shrink-0` on right. |
| **4** | **Red highlight box around wrong-account warning** | `ClaimLink` / `Farcaster` Step 1 (`claim-flow.tsx`, `farcaster-sign-in.tsx`) | Plain red text (`text-destructive font-medium`) with zero red background or border. |
| **5** | **Cluttered Step 3 (`ClaimDestination`) repeating auth, USDC total, `"Going to..."`, & `Cancel`** | `ClaimDestination` (`claim-destination.tsx`) | Keep Step 3 strictly to `External Wallet \| Fazer Wallet` toggle, single input, and `Claim` CTA; move `Switch account` to Step 1. |
| **6** | **Slow multi-chain CCTP dropdown on external claims** | `ClaimDestination` & `ClaimInbox` (`claim-destination.tsx`, `claim-flow.tsx`) | Settle external claims directly on Arc Network with `Wallet address` (left) + `/brand/arc.svg` `Arc Network` (right) header row. |
| **7** | **Step 2 stuck with `"Sign in on the social platform first"` error after claim-session expiry** | `ClaimLink`, `AccountClaims`, `ClaimDestination` | Auto-clear stale claim session on `401 CLAIM_SESSION_REQUIRED` and re-check `/api/claim` on tab `focus`/`visibilitychange`, returning directly to Step 1. |
| **8** | **`Done` killing claim session mid-batch when multiple payments remain** | `AccountClaims` `<Queued />` (`claim-flow.tsx`) | Use `keepSessionOnDone={unclaimedPayments.length > 0}` so `Done` returns to `Waiting payments` while keeping the active claim session intact. |
| **9** | **Approval dialog pinned in right aside instead of main column** | `FloatingApprovalSheet` (`floating-approval-sheet.tsx`) | Use `placement="main-center"` (`max-w-[400px]`) centered directly over `<main>`. |
| **10** | **Review button showing generic/stalled state during passkey/password approval** | `SendWizard` (`send-wizard.tsx`) | Show `"Complete passkey…"` / `"Waiting for password…"` while approval is open, then `"Sending..."` once confirmed. |
| **11** | **Full-width Claim Link box touching bottom `Done` button** | `SendWizard` receipt (`send-wizard.tsx`) | Narrow container (`max-w-[330px] sm:max-w-[350px]`), embed `Copy`/`Copied` button inside the URL pill, add clearance above centered `Done`. |
| **12** | **Duplicate rows & raw Claim Link text inside expanded Activity** | `PaymentRow` (`activity.tsx`) | Keep expanded view to `Status`, `Network`, `Date and Time`, `Transaction Hash`, optional `Claim Tx Hash`, and unclaimed footer `Copy Claim Link` CTA; expose `/send` `<History />` `Fazer_Wizard` drawer via `inDrawer`. |
| **13** | **Invisible `w-full` skeletons inside horizontal flex Settings `<Row>`** | `SecuritySettings` (`security-settings.tsx`) | Use explicit `h-10 w-[136px] sm:w-[152px] rounded-full` pill skeletons matching `UsdcField` and `h-5 w-9 rounded-full` switch skeletons. |
| **14** | **`/instantclaim` & `/instantclaim/[platform]` pages stuck / unscrollable** | `instantclaim/page.tsx`, `instantclaim/[platform]/page.tsx` | Use `flex-1 min-h-0 overflow-y-auto no-scrollbar pb-0 xl:pb-6` outer and `pb-28 xl:pb-0` inner wrapper. |

---

## 42. Strict 2D Flat Brand Mark, Bottom Sheets & Inline Verify Payment Rules

These finalized standards apply uniformly across `apps/web` and `apps/extension`:

### 42.1 2D Flat Canonical Fazer Logo Mark
- **Canonical Shape & Color**: The Fazer app logo badge MUST be a **flat 2D squircle** (`56px x 56px`, `border-radius: 16px`) filled strictly with Fazer's canonical Fazer Blue (`#315CFF`, matching `apps/web/public/brand/fazer-icon-3d.svg` and `FAZER_BRAND_BLUE` / `FAZER_LOGO_PALETTE` in `apps/extension/src/brand.ts`), housing the crisp flat white Fazer `F` vector mark (`FazerMark` / `FAZER_MARK_SVG`).
- **Strict Prohibitions**: Never apply 3D gradients, bevels, or theme recoloring to the Fazer logo mark (never render the logo tile in Red, Green, Purple, Cyan, Brown, or Mono user accent themes). Enforce `box-shadow: none; filter: none; border: none; outline: none;` on the logo tile - zero neon glow, zero ambient blur halo, and zero drop-shadow around its border.
- **Scoped Theme Accent**: User-selected accent themes apply **only** to interactive primary action buttons (the X profile `Pay` button, `Send USDC` CTA, `Claim` button, and recovery `Retry` CTA), never the Fazer logo mark.

### 42.2 Bottom-Anchored Sliding Sheets (`DrawerPortal` & `FAZER_WIZARD`)
- Payment, send, claim, and wizard overlays on both web (`DrawerPortal` in `apps/web/src/components/drawer-shell.tsx`) and the browser extension (`createPayModal` in `apps/extension/src/pay-modal.ts`) MUST use the canonical **bottom-anchored sliding sheet** (`bottom: 0`, horizontally centered, `28px 28px 0 0` / `36px 36px 0 0` top radius, top grabber pill, smooth ease-out slide-up on open and slide-down on close) - never centered floating boxes or browser popups.

### 42.3 Canonical Inline `Verify Payment` Step-Up
- Payment verification inside Chat and `FAZER_WIZARD` MUST transition inline within the same sheet container using `VerifyPaymentSheet` (canonical Fazer mark + `Verify Payment`, countdown pill, `Enter Your Fazer PIN` 6-dot keypad, Passkey/2FA parity, `Cancel`) - never a separate centered floating PIN popup.

---

## 43. Canonical Expandable Receipt (`FazerReceiptCard` / `FazerReceiptSheet`)

Every completed payment, bridge, claim, Gateway deposit or mint, vault deposit, and vault withdrawal MUST use the canonical expandable receipt instead of a bespoke success card.

1. **Canonical Components**:
   - Use `FazerReceiptCard` for inline receipts embedded in an existing flow.
   - Use `FazerReceiptSheet` when the receipt is itself presented as a bottom-anchored `Fazer_Wizard` sheet through `DrawerPortal`.
   - Never recreate one-off receipt shells, custom success cards, or separate claim-link boxes when these components apply.
2. **Brand Header**:
   - The receipt header renders the flat 2D Fazer mark in canonical Fazer Blue `#315cff` beside the crisp lowercase `fazer.pro` wordmark.
   - When a close control exists, it sits on the exact same horizontal header row at the right (`flex items-center justify-between`); never place the `X` on a separate row above the brand lockup or leave an empty top-left gap.
   - Keep the success badge close to this single header row (compact `mt-3` spacing when the card owns the header, `mt-0` when the surrounding sheet owns it).
   - The mark must have zero neon, zero drop shadow, zero recoloring, and zero 3D treatment.
   - Use `showHeader={false}` when the surrounding wizard or page already provides the same canonical brand header context, so receipts never duplicate headers.
3. **Success Badge**:
   - Confirmed receipts use the fixed-size `AnimatedSuccessBadge`: a crisp green circular check inside a subtle soft green ring.
   - The badge is strictly one-shot on mount. Never reintroduce infinite ripples, `repeat: Infinity`, breathing scale, floating checkmarks, `animate-ping`, or ballooning shadows.
   - Pending receipts use the neutral spinner state; failed receipts use the destructive alert state. Never show a success badge, `Successfully Sent`, or claim link for pending or failed payments.
4. **Four Default Rows**:
   - The collapsed receipt always shows exactly the core rows in this order: `Network`, `Network Fee`, `Fazer Fee`, and `Tx Hash`.
   - Sponsored fees render as `Free · Sponsored` in the success color.
   - Pending transactions render a spinning `Confirming on <Network>...` state; confirmed hashes render `View on Explorer` when an explorer URL exists, otherwise a truncated hash.
5. **Upward Expand / Collapse**:
   - Secondary metadata is hidden by default behind one subtle bottom-centered `Expand` button with `aria-expanded`.
   - Clicking `Expand` smoothly grows the bottom-anchored sheet upward using `height: 0 -> auto` and opacity with the standard `[0.16, 1, 0.3, 1]` ease. Clicking `Collapse` reverses it with zero jump or jitter.
   - Expanded rows are for secondary metadata only, such as `Recipient Received`, `Sent to`, `Code`, `Timestamp`, `Reference ID`, bridge route, vault position, or Gateway transfer identifiers. Copyable identifiers use the compact copy control with checkmark feedback.
6. **Claim Link**:
   - Social payment claim links use the compact single-line pill inside `FazerReceiptCard`, with the truncated `fazer.pro/claim/...` URL and embedded `Copy` feedback.
   - `Share on Telegram` is optional and compact. Never add a redundant large claim-link header or a separate full-width claim-link card.
   - Claim links are rendered only after the payment is confirmed.
7. **Done Pill**:
   - The bottom action is the canonical porcelain `Done` pill in light mode and the matching dark card pill in dark mode.
   - Optional secondary actions such as `Try Again` or `Mint on Another Chain` sit beside `Done` and never replace the primary completion hierarchy.

---

*This document is the authoritative design system specification for Fazer. Deviations without explicit user approval are strictly prohibited.*

## 44. Full-Screen Mobile and Extension Lock Screen

- Scope this lock screen strictly to compact trusted surfaces: Chrome Extension popup, side panel, floating panel, Telegram Mini App, Capacitor, and mobile viewports below 768px. The regular desktop WebApp at 768px and above keeps the existing FAZER_WIZARD bottom-sheet lock screen unchanged.
- The compact lock screen is a clean full-screen surface with the slim borderless user pill on the top-left and one subtle Sign out text action on the top-right.
- The upper-middle brand stack sits at approximately 34 percent from the top: a bare Fazer geometric wing mark permanently in solid Fazer Blue `#315cff` regardless of the active theme (never boxed, tinted red or another theme color, or given a drop shadow), paired with a compact Fazer wordmark (`30px`, semibold, `tracking-[-0.025em]`).
- Unlock controls sit lower in the natural thumb zone at approximately 63 percent from the top, separated from the brand stack by generous clean white space and well clear of the bottom-peeking mascot.
- Unlock priority is passkey-first with one narrow theme-colored pill button (`max-w-[224px]`, `h-11`, high-contrast white text). PIN and authenticator alternatives stay collapsed behind one subtle muted-gray link unless selected. When passkey is not enrolled, the screen opens directly into the six-digit PIN view.
- PIN, PIN creation, and TOTP entry use a real native numeric input behind six minimalist slots. Never render the custom on-screen PinPad grid on this compact lock screen; mobile devices must open the operating system keyboard and desktop users must be able to type directly.
- The bottom-peeking orb mascot uses only the exact canonical hexes of the seven Fazer theme presets in order: Arc Cyan, Dark Purple, Dark Blue, Dark Red, Dark Green, Dark Brown, and Black & White. It cycles every 2 seconds with lightweight opacity, transform, and background transitions.
- The mascot may use inner curvature shading and a subtle low-opacity specular highlight (`rgba(255,255,255,0.14)` top-left, `rgba(0,0,0,0.28)` bottom-right) for a tactile 3D feel, but never neon glow, outer bloom, or heavy drop shadows. Rich dark tones must remain faithful to the exact theme palette without getting bleached or lightened.
- Blinks, breathing, bounce, and error shake must be GPU-composited transform or opacity work. Motion and timers pause when prefers-reduced-motion is enabled or the document is hidden.

---

## 45. App Lock Controls, Server-Authoritative State, and Telegram Mini App Reopen Lock

- **Payment verification invariant is absolute**: toggling App Lock off (or sitting inside an unlocked inactivity window) only skips the app-entry and idle lock screen. Every outbound transaction (Send, Claim, Bridge, Gateway, Vaults, In-Chat Pay, security changes) still enforces mandatory Passkey, 6-Digit PIN, or 2FA verification regardless of App Lock state.
- **Settings controls** (`Password & Security` -> `App Lock`): one master switch, an `Auto-lock after` dropdown with exactly `30 mins` (default), `1 hr`, `2 hr`, `5 hr`, and a subtle `Lock Now` action. Disabling App Lock or extending the timeout always requires step-up verification; enabling it or shortening the timeout saves immediately. When off, one compact line states that payment verification remains mandatory.
- **Server-authoritative lock state**: lock and unlock state live in `user_app_lock_state` (`locked_at` / `unlocked_at` / `last_activity_at`), never in client storage. The signed unlock cookie carries its mint time and is valid only when minted after the last force-lock, so editing `localStorage` or cookies in DevTools, or a cookie surviving a killed Telegram WebView, can never bypass the lock on any device. Locking anywhere locks everywhere.
- **Zero flash**: protected children never mount before the server verifies `/api/security/app-lock/status` - there is no optimistic client-side unlock path, only the branded boot screen fills the verification window.
- **Locked sessions cannot read**: sensitive read endpoints (wallet, wallet/chat/bridge streams, notifications, chat conversations, bridge/gateway history, payments, refunds) re-verify the unlock cookie and force-lock state server-side and answer `423 APP_LOCK_REQUIRED` while locked. The extension sync snapshot carries no wallet data while locked.
- **Dynamic timeout**: the inactivity window is the user's configured `30 | 60 | 120 | 300` minutes, reported by `/status` and `/extend` and never a hardcoded client constant.
- **Telegram Mini App reopen lock**: while unlocked inside Telegram, `visibilitychange` to hidden, `pagehide`, or the SDK `deactivated` event force-locks immediately (sendBeacon plus keepalive fetch). Telegram wipes sessionStorage with the WebView, so a missing alive-marker on a cold launch proves a reopen and forces the lock even when the cookie jar survives.

---

## Copy Typography: No Em/En Dashes

Never use em dashes (U+2014), en dashes (U+2013), `&amp;mdash;`, `&amp;ndash;` or unicode escape forms in any user-facing or internal copy - always the plain ASCII hyphen (`-`). Examples: `Required for outbound transfers - your passkey or 6-digit PIN.`, `1-5 mins`, placeholder `-`. The repo-wide guard test `apps/web/src/lib/no-em-dash.test.ts` fails any PR that reintroduces them.
