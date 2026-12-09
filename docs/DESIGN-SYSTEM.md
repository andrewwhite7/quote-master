# SquatchFlow design system

Status: **approved direction, not started.** Written Dec 3, 2026. Nothing here
is installed or built yet. Building starts when Muse passes the calendar fix
(see [REDESIGN.md](REDESIGN.md)).

Andrew's direction (Dec 3): use a real component library plus an icon library
instead of hand-rolled components. The goal is the best-looking,
easiest-to-use field-service CRM available. This doc records the research,
the decisions and the system itself so none of it is lost.

**Decided Dec 3 (Andrew):** Nuxt UI v4 · Lucide icons · dark mode in the first
build phase · companies can theme their brand, gated to safe choices. Font and
navigation were left to Claude: Inter, and the tab layout in section 5.
SquatchFlow gets its own brand (section 4.6).

**Visual preview:** the "SquatchFlow redesign preview" design canvas (Today,
Quote, Settings › Brand, and iPad Jobs, with brand and dark mode switches):
https://claude.ai/artifact/VR1Qyw3eqrZpTPhH7V1cbE. The canvas is private to
Andrew until he shares it.

---

## 1. Recommendation

**Nuxt UI v4 + Lucide icons (via Iconify), Inter type, Tailwind CSS v4.**

| | Nuxt UI v4 | Vuetify 4 | Keep custom (today) |
|---|---|---|---|
| Fit with our stack | Made by the Nuxt team for Nuxt; one module | Works with Nuxt via a plugin/community module | Native, but every component is ours to build |
| Look out of the box | Clean, neutral, modern (Linear/Vercel-like); easy to brand | Material 3: looks like Android/Google admin | What we have; the weak spots are why we're here |
| Accessibility | Built on Reka UI: ARIA, focus management, keyboard nav | Good | Only what we've hand-built and tested |
| Components we need | ~125: Drawer (bottom sheets), Modal, Slideover, InputDate + Calendar, Table, CommandPalette, Toast, Form/FormField, Dashboard sidebar/panels, Stepper, Timeline, FileUpload, Empty states | Very broad | ~14 components, uneven quality |
| Theming | Semantic color aliases + CSS variables, changeable at runtime: one brand color per company | Theme objects; heavier to restyle away from Material | Our tokens.css |
| Icons | Any Iconify set; Lucide is the default | mdi by default | Emoji + a few inline SVGs |
| License / cost | MIT, free | MIT, free | n/a |
| Current version | 4.13.1 (Nov 23, 2026) | 4.3.6 | n/a |

Why Nuxt UI over Vuetify: Vuetify 4 went all-in on Material Design 3, which
makes an app look like a Google/Android product. Our users are mostly on
iPhones and iPads, and we want a look we own. Nuxt UI is neutral by default and
built to be themed, so we can take the best of Apple's and Google's guidance
without wearing either one's uniform. It is also the Nuxt team's own library,
so upgrades track Nuxt itself.

Why not keep custom: the components are the problem. Every sheet, picker,
menu, date field and table we hand-build is one more thing to get right for
keyboard, touch, focus and screen readers (the calendar bug is an example).
A maintained library gives us those for free and lets us spend effort on the
CRM itself.

**What we keep from today:** the semantic color roles, contrast rules and 44px
tap targets from the design-token sweep (`app/assets/tokens.css`). They map
onto Nuxt UI's aliases (section 4.1), so the sweep is not wasted.

### Things to know before committing

- **Offline icons need configuration.** The app runs with `ssr: false`, so by
  default Nuxt UI loads any icon not bundled at build time from the public
  Iconify API, which fails offline. We must install `@iconify-json/lucide` and
  turn on `icon.clientBundle.scan` (plus `clientBundle.icons` for icon names
  built in code). Add an e2e test that loads key screens offline and checks no
  request goes to `api.iconify.design`.
- **Tailwind CSS v4 comes with it.** Today we write plain CSS. During migration
  both will run side by side: new screens in Nuxt UI/Tailwind, old screens on
  `main.css` until each is converted. `main.css` is removed at the end.
- **Bundle size / precache.** The service worker precaches the whole app.
  Nuxt UI is tree-shaken per component, but we should record the precache size
  before and after (`scripts/write-precache-manifest.mjs` already lists it).
- **Date fields.** Nuxt UI's `InputDate` (typed segments) + `Calendar` in a
  `Popover` can replace `DateField.vue`, but only if it keeps today's tested
  behavior (section 7). Until then `DateField.vue` stays and is restyled.

---

## 2. What the research says

### Apple (Human Interface Guidelines, Liquid Glass, iOS 26)

- **Navigation floats above content; content is the hero.** Liquid Glass is "a
  distinct functional layer for controls and navigation". Tab bars and
  toolbars sit on top, and content scrolls underneath.
- **Use the effect sparingly.** "Avoid overusing Liquid Glass effects… Limit
  these effects to the most important functional elements." For us that means
  translucent blur on the tab bar and top bar only, never on cards.
- **Clear navigation hierarchy.** On iPad, a tab bar can adapt into a sidebar;
  split views give a list + detail layout.
- **Rounder, concentric shapes.** Corners of nested elements follow their
  container (a button inside a card has a smaller radius than the card).
- **Lists and forms get more breathing room.** Larger row heights and padding.
  Section headers are now **Title Case, not ALL CAPS.**
- **Sheets.** Half sheets are inset and let content peek through. Action sheets
  come from the control that opened them.
- **Icons for common toolbar actions, with accessibility labels.**
- **Respect Reduce Transparency and Reduce Motion.**

### Google (Material 3 Expressive research)

Google ran 46 studies with more than 18,000 participants. Its claims:

- With bolder **size, color, shape and containment**, people spotted key UI
  elements **up to 4x faster**.
- Users aged 45+ found things as fast as younger users.
- **But** breaking familiar patterns hurt usability, and a strong minority
  preferred calmer designs.

Takeaway for us: make the one most important action on each screen
unmistakable (bigger, filled with brand color, contained), and keep the rest
calm and familiar.

### Meta

Meta doesn't publish a general-purpose app design system the way Apple and
Google do, so nothing here is based on it. The patterns people know from
Meta's apps (bottom tabs, pull-to-refresh, swipe actions, sheets) are already
covered by the Apple guidance above.

### Field-service and modern CRM products

Jobber, Housecall Pro, ServiceTitan, plus Linear/Attio/Stripe for polish. These
are general observations, not formal research:

- **"Today" first.** The dashboard opens on today's schedule and the money
  waiting on you.
- **One primary action per screen.** "Send quote", "Start job", "Collect
  payment".
- **Status is color plus a word, never color alone.**
- **Search/command bar for the office.** Press ⌘K to find anything.
- **Big touch targets, one-handed use, works in sunlight.** Techs use this in
  driveways with gloves on.

---

## 3. Principles for SquatchFlow

1. **One obvious next step.** Every screen has one primary action, filled with
   the brand color, at the bottom within thumb reach on phones (Send, Present,
   Start job, Collect payment). Everything else is secondary or in a menu.
2. **Content first, chrome quiet.** Translucent top and tab bars, no heavy
   borders, cards only where grouping helps. Numbers and names are the
   loudest things on screen.
3. **Built for the driveway.** 44px minimum tap targets (48 for primary
   actions), high contrast for outdoor light, works offline, works one-handed.
4. **Status you can read without color.** Every status is a badge with an
   icon and a word. The colors are the same everywhere: quote, job, invoice.
5. **Same pattern, same place.** Lists, detail pages, forms and sheets follow
   one template each, so learning one screen teaches them all.
6. **Calm by default, bold on purpose.** Following Google's caveat: be
   expressive only on the primary action, totals and status changes such as
   Approved or Paid.
7. **Every company's brand.** SquatchFlow gets sold to other companies, so the
   brand color and logo are per company. The customer-facing quote, invoice
   and pay pages wear the *company's* brand, not SquatchFlow's.

---

## 4. Foundations

### 4.1 Color

Nuxt UI semantic aliases, mapped from our current roles:

| Nuxt UI alias | Use | Today's token | Proposed default |
|---|---|---|---|
| `primary` | Brand, primary buttons, active nav | `--color-primary` (navy #1B3A5C) | Company brand color; True Safe = navy scale |
| `secondary` | Links, secondary emphasis | `--color-secondary` (blue) | Blue |
| `success` | Approved, Paid, success toasts | `--color-success` | Green |
| `info` | Sent, Scheduled, informational | `--blue` | Blue/sky |
| `warning` | Invoiced/unpaid, Sunday warnings, expiring | `--gold` | Amber |
| `error` | Declined, overdue, destructive | `--color-error` | Red |
| `neutral` | Text, borders, surfaces, Draft | `--ink*`, `--line*` | Slate |

- Status colors are fixed across companies. A brand color must never be
  confused with a status color, which is why every status badge also has an
  icon and a word.
- **Dark mode (decided: phase 1):** Nuxt UI's color mode. Each person picks
  Light, Dark or Match device; the default is Light, because sunlight
  legibility matters most for techs. It's a per-person setting, not a
  per-company one.

#### Company brand themes (gated)

A company picks its brand color from a **fixed list of swatches** in
Settings › Brand, plus a logo. There is no free hex picker: each swatch is a
full 50–950 scale that has been checked for contrast in both modes, so no
company can make the app or its customer pages unreadable. The choice changes
`primary` at runtime (Nuxt UI `app.config` colors / `useAppConfig()`), is
stored on the company, and also styles that company's customer quote,
invoice and pay pages.

Each swatch defines a button shade per mode. Light mode uses white text on the
light shade; dark mode uses near-black (slate-950) text on the dark shade.
Contrast was computed from Tailwind v4.3.5's own color values (WCAG 2; AA
needs 4.5:1):

| Swatch | Scale | Light button | White text | Dark button | Text on it | As text on dark bg |
|---|---|---|---|---|---|---|
| Navy (True Safe) | custom, anchored on #1B3A5C | 900 #1b3a5c | 11.6 | 400 #7ba2cf | 7.6 | 6.7 |
| Blue | blue | 600 #155dfc | 5.3 | 400 #51a2ff | 7.6 | 6.8 |
| Sky | sky | 700 #0069a8 | 5.9 | 400 #00bcff | 9.3 | 8.2 |
| Teal | teal | 700 #00786f | 5.4 | 400 #00d5be | 10.8 | 9.6 |
| Green | emerald | 700 #007a55 | 5.4 | 400 #00d492 | 10.4 | 9.2 |
| Red | red | 600 #e7000b | 4.8 | 400 #ff6467 | 7.0 | 6.2 |
| Orange | orange | 700 #ca3500 | 5.2 | 400 #ff8904 | 8.5 | 7.5 |
| Violet | violet | 600 #7f22fe | 5.9 | 400 #a684ff | 7.1 | 6.3 |
| Charcoal | slate | 800 #1d293d | 14.6 | 300 #cad5e2 | 13.6 | 12.0 |
| Evergreen (SquatchFlow) | custom | 800 #2f6b4f | 6.3 | 400 #5fdaa2 | 11.6 | 10.2 |

Soft tints (selected tab, "In progress" badge, secondary buttons) use the
100 shade with 800 text in light mode and the 950 shade with 300 text in dark
mode; all pass AA. `tests/unit/brand.test.ts` enforces every number in this
table, so a swatch can't be added or changed without passing it.

#### Color research (Dec 3, 2026)

What the palette above is based on, beyond the Apple/Google guidance:

- **Competitors stay neutral.** Jobber's app is described as a neutral palette
  with color used for meaning; Housecall Pro uses color functionally
  (color-coded calendar blocks). None of Jobber, Housecall Pro or
  ServiceTitan publishes an app palette. Takeaway: a calm neutral app where
  color means something (brand = action, status = state) is the norm, and
  being visibly cleaner than these is the bar.
- **Garage-door brands are mostly blue/navy, then red/orange.** Blue and navy
  read as trust and authority (Norm's Door #047DB7, Wayne Dalton blue/navy/barn
  red, Martin teal/navy); red and orange are used by 24/7 emergency-repair
  brands. That's why the swatch list covers navy, blue, sky, teal, red and
  orange, plus green and charcoal. These are marketing conventions, not
  research findings.
- **Sunlight has no standard target.** There's no published outdoor contrast
  ratio; WCAG's 4.5:1 is an indoor baseline. A 2026 Graphics Interface study
  found that bright surroundings hurt *subtle distinctions between light
  colors* most, and that the lightness of what's shown matters more than glare
  on the screen. Rules that follow:
  - Never signal anything with a pale tint alone. Statuses keep icon + word,
    and badge text uses the 700 shade (light) / 400 (dark), well above AA.
  - Primary actions are solid, darker fills (navy-900, x-700), not pastels.
  - Light mode is the default for techs; dark mode is a choice, not automatic
    outdoors.
- **Evergreen sets SquatchFlow apart.** No major field-service competitor or
  common garage-door brand uses forest green, and it doesn't collide with
  `success` because SquatchFlow's own green appears only on SquatchFlow
  surfaces (login, footer, marketing), never next to status badges in a
  company's app.

Later, if companies ask: an "accent" second color, or a free hex picker that
snaps to the nearest safe shade. Neither is in scope now.

### 4.2 Status system (one table for the whole app)

| Status | Color | Icon (Lucide) | Label |
|---|---|---|---|
| Draft | neutral | `file-pen` | Draft |
| Sent | info | `send` | Sent |
| Approved | success | `circle-check` | Approved |
| Declined | error | `circle-x` | Declined |
| Expired | neutral | `clock-alert` | Expired |
| Not scheduled | warning | `calendar-x` | Not scheduled |
| Scheduled | info | `calendar-check` | Scheduled |
| In progress | primary | `wrench` | In progress |
| Completed | neutral | `check` | Completed |
| Invoiced / Unpaid | warning | `receipt` | Invoiced |
| Part paid | warning | `circle-dollar-sign` | Part paid |
| Paid | success | `badge-check` | Paid |
| Cancelled | neutral | `ban` | Cancelled |

Rendered as `UBadge` (subtle variant, leading icon). This also fixes the
"Scheduled" label on jobs with no date across every list (see the
`jobStatusLabel` helper in `app/utils/jobs.ts`).

### 4.3 Typography

- **Inter** (variable), self-hosted via `@nuxt/fonts` so it works offline.
  Falls back to the system font (SF Pro on Apple).
- **Tabular numbers for all money and counts** (`font-variant-numeric:
  tabular-nums`) so totals line up.
- Scale (px): 12 caption · 14 secondary · 16 body (never smaller for inputs, or
  iOS zooms) · 18 emphasized · 22 section title · 28 page title · 34 large
  title (Today, totals) · **56 hero number** (the one count on Today).
- The hero number is tabular, 56px, weight 700. A three-digit count fits in
  the 375px page (16px padding on each side) without wrapping or clipping.
- Section headers in **Title Case**, not ALL CAPS (the current
  `CUSTOMER` / `JOB` / `OPTIONS` labels change).
- Weights: 400 body, 500 labels, 600 titles, 700 for totals, the large title,
  and the hero number.

### 4.4 Space, shape, elevation, motion

- **Spacing:** 4px base. Steps 4, 8, 12, 16, 20, 24, 32, 48. Screen padding 16
  on phones and 24 on iPad/desktop.
- **Radius (concentric):** 8 for inputs and small buttons, 12 for buttons, 16
  for cards, 24 for sheets and modals, full for badges, pills and the FAB.
- **Elevation:** flat cards (1px hairline, no shadow) by default. Shadows only
  on things that float (sheets, popovers, sticky action bars, toasts).
- **Translucent chrome:** top bar and tab bar get a background blur, with a
  solid fallback when Reduce Transparency is on (`prefers-reduced-transparency`).
- **Motion:** 150ms for small state changes and 250ms for sheets, both
  ease-out. Turned off under `prefers-reduced-motion`. A small celebration on
  Approved/Paid (check animation) is the one "expressive" moment.

### 4.5 Icons

- **Lucide** (Nuxt UI's default, ISC license, about 2,260 icons with a
  consistent 2px stroke). Name format: `i-lucide-<name>`.
- Bundled at build time for offline use (section 1).
- **Replace the emoji in the UI** (🛠 ⚠️ 📞 🛡 ✓, about 35 places) with icons.
  Emoji render differently on each device and read as unfinished.
- Every icon-only button has an `aria-label`.
- Core set: `house` Today · `file-text` Quotes · `calendar` Jobs · `users`
  Customers · `book-open` Pricebook · `settings` Settings · `plus` New ·
  `search` · `phone` · `message-square` · `map-pin` · `camera` · `pen-line`
  sign · `send` · `credit-card` · `banknote` cash · `wifi-off` offline ·
  `ellipsis` more.

### 4.6 SquatchFlow's own brand (proposal)

Used where no company brand applies: login, sign-up, the "Powered by
SquatchFlow" footer on customer pages, the marketing site, the app icon.

- **Color:** Evergreen (scale in 4.1): a Pacific Northwest forest green that
  fits the Sasquatch name and is distinct from the navy most garage-door
  companies use.
- **Mark (placeholder):** a footprint (Lucide `footprints`) in an Evergreen
  rounded square, beside the "SquatchFlow" wordmark in Inter Semibold. It
  works for now; a finished logo is worth a designer before selling to other
  companies.
- **Rule:** inside a company's app, the company's brand leads and SquatchFlow
  appears only as a small footer mark (see the iPad preview's sidebar).

---

## 5. Layout and navigation

| Device | Navigation | Layout |
|---|---|---|
| iPhone | Bottom tab bar (5 tabs, translucent), large title that collapses on scroll | Single column; primary action in a sticky bottom bar above the tab bar |
| iPad portrait | Bottom tab bar | Wider single column, two-column forms |
| iPad landscape / desktop | Collapsible sidebar (`UDashboardSidebar`) | List + detail side by side (`UDashboardPanel`), ⌘K search |

- Tabs (decided): **Today · Quotes · Jobs · Customers · More**. Pricebook,
  Invoices, Team and Settings go under More. Today is new: it's the daily
  home (schedule, money waiting, jobs needing a date). Quotes gets its own
  list instead of sharing the dashboard. Techs see the same tabs; under More
  they only get what their role allows.
- The main "new" action lives in a floating button above the tab bar (New
  quote on Today and Quotes, New job on Jobs), within thumb reach.
- **Fix the overlap bugs seen in today's screenshots.** Content scrolls under
  the tab bar with nothing protecting it: the "Swipe left to delete" hint and
  the last quote card show through it. The quote builder's sticky Send/Present
  bar also covers "Add option". Rule: every scroll container gets bottom
  padding equal to the tab bar plus the action bar plus the safe-area inset.
- **Sheets:** a bottom `UDrawer` on phones and a centered `UModal` on
  iPad/desktop, behind one wrapper component (`AppSheet`). Covers customer
  picker, pricebook picker, payment, mark approved, Sunday confirm.
- **Menus:** `UDropdownMenu` for "More" actions, with icons. The first items
  match the swipe actions for the same row.

---

## 6. Components: current → Nuxt UI

| Today | Nuxt UI | Notes |
|---|---|---|
| `.btn`, `.btn.primary`, `.btn.ghost`, `.big-btn` (163 uses) | `UButton` (solid / soft / ghost / link; sizes) | One primary per screen |
| `.input`, `select.input`, `textarea` | `UInput`, `USelect` / `USelectMenu`, `UTextarea` inside `UFormField` | Labels, hints and errors handled consistently |
| `.chip.*` | `UBadge` + status table (4.2) | |
| `.card`, `.list`, `.list-row` | `UCard`; list rows as a shared `AppListRow` | |
| `.pills` (filters, arrival windows) | `UTabs` (pill variant) or `URadioGroup` (cards) | Quote status filters scroll today; use a select on phones |
| Segmented status control (Draft/Sent/…) | Read-only status `UBadge` + `UStepper` showing progress | It looks tappable but is a status |
| `.sheet-backdrop` + `.sheet` | `AppSheet` → `UDrawer` / `UModal` | |
| `AppToast.vue` | `UToast` / `useToast()` | |
| `UpdateBanner.vue` | `UBanner` | |
| `DateField.vue` | Keep, restyle; later `UInputDate` + `UCalendar` if they pass section 7 | |
| `AddressInput.vue` | `UInputMenu` (autocomplete) | |
| `CustomerPicker.vue`, `CatalogPicker.vue` | `UCommandPalette` inside `AppSheet` | Search-first picking |
| `SwipeRow.vue` | Keep (no library equivalent), restyle | |
| `SignaturePad.vue`, `PhotoGrid.vue`, `QuoteDocument.vue` | Keep, restyle | Domain-specific |
| Dashboard stat cards | `UCard` + shared `AppStat` | Labels above numbers, smaller "0" states |
| Empty lists | `UEmpty` | Icon, one line, one action |
| (new) | `UCommandPalette` (⌘K), `USkeleton` loading, `UTooltip` (desktop) | |

Our own components get an `App` prefix (`AppSheet`, `AppListRow`, `AppStat`,
`AppMoney`, `AppStatusBadge`) so it's obvious what's ours and what's Nuxt UI.

---

## 7. Behaviors the redesign must not break

These carry over from [REDESIGN.md](REDESIGN.md), and each one has e2e tests.
Restyling must not weaken any of them:

- Tech rules: fixed-text prices, no price inputs, no Custom item, can't
  remove or reduce office lines, whole quantities ≥ 1, no mark-approved; no
  costs, margins, job totals, invoices, payments or backup. These are also
  enforced on the server, but the UI must not *show* the forbidden controls.
- Mark approved (owner/admin): confirm, pick the option, one unscheduled job,
  "marked approved by [name]".
- Customer links: Decline, superseded/declined links locked, edited Sent
  quotes blocked until re-sent.
- Dates: typed MM/DD/YYYY or YYYY-MM-DD always works. A click in the text
  field never opens a calendar. The calendar button opens an in-page calendar
  for mouse/keyboard and the native picker for touch. Sunday warning plus a
  confirm before saving.
- Offline: photo queue, offline cash payment, card blocked offline, cached
  invoices cleared when a user is downgraded to Tech.
- Build stamp visible in Settings.

e2e tests find elements by role and label text (`getByRole('button', { name:
'Create job' })`). **Keep button and label wording the same** unless we
change the test in the same commit, so the suite remains the safety net for
the whole migration.

---

## 8. Migration plan

Each phase is its own branch → dev → Muse QA → Andrew OK → main, as usual.

0. **Foundation (no visual change to existing screens):** install `@nuxt/ui`,
   Tailwind v4, `@iconify-json/lucide`, `@nuxt/fonts`. Set up the theme in
   `app.config.ts` + `main.css` mapped from tokens.css, with offline icon
   bundling and a test for it. Brand swatches as Tailwind colors, plus the
   contrast check as a unit test. Record precache size before and after.
1. **Shell:** layout, tab bar / sidebar, top bar, safe areas, `AppSheet`,
   toasts, update banner, dark mode, and Settings › Brand (company color and
   logo; needs a company column and migration, dev first). Fixes the overlap
   bugs.
2. **Today + lists:** dashboard, quotes, jobs, customers, invoices.
   `AppListRow`, status badges, empty states, search.
3. **Quote builder + customer quote page** (the money screens), then
   Present/sign.
4. **Job, invoice, payment** flows.
5. **Settings, pricebook, team, equipment, templates**, then delete
   `main.css` and the unused tokens.

Before/after screenshots for every phase go in `design/` (iPhone and iPad), as
in the token sweep.

### Phase 0: what was built (Dec 4, 2026, branch `redesign/phase-0-foundation`)

- **Installed:** `@nuxt/ui` 4.13, `tailwindcss` 4.3, `@iconify-json/lucide`.
  Nuxt UI brings `@nuxt/icon`, `@nuxt/fonts` and color mode.
- **Theme:** `app/assets/css/ui.css` (Tailwind + Nuxt UI, navy/evergreen
  scales, type scale, 8px base radius, status text shades) and `app/app.config.ts`
  (semantic color aliases). Colors are output with `theme(static)` because the
  company brand is picked at runtime.
- **Brand swatches:** `app/utils/brand.ts`. `plugins/brand.client.ts` applies
  one (`$setBrand`), navy for now. `tests/unit/brand.test.ts` checks every
  swatch and status color for AA contrast in both modes, using Tailwind's real
  color values. **To add a swatch:** add it to `BRAND_SWATCHES` (and its scale
  to `ui.css` if Tailwind lacks it), and the test must pass.
- **Status system:** `app/utils/status.ts` (label, color, icon for every quote,
  job and invoice status).
- **Icons:** Lucide, bundled at build time (`icon.clientBundle.scan`), with
  `provider: 'none'` and no API fallback. They render as CSS-masked spans.
  e2e checks they draw offline and that nothing calls the Iconify API. An icon
  name built at runtime (not written literally in a `.vue`/`.ts` file) won't be
  bundled: add it to `icon.clientBundle.icons`.
- **Font:** Inter, self-hosted by `@nuxt/fonts` (one 47 KB woff2, precached).
- **Style guide:** `/design-system` (signed in, not linked from the app).
  Every component, status badge and swatch, in light and dark side by side.
- **Old screens unchanged:** verified by comparing full-page screenshots of 20
  screens/states (iPhone + iPad: Today, Jobs, Create Job, Customers, Pricebook,
  Settings, Team, quote builder, Present, job, invoice) against the previous
  build. What it took:
  - Tailwind's preflight reset is on; `main.css` puts its element rules in
    `@layer base` and restores the browser defaults the old screens relied on
    (heading sizes, paragraph/list margins). Delete those with `main.css`.
  - 14 old CSS variables clashed with Tailwind's names (`--radius-*`,
    `--shadow*`, `--text-xs…3xl`). They're renamed `--qm-*` in the old CSS.
  - Our `useToast()` clashed with Nuxt UI's: renamed `useAppToast()`. Phase 1
    replaces it with Nuxt UI toasts.
- **Color mode** is locked to light (`colorMode.preference`) until phase 1 (now a setting).
- **Offline download (precache):** 82 files / 810 KB (≈286 KB compressed)
  before; 90 files / 1,191 KB (≈422 KB compressed) after. Most of it is Nuxt
  UI's core JS and the theme CSS. `ui.experimental.componentDetection` keeps
  CSS to the components we use (it was 237 KB of CSS without it, 108 KB with).

### Phase 1: what was built (Dec 4, 2026, branch `redesign/phase-1-shell`)

- **Navigation** (`layouts/default.vue`, `utils/nav.ts`): tabs Today ·
  Quotes · Jobs · Customers · More below 1024px; a sidebar (company mark,
  every place, SquatchFlow footer) at 1024px and up. Detail screens (a quote,
  job, invoice…) still have no layout: full screen with a back button.
- **Today / Quotes split:** `/` is Today (today's jobs, scheduling alert,
  money); the quote list moved to `/quotes` (search, filters, swipe-to-delete,
  New quote sheet). "Waiting on customer" opens `/quotes?status=sent`; Today's
  "+ New quote" opens `/quotes?new=1`. Quote back links go to `/quotes`.
- **More** (`/more`): Pricebook (owners/admins), Team, Settings, Recently
  deleted.
- **Nothing hidden behind bars:** the tab bar and the quote editor's Send /
  Present bar measure their real height (`useBarHeight` → `--tabbar-h`,
  `--actionbar-h`) and pages leave exactly that room. Both bars are now nearly
  opaque (97%) so text no longer shows through. Tested in `e2e/shell.spec.ts`.
- **Dark mode:** Settings › Appearance (Light / Dark / Match device), stored
  on the device; Light is the default. The old screens go dark through a dark
  set of the role tokens in `tokens.css`. Present, the customer's quote and
  pay pages, and sign-in are forced light (`definePageMeta({ colorMode })`).
- **Brand color:** Settings › Brand color (owners/admins), saved as
  `settings.brand` in the company's existing synced settings, so **no
  database migration** was needed. It drives Nuxt UI's `primary` and, through
  `--md-sys-color-primary`, the old screens' primary buttons, tabs and
  highlights. Navy stays exactly #1B3A5C. **Not yet:** the logo (needs image
  storage) and the customer pages (quote, pay) using the company's color;
  both are phase 3.
- **Toasts:** Nuxt UI toasts behind the same `useAppToast().show(text, action)`;
  they sit above whichever bottom bar is showing. `AppToast.vue` is gone.

### Phase 2: what was built (Dec 4, 2026, branch `redesign/phase-2-lists`)

- **Startup:** a device that has signed in before opens straight away with
  the membership it last confirmed and checks with the server in the
  background (it used to sit blank up to ~10s on direct links). Signed out or
  removed still goes to sign-in. `e2e/startup.spec.ts`.
- **Today:** date, "Today", a greeting; New quote / New job buttons (full
  width on phones); the "needs scheduling" alert as a tappable row; Schedule
  (today's jobs with status badges); This month tiles (Waiting on customer,
  Paid, Still owed) for owners/admins.
- **Lists (Quotes, Jobs, Customers):** search fields with an icon; Quotes
  filters show counts; status as `StatusBadge` (color + icon + word, from
  `utils/status.ts`), including Expired and "Viewed 3×" with an eye icon;
  icons instead of emoji; `EmptyState` (icon, purpose, one action) for empty
  lists and a "no match" state for searches. Jobs without an arrival window
  no longer reserve an empty time column.
- **Kept on purpose:** swipe-to-delete rows, Edit mode, and the sheets; the
  quote builder, job and invoice screens are phases 3–4.

### Phase 3: what was built (Dec 4, 2026, branch `redesign/phase-3-money`)

- **Quote sync safety (before any restyle):** server row revisions on
  quotes, jobs and invoices (`rev`, migration `20261208100000_row_revisions`):
  an upload made from an older copy is refused instead of overwriting a newer
  save. The device then combines both sides' changes (`utils/merge3.ts`) and
  uploads again. An open quote no longer re-uploads what it just downloaded.
  `e2e/sync.spec.ts` (two devices editing the same quote).
- **Tech functions fail closed** (`20261208120000_tech_functions_fail_closed`):
  someone outside the company (never a member, or a removed tech) is refused
  by every tech sync function. `e2e/roles.spec.ts`.
- **Logo:** Settings › Logo (owners/admins): upload, replace, remove. The file
  is shrunk on the device (PNG, at most 512px) and kept in a public `logos`
  bucket under the company's own folder (`20261208110000_company_logos`). The
  server only passes on a logo from that company's folder.
- **Customer pages wear the company's brand:** the shared quote (`/s/…`,
  `/view`) and the pay page use the company's brand color and logo (initials
  in a tile when there's no logo), read live from the company, so a change
  shows on links already sent.
- **Quote builder:**
  - Status is shown, not a control: a status badge, the valid-until date, a
    Draft → Sent → Approved/Declined stepper, and only the moves that make sense
    now as buttons (Mark sent, Mark approved, Mark declined, Back to draft).
  - Tap, don't type (Andrew's standing rule): quantity steppers; tier chips
    (Good / Better / Best); warranty chips from the company's own templates and
    pricebook; the customer's saved equipment as chips (hidden when there is
    none); Choose saved customer as a button; Dictate on the note to the
    customer (hidden where the browser has no speech recognition).
  - Section titles in Title Case; Lucide icons instead of emoji; Nuxt UI
    buttons for Save, More, Create job / View job, Signed copy, Send and
    Present.
- **Present and the customer quote:** icons instead of text glyphs (close,
  back/next, ticks); the add-on tick uses the company's brand color. Layout
  unchanged: it was already the design.
- **Phone checks** (GitHub issue #3, the production gate): `e2e/phone.spec.ts`.
- **Screenshots:** `design/before|after/{iPhone,iPad}-p3-*.png` (builder, send
  sheet, Present, customer page).

**Still needs typing (to redesign, per the field-first rule):**

| Where | Why it's typed today | Idea |
|---|---|---|
| New customer: name, mobile, email, address | A new person has to be entered once | Contact picker (native apps), address autocomplete already helps |
| Option name and one-line pitch | Usually come from a template | Pick from the company's templates' names |
| "What the customer reads" bullets | Free text per option | Bullets from the pricebook item's description; Dictate |
| Optional extra name (owners/admins) | Custom extras | Extras come from the pricebook; keep typing office-only |
| Quote title | Automatic ("Jordan's quote") unless changed | Fine as is |
| Prices and costs | Office only, never techs | Fine as is |
### Phase 4 (job + invoice detail): what was built (Dec 4, 2026, branch `redesign/phase-4-job-invoice`)

Built ahead of phase 3, in parallel, off the same dev build; the two detail
screens Claude's phase 3 doesn't touch.

- **Job detail:** status is `StatusBadge` from `utils/status.ts` (so a
  dateless job reads "Not scheduled" here too, and the step labels come from
  the same table — "In progress", not "In Progress"); the next-step button
  and header actions are `UButton`s with Lucide icons; the emoji action row
  (call / text / directions / customer), the Sunday warning and the paid
  banner use icons; the linked invoice shows a `StatusBadge`; "Job not
  found" is `EmptyState`. `StatusBadge` gained an optional `size` (detail
  headers use `lg`).
- **Invoice detail:** `StatusBadge` for status, `UButton`s for Record
  payment / Request deposit / delete and the sheet actions, Lucide icons
  for the send rows, the duplicate-payment and offline warnings, and the
  payment-method radios (still tap-to-pick, now with an icon each). Amount
  and deposit inputs keep the shared `.input` styling.
- **Kept on purpose:** the `.sheet` pattern (still no `AppSheet`), the
  `.topbar` full-screen-with-back-button shape, `.paid-banner` and `.next`
  classes (tests measure them), every testid, and all button wording —
  except the job badge label above, updated in `e2e/jobs.spec.ts` in the
  same change. Role gates are untouched: techs still see no totals,
  invoices or payments, and the invoice screen still reads "Invoice not
  found" for them.
- **Coverage:** new `e2e/detail.spec.ts` (badge icon + word, dark mode on
  both screens, payment/deposit sheets, change-status tap list).
- **Review fixes (Dec 4, after Claude's PR #2 review):** the job date line
  no longer restates "Not scheduled" for a dateless job — the badge is the
  only place status is stated, and the date line renders only when a date
  exists (`e2e/jobs.spec.ts` now asserts the badge by testid). The invoice
  deposit button is demoted to the neutral outline style so Record payment
  is the one primary action (the deposit button keeps its `.next` class;
  Record payment now lives in the sticky `MoneyBar`, so the two heights are
  no longer equal by design). The job screen's Sunday warning names the
  company from `settings.businessName` instead of a hard-coded name, with
  neutral wording when no name is set.

---

## 9. Decisions (Dec 3, 2026)

| # | Question | Decision |
|---|---|---|
| 1 | Library | **Nuxt UI v4** (Andrew) |
| 2 | Icons | **Lucide** (Andrew) |
| 3 | Font | **Inter**, self-hosted (Claude, as Andrew asked) |
| 4 | Dark mode | **Phase 1**, per-person setting (Andrew). Plus company brand themes from a gated swatch list (section 4.1) |
| 5 | Navigation | **Today · Quotes · Jobs · Customers · More** (Claude, as Andrew asked; see the preview) |
| 6 | SquatchFlow brand | **Yes** (Andrew). Proposal in section 4.6 |

Still open: the SquatchFlow logo itself (4.6), and whether Andrew wants a
designer for the final mark.

## Sources

- Nuxt UI components: https://ui.nuxt.com/docs/components
- Nuxt UI theming: https://ui.nuxt.com/docs/getting-started/theme/design-system
- Nuxt UI icons (offline bundling): https://ui.nuxt.com/docs/getting-started/integrations/icons/nuxt
- Vuetify 4 / Material 3: https://store.vuetifyjs.com/blogs/vuetify-blog/vuetify-in-january-2026-661-commits-v4-beta-and-the-road-to-v5
- Apple, Adopting Liquid Glass: https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass
- Apple, Liquid Glass overview: https://developer.apple.com/documentation/technologyoverviews/liquid-glass
- Google, Material 3 Expressive research: https://design.google/library/expressive-material-design-google-research
- Jobber look and feel (third-party review): https://connecteam.com/reviews/jobber/
- Housecall Pro vs Jobber (color-coded calendar): https://www.housecallpro.com/housecall-pro-vs-jobber/
- Garage-door branding colors: https://ciwebgroup.com/blog/garage-door-branding
- Norm's Door brand palette: https://brandfetch.com/normsdoor.com
- Wayne Dalton palette (unofficial summary): https://madegooddesigns.com/wayne-dalton-brand-guidelines/
- Martin Garage Doors logo: https://whatthelogo.com/logo/martin-garage-doors/6317
- Situational visual impairment and surround light (GI 2026): https://cs.uwaterloo.ca/~dvogel/gi2026/papers/1075b.pdf
- npm registry versions checked Dec 3, 2026: @nuxt/ui 4.13.1, vuetify 4.3.6, tailwindcss 4.3.5, reka-ui 2.12.0
