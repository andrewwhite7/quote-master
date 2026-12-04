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
| Navy (True Safe) | custom, anchored on #1B3A5C | #1b3a5c | 11.6 | navy-400 #80a4cb | 7.8 | 6.9 |
| Blue | blue | 600 #155dfc | 5.3 | 400 #51a2ff | 7.6 | 6.8 |
| Sky | sky | 700 #0069a8 | 5.9 | 400 #00bcff | 9.3 | 8.2 |
| Teal | teal | 700 #00786f | 5.4 | 400 #00d5be | 10.8 | 9.6 |
| Green | emerald | 700 #007a55 | 5.4 | 400 #00d492 | 10.4 | 9.2 |
| Red | red | 600 #e7000b | 4.8 | 400 #ff6467 | 7.0 | 6.2 |
| Orange | orange | 700 #ca3500 | 5.2 | 400 #ff8904 | 8.5 | 7.5 |
| Violet | violet | 600 #7f22fe | 5.9 | 400 #a684ff | 7.1 | 6.3 |
| Charcoal | slate | 800 #1d293d | 14.6 | 300 #cad5e2 | 13.6 | 12.0 |
| Evergreen (SquatchFlow) | custom, from green | #397a5a | 5.1 | #73d2a2 | 11.0 | 9.8 |

Soft tints (selected tab, "In progress" badge, secondary buttons) use the
100 shade with 800 text in light mode and the 950 shade with 300 text in dark
mode; all pass AA. In phase 0 this check becomes a script plus a unit test,
so a new swatch can't be added without passing it.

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
  title (Today, totals).
- Section headers in **Title Case**, not ALL CAPS (the current
  `CUSTOMER` / `JOB` / `OPTIONS` labels change).
- Weights: 400 body, 500 labels, 600 titles, 700 only for totals and the large
  title.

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
- npm registry versions checked Dec 3, 2026: @nuxt/ui 4.13.1, vuetify 4.3.6, tailwindcss 4.3.5, reka-ui 2.12.0
