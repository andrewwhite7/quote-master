# Phase 5 design brief — Settings, Pricebook, Team, Equipment, Templates

For Claude, before building Phase 5 (the last redesign phase, DESIGN-SYSTEM.md
§8 item 5). One section per screen. Each states the primary action, what is
tappable instead of typed, the declutter rules, and the locked behavior that
must not change. Follow this without asking; anything not covered here follows
the Phase 1–4 patterns.

Phase 5 is a behavior-preserving restyle, like Phases 1–4: no data-shape
changes, no new features, no migrations. When all five screens are off the old
`main.css` classes (`.btn`, `.card`, `.list-row`, `.field`, `.input`, `.seg`,
`.sheet`, `.chip`), delete `main.css` and the unused tokens — last, not first.
Before/after screenshots in `design/` (iPhone + iPad), as in earlier phases.

## Global rules

1. **Stack.** Nuxt UI v4 + Lucide, Inter, Title Case section titles,
   `StatusBadge` (color + icon + word, from `utils/status.ts`) and `EmptyState`
   patterns from Phases 1–4. Tap targets ≥44px (48px for primary actions).
   Primary color is the company's `settings.brand` (navy #1B3A5C default) —
   never hard-code a brand hex. Icons are bundled offline: an icon name built
   at runtime must be added to `icon.clientBundle.icons` or it won't draw
   offline.
2. **Field-first (Andrew's standing rule).** A tech on a job never types when
   a tap can do it: pickers, chips, steppers, presets, photo capture. Free
   text is the last resort, and any field that stays free text gets a
   `DictateButton`. Office-only data entry (prices, costs) may stay typed.
3. **Declutter (issue #10).**
   - One control per value. Never chips **plus** a text box showing/editing
     the same value. A custom value goes behind a "Custom…" chip that swaps
     the chip row for the text field (with a way back). This is the Phase 3
     builder's known flaw in Tier and Warranty (`OptionEditor.vue`) — fix it
     there; do not repeat it on these screens.
   - Long names, chip labels and sub-text wrap. Nothing scrolls or overflows
     horizontally at 375 / 768 / 1280 px. Prices stay `tabular` and on-screen.
   - Cost and margin in editing views render only behind the company's
     "Show my costs and gross margin" setting (`settings.showMargins`) — the
     existing `OptionEditor` pattern (GM badge and Cost input render only when
     `can.manage && showMargins`). No exceptions on these five screens.
   - Status colors are reserved for statuses (§4.1). Nothing else borrows
     them.
4. **Role gates (`useSession().can`) — do not weaken, do not re-implement.**
   - `can.manage` (owner/admin): pricebook, templates, company settings.
   - `can.revenue` (owner/admin): totals, invoices, reports. Techs never see
     costs, margins, quote totals, invoices, payments or revenue, and never
     edit the pricebook. Server-side enforcement already exists (the `tech_*`
     sync functions fail closed); the UI gates must match it exactly.
   - `can.reduce(x)`: a tech may remove/lower only lines they added
     themselves. Techs build scope up, never down.
5. **Locked everywhere.** Keep every `data-testid`, `id` used as a field hook
   (`tier-<optionId>`, `warranty-<optionId>`), `aria-label` on icon buttons,
   and confirm-dialog wording verbatim. These screens carry very few testids
   today (named per screen below) — before renaming any class hooks, grep
   `e2e/` for selectors. Present, the customer quote page and sign-in stay
   forced light; dark mode stays a per-person, per-device setting.

---

## 1. Settings — `app/pages/settings.vue`

**Today.** One long scroll: Account (Team link, Sync) · Your profile ·
Appearance · Business · Brand color · Logo · Trust · Quote fine print ·
Presenting · On this device · App version · Backup · Sign out. There is no
global Save: profile has its own "Save profile"; everything else writes live
into the synced `state.settings`. Keep that — no new Save button, no new
menu. Sign out stays last; Reset stays inside Backup.

**Tap, don't type.**
- Already taps, keep as-is: Appearance segmented control (Light / Dark /
  Match device), Brand color swatches (`aria-pressed`, `data-brand`),
  Presenting order seg (Best first / Good first / As I arrange).
- Closed days arrives with PR #2 as a chip row — when it lands here, chips
  only, no text box.
- "Quotes valid for (days)": preset chips (7 / 14 / 30 / 60) + "Custom…".
  "Next quote number" keeps its number input + Set button (rare, deliberate,
  office-only).
- Bio gets a `DictateButton`. Business name / phone / email / website /
  license stay typed (office, entered once) with today's `tel`/`email` input
  modes. Logo stays Upload / Replace / Remove (a file/photo pick is a tap).

**Declutter.** Section titles are already Title Case — keep. The sync status
line wraps (`white-space: normal`) — keep. The swatch grid wraps. Restyling
must not change the disabled-fieldset behavior below.

**Locked.**
- Gates: one `<fieldset :disabled="!can.manage">` wraps Business, Brand
  color, Trust, Quote fine print and Presenting. Logo, "On this device"
  (the `showMargins` toggle) and Backup render only `v-if="can.manage"`.
  A tech sees the note "Business settings below are managed by your owner or
  admin." Do not turn this into an enabled read-only view.
- `data-testid="logo-preview"` on the logo `<img>`. Swatch buttons keep
  `data-brand="<key>"` and `aria-pressed`.
- Wording, verbatim: update results — "You have the latest version.
  (Server: \<build\>)", "Offline. Try again with signal.", "Couldn’t reach
  the server to check. Try again in a moment."; the "Build \<id\>" line;
  sign-out confirm "\<N\> change(s) haven't uploaded yet and will be lost if
  you sign out. Sign out anyway?"; restore confirm "Add everything from this
  backup? Matching quotes and items are replaced with the backup copy;
  nothing is removed."; "Backup restored. It will sync to your team.";
  next-number result "Next new quote will be #\<n\> (or the next free
  number)."
- The margins toggle label stays "Show my costs and gross margin" with its
  note "Costs are never shown to customers or included in shared links."
  The Appearance helper stays "Light is easiest to read outside in the sun.
  Customer pages and Present always stay light."
- Sync row: status dot states and the `syncLabel` strings ("Syncing…",
  "Offline · …", "All synced · \<time\>") and the "Sync now" button stay.
- Known leftover — do not drive-by fix: the Reset pricebook confirm
  hard-codes "built-in TrueSafe defaults". Flagged separately (Andrew's
  call); keep the string as-is in Phase 5.

## 2. Pricebook — `app/pages/pricebook.vue` + `app/components/ItemEditor.vue`

**Today.** Tabs as a segmented control with counts ("Items · N" /
"Templates · N"); the templates tab is deep-linkable as `?tab=templates`.
Primary action is top-right: "+ Item" on Items, "+ Template" on Templates
(manage only). Items: search field, category pills (All + each category),
list grouped by category with count chips. Row: name; sub-line (variant
summary or description); price right (`catalogPrice`); "% GM" under the
price only when `showMargins` is on, the item has no variants, and a margin
exists. Tapping a row opens the ItemEditor sheet.

**ItemEditor.** A sheet that edits a copy; nothing saves until Save
(top-right of the sheet head; Cancel top-left; "Delete item" at the bottom,
existing items only). Keep the copy-then-save semantics.

**Tap, don't type.**
- Category: existing categories as tappable pills first; a new category
  behind "New category…". (Today it is a free input with a `qm-cats`
  datalist — one control per value applies.)
- Warranty: replace the free-text warranty input with the company's warranty
  chips — same source as `OptionEditor` (distinct warranty strings from
  templates + catalog, capped at 8) — plus "Custom…" revealing the text
  field. Chips and box never both visible.
- Unit: preset chips (each / pair / ft / hr) + "Custom…".
- Price and cost stay numeric inputs with the `$` money wrapper and
  `inputmode="decimal"` (office-only screen; money typing is accepted, per
  the Phase 3 still-typing table). Variant names stay typed (spec strings
  like ".225 x 2 x 30" have no picker) and get a `DictateButton`.

**Declutter.** The variant remove "✕" glyph becomes a Lucide `x` icon button
(`aria-label="Remove option"` stays). Cost input and every "% GM" display in
ItemEditor go behind `showMargins`, like everywhere else (today they always
show). Long variant lists in a row's sub-line wrap; the price never gets
pushed off-screen.

**Locked.**
- Gates: the page redirects `!can.manage` → `/`; nav shows Pricebook only
  when `can.manage`. ItemEditor's Save and Delete render only for
  `can.manage`; the note "Only owners and admins can change the pricebook."
  stays.
- Save propagation, verbatim: "\"\<name\>\" is used in \<N\> template(s) and
  \<M\> draft quote(s). Update them with these changes?\n\nSent and approved
  quotes are never changed." Sent and approved quotes are never touched.
  Base price = cheapest variant — that rule stays.
- Delete confirm, verbatim: "Delete \"\<name\>\" from the pricebook? Quotes
  and templates that already use it keep their copy."
- Empty state, verbatim: "Your pricebook is empty" / "Add the parts, labor
  and packages you sell. Give an item options (sizes, grades) when the price
  depends on them." / "Add first item".
- No `data-testid`s exist on this screen today.

## 3. Team — `app/pages/team.vue`

**Today.** Primary action: "+ Add" (topbar, `can.manage` only) opening the
"Add to team" sheet (Name, Email, Role seg, "Add to team"). Success state:
"\<email\> is on the team." + "Text or share sign-in link" + "Add someone
else". Tapping an editable row opens the edit sheet (role seg, "Share
sign-in link again", "Remove access" / "Give access again").

**Tap, don't type.** Role is already a segmented control in both sheets —
keep. Name and email are typed once by the office (email keeps
`inputmode="email"`, `autocapitalize="off"`). This screen is already
tap-first; the work is the restyle, the chip fix below, and the standard
back button ("Settings" label preserved) in place of the "‹ Settings" text
link, matching the Phase 4 detail pattern.

**Declutter.** Row role chips currently borrow status colors (the
`draft`/`sent`/`approved` classes). Role is not a status — give it a neutral
chip. Keep the "(you)" suffix and the "· No access" suffix. The role-help
paragraph under the list stays one wrapped block.

**Locked.**
- Gates: a row is editable only when `can.manage && canEdit(row)`, where
  `canEdit` = not yourself, not the owner, and (you are the owner OR the row
  is a tech). Only the owner can grant Admin — the Admin segment is disabled
  for non-owners in both sheets. Techs can open Team read-only; nav hints
  differ by role (manage: "Add techs, change roles"; otherwise "Who is on
  the team") — keep both.
- Role labels and help, verbatim: Owner — "Everything, including adding
  admins"; Admin — "Quotes, pricebook, templates, settings and the team";
  Tech — "Writes and presents quotes; reads the pricebook".
- Remove-access confirm, verbatim: "Remove \<name\>'s access? Their quotes
  stay. You can turn access back on later." Inactive sheet text: "This
  person can't sign in or see anything. Their past quotes are kept."
- Share text, verbatim — including the legacy product name; do not change
  it in Phase 5: "You've been added to \<org\> in Quote Master. Open this,
  enter your email, and type the code we send you:" with the
  `/login?email=` link. Clipboard fallback alert: "Copied. Paste it into a
  text to them."

## 4. Equipment — customer page section + `app/pages/equipment/[equipmentId].vue`

**Today.** The list lives on the customer page: an "Equipment" section with
a count and "+ Add" (→ `/equipment/new?customer=<id>`). Rows read
"Door · \<Brand Model\>" with sub "\<size\> · \<wire size\> · Installed
\<date\>", or "No details yet"; empty state "No doors or openers on file
yet". The detail screen (`layout: false`, back to the customer) holds the
form, then — for existing records — Photos, Quotes, Jobs, Invoices history.
Primary action: the full-width bottom button, "Add equipment" (new) /
"Save" (existing); "Remove equipment" (danger) below it, existing only.
This is the most typing-heavy screen left in the app, and it is a field
screen — techs fill it in on site. It is the tap-first priority of Phase 5.

**Tap, don't type.**
- Type: the native `<select>` becomes two chips — Door / Opener.
- Brand: chips built from brands already on this company's equipment
  records, + "Custom…" (text field + `DictateButton`). Model stays typed
  with dictation — model strings vary too much for presets.
- Door size and the Springs specs (Wire size, Length, Inside diameter):
  chips built from values already on this company's records (door sizes on
  file; spring specs from pricebook spring variants), + "Custom…". Wind:
  the Unknown / Left / Right select becomes three chips.
- Cycle life: chips for the values today's placeholder names — 10,000 /
  25,000 / Lifetime — + "Custom…".
- Warranty "Tier / coverage": chips from the company's warranty terms (same
  source as `OptionEditor`) + "Custom…". Parts (months) / Labor (months):
  preset chips from values already used on this company's equipment +
  "Custom…" revealing the number input.
- Installed and Expires keep `DateField` — its tested behavior is locked
  (DESIGN-SYSTEM §7) until `InputDate` matches it.
- Notes and Warranty notes stay textareas and gain `DictateButton`.
- Photos (`PhotoGrid`) are already capture-first — keep them ahead of the
  history sections, and keep Save ahead of Photos (it is today); Save must
  never sit below a long history list.

**Declutter.** History rows move to the Phase 2–4 list pattern and their
status chips to `StatusBadge` (today they use the raw `.chip` classes with
`JOB_STATUS_LABEL` etc.). Long brand/model lines wrap; totals stay tabular.

**Locked.**
- Gates: there is deliberately **no** `can.manage` gate on equipment
  editing — any role, techs included, can add and edit equipment. Do not
  add one. Money on this screen: quote and job totals on history rows
  render only `v-if="can.revenue"`, and the entire Invoices section renders
  only `v-if="can.revenue"`. Keep exactly that.
- Toasts, verbatim: save → "Equipment added" (new) / "Saved"; remove →
  "Equipment removed" **with the Undo action** (delete returns an undo —
  keep the pattern).
- Remove is a sheet (`role="alertdialog"`, `aria-labelledby=
  "delete-equipment-h"`): heading "Remove this door?" / "Remove this
  opener?" (kind-driven); body, verbatim: "Its record will be removed.
  Existing quotes, jobs, and invoices keep their copied history but lose
  this equipment link." Buttons "Remove equipment" / "Keep equipment".
- Section titles, verbatim: "What's installed", "Springs" (doors only),
  "Warranty", "Notes", "Photos of this equipment", "Quotes", "Jobs",
  "Invoices"; empty rows "No quotes for this equipment yet" / "No jobs for
  this equipment yet" / "No invoices for this equipment yet".
- Field labels, verbatim: Type, Brand, Model, Door size, Installed; Wire
  size, Length, Inside diameter, Wind, Cycle life; Tier / coverage, Parts
  (months), Labor (months), Expires, Warranty notes; the Notes label
  "Anything the next tech should know".
- Data shape is locked: the file's header comment states install/warranty
  details live here so the warranty register can use them. Do not change
  the `Equipment` type, `springSpecs`, or the `warranty{…}` shape in a
  restyle.

## 5. Templates — list (Pricebook › Templates tab) + editor (`app/pages/templates/[id].vue`)

**Today.** The list is the Templates tab of the Pricebook (see §2 for the
tab itself). Row: option-count tile, name, sub = option names joined
" · " (or "No options yet"), right side "from $\<cheapest option total\>"
when the template has options. Primary action "+ Template" creates a
"New template" and opens the editor immediately.

The editor has **no Save button** — edits write live into `state.templates`,
like the quote builder's autosave. Keep that; do not invent a save flow.
Header: back to `/pricebook?tab=templates`, title = template name, "Delete"
(ghost danger, manage only). Body: name/category card → Options
(`OptionEditor` cards, responsive grid) → dashed "+ Add option" tile →
"Extras offered with this template" checklist (every catalog item:
checkbox, name, category, price).

**Tap, don't type.**
- `OptionEditor` is shared with the quote builder — the issue #10 fix lands
  in both at once: Tier chips (Good / Better / Best) and Warranty chips
  stay; the always-visible text boxes under them go. A "Custom…" chip swaps
  the chip row for the text field, with a way back. The revealed fields keep
  the ids `tier-<optionId>` and `warranty-<optionId>`.
- Category: same treatment as ItemEditor — existing categories as chips +
  "New category…".
- Option name and One-line pitch stay typed (in the template editor they
  are the source the Phase 3 table says quotes should pick from); the pitch
  gains a `DictateButton`. "What the customer reads" bullets gain the
  Phase 3 idea: offer the pricebook description of the option's items as a
  one-tap insert, plus dictation; Enter-adds-a-line stays.
- The Recommend toggle stays a toggle, and Ribbon text stays conditional on
  it (already one control at a time — keep).
- Extras checklist: the whole row becomes the tap target (it is a `<label>`
  today) with the checkbox state preserved; price stays visible.

**Declutter.** The options grid (`minmax(min(100%, 440px), 1fr)`) stacks
full-width at 375px. The `OptionEditor` summary row (tier, ribbon, GM%,
total) wraps instead of squeezing the total off. Templates list intro,
verbatim: "A template is a set of options that loads into a new quote in
one tap. Build one here from your pricebook, or open any quote and use
More → Save as template."

**Locked.**
- Gates: the editor redirects `!can.manage` → `/`; the
  `<fieldset :disabled="!can.manage">` and `v-if="can.manage"` Delete stay
  as they are. (The in-page note "Only owners and admins can change
  templates. Use this one from New quote." is currently unreachable behind
  the redirect — the redirect is the behavior; do not soften the gate into
  a read-only view.)
- New-option defaults: tier auto-fills Good / Better / Best by position,
  then "Option N". Duplicate inserts "\<name\> (copy)" and clears the
  badge. Only one option may carry the recommend badge — setting one clears
  the others; the default ribbon text is "Most popular".
- Delete confirm, verbatim: "Delete the \"\<name\>\" template? Quotes
  already written from it are kept." — then back to
  `/pricebook?tab=templates`.
- Labels, verbatim: "Template name (becomes the quote title)"; Category
  placeholder "Springs, Openers, Doors…"; section titles "Options" and
  "Extras offered with this template".
- Shared-component rules (the builder depends on them — do not weaken while
  restyling): techs see the read-only price (`data-testid="locked-price"`),
  quantity floors at the office-set quantity (`can.reduce`), custom lines
  are office-only (`CatalogPicker` gets `:allow-custom="can.manage"`), and
  adding a catalog line auto-fills the option warranty from the item's
  warranty when the option has none. The option-remove confirm is the
  shared component's wording ("Remove this option?" / "\"\<name\>\" and its
  line items will be removed from this quote.") — keep it as-is in Phase 5,
  even in template context.
