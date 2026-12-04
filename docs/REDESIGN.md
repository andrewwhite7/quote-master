# Redesign: status and start conditions

Status: **phase 0 (foundation) built** on `redesign/phase-0-foundation`, Dec 4, 2026. Both start conditions below are met: Muse passed the calendar fix (c6511c66), and Andrew chose Nuxt UI + Lucide.

## When it starts

Both of these have to be true:

1. **This round passes Muse's spot-check on dev.** The round covers the Create
   Job date fix, owner "mark approved" (one job created as part of approving,
   and the record shows how it was approved), tech price and reduction locks,
   and tech Settings (no backup or cost toggle). Production stays on the
   previous build until that check passes.
2. **Andrew picks the component library.** On Dec 3 he asked for a real
   component library plus an icon library, leaning Nuxt UI.
   [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) recommends Nuxt UI v4 + Lucide and
   lists the open decisions. Until he approves it: no library installs and no
   component work, only documentation.

## What exists already

- Design tokens and the normalized screens from the design-token sweep
  (commit `80fe404`): semantic color tokens, accessible contrast, 44px tap
  targets. Tokens live in `app/assets/tokens.css`.
- Before/after screenshots of that sweep (iPad and iPhone: dashboard, quotes
  list, quote builder, job, invoice) in `design/before` and `design/after`.

## Rules that carry into the redesign

Any redesign has to keep these behaviors (each one has e2e tests):

- Techs see customer-facing quote prices but never costs, margins, job
  totals, invoices or payments. Techs can't edit prices, set fractional
  quantities, or remove anything the office put on a quote. They build scope
  up from the pricebook, and only owners/admins reduce a total.
- Owners/admins can mark a quote approved without a signature. It creates
  exactly one unscheduled job, and the record reads "marked approved by
  [name]". Signed approvals read "signed from their link" or "signed in
  person".
- Date fields accept typed dates. A mouse/trackpad click in the text field
  must not open a calendar, because an open desktop calendar takes every
  keystroke. The calendar button opens an in-page calendar for mouse and
  keyboard (Chrome's native popup dropped mouse-clicked days, fixed in
  `c6511c6`) and the native picker for finger taps.
