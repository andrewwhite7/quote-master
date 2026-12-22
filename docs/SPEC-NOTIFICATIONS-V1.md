# Customer notifications v1 — email only

Spec for [issue #31](https://github.com/andrewwhite7/quote-master/issues/31).
Turns section 1 of [ROADMAP-RESEARCH.md](ROADMAP-RESEARCH.md) into buildable
slices. Texting stays out: it is blocked on 10DLC approval and is specced
separately in [#280](https://github.com/andrewwhite7/quote-master/issues/280).
Email is the channel for v1, and the same triggers stay so #280 can add text
later without a second set of events.

This document is the spec. It does not send mail, change production, or
touch real customer data.

**Risk tier for the build slices: High.** They send mail to customers, add
schema, and (for job finished) include a pay link.

---

## 1. What already exists

Read these before building. Do not add a second sender, a second layout, or
a second booking email.

| Piece | Where | What it does today |
| --- | --- | --- |
| Resend sender | `server/utils/email.ts` | `sendEmail()` posts to Resend from `quotes@truesafegaragedoors.com`, with the company name as the display name. `emailLayout()`, `button()`, `esc()`, `usd()`. Every call requires `orgId` and `qaSandbox`. |
| Dev / Preview redirect | `planOutboundEmail()` in the same file; `ENVIRONMENTS.md` | When `EMAIL_REDIRECT_TO` is set, every message goes to that one inbox and the subject becomes `[TEST to <real address>] …`. Never set that variable in Production. |
| QA Sandbox | same | A `qa_sandbox` company never emails the original recipient. Redirect when `EMAIL_REDIRECT_TO` is set; otherwise skip. History records `redirected` or `skipped`, not `emailed`. |
| Test outbox | `EMAIL_OUTBOX_DIR` | Unit and Playwright tests write JSON instead of calling Resend. Never set in Vercel. |
| Quote email | `server/api/quotes/email.post.ts` | Manual. Out of scope. |
| Invoice email | `server/api/invoices/email.post.ts` | Manual, office only (techs get 403). Builds the pay link with `upsertPayLink()`, shows item names with no per-line prices, and a **Pay** button when card checkout is available and the balance is at least $0.50. Paid invoices become a receipt. |
| Job booked email | `server/api/jobs/confirm.post.ts` | Exists. Date, arrival window, service address, and work description. Subject `You're booked with <business> - <date>`. Does **not** include the tech name. The office chooses whether to send: checkbox on new job and on Present schedule; on the job page, schedule offers "Send confirmation email" after save. Job → More can send it again. No customer email → `{ status: 'skipped' }`. |
| Team assignment email | `server/utils/jobAssignmentNotify.ts` | Emails the **tech**, not the customer. Pattern to copy for a retryable queue: DB trigger writes a row, server claims it, send is idempotent. |
| Customer portal | `/c/<token>`, `server/utils/customerPortal.ts` | The only customer-facing warranty view. Shows quotes, invoices, and warranties. Link lasts 90 days. First mint is owner/admin. |
| Pay page | `/pay/<token>` | Customer invoice with Pay now. |
| Review link | **Not in this app.** Website config `andrewwhite7/TrueSafe-Garage-Doors-` → `config/business.ts` → `business.reviews.writeReviewUrl` = `https://g.page/r/CUKhGHsgGj3yEAE/review`. Settings here only store Google **rating** and **review count**. | |
| Warranty certificate | **Does not exist** as its own page or PDF. | Closest existing field is the portal warranties section. |
| Company timezone | **Does not exist.** Signed-agreement times are hard-coded `America/Chicago`. | |
| Scheduled jobs | **None** in `vercel.json`. No Vercel cron. | |
| Per-company notification settings | **None.** | |

Job fields the emails may use, all already on the saved job: `customer.name`,
`customer.email`, `serviceAddress`, `description`, `items[].name`,
`items[].qty`, `scheduledDate`, `arrivalWindow`, `assigneeName`, `status`,
`completedAt`, `invoiceId`, `customerId`, `historical`. Do not invent a bio,
ETA, photo URL, or reschedule token. Job photos live in the private
`job-photos` bucket and have no customer link.

Imported Housecall Pro history (`job.historical`) must never send a customer
notification. Those jobs were finished in the old system.

---

## 2. The four emails

| Email | Status | v1 channel |
| --- | --- | --- |
| Job booked | **Exists.** Extend the current confirmation. Do not add a second booking email. | Email, only when a person asks (same checkbox and "Send confirmation email" as today). |
| Day-before reminder | **New.** | Email, automatic when the company turns it on. |
| Job finished | **New.** | Email, automatic when the company turns it on. |
| Review request | **New.** | Email, automatic when the company turns it on. Same day, every finished customer. |

Quote sent, quote approved, paid receipt, On my way, and tune-up stay as
they are. They are not part of this v1.

Each message type stores a channel: `email` in v1. #280 later adds `sms`
and falls back to email. Do not hard-code "email is the only channel that
will ever exist" into the settings shape.

---

## 3. Triggers

All automatic sends read the **saved** job from the database, the same way
`confirm.post.ts` does. The browser never supplies the recipient.

Skip, and record why, when any of these is true:

- no valid `customer.email`
- job `deleted` or `status === 'cancelled'`
- `job.historical` is set
- that message type is off for the company
- this job already has a successful send (or a QA redirect/skip recorded as done) for that type and that schedule key
- quiet hours are in effect (automatic types only; see §6)

### 3.1 Job booked — exists, extend

**Trigger (unchanged):** a signed-in member calls `POST /api/jobs/confirm`
after the job is saved, because they ticked the confirmation box or tapped
Send confirmation email. Still requires a date. Still refuses a cancelled job.

**Change:** add the assigned tech's name when `assigneeName` is non-empty.
Leave the send optional. Do not start emailing every booking on its own.

Reschedule: sending again is still a person tapping Send. A new date does
not by itself mail the customer.

### 3.2 Day-before reminder — new, scheduled

**Trigger:** a scheduled job, once per company local morning, for jobs whose
`scheduledDate` is **tomorrow** in the company's timezone, and whose status
is `scheduled` or `in_progress`.

There is no cron in the repo today. Add one Vercel cron on the production
deployment:

- Path: `GET /api/cron/customer-notifications`
- Auth: `Authorization: Bearer <CRON_SECRET>`. Reject when the secret is
  missing or the header does not match. Vercel sends that header when
  `CRON_SECRET` is set on the project.
- Schedule: hourly, `0 * * * *`, **if the Vercel project is Pro or
  Enterprise**. Hobby cron may run only once per day and will fail the
  deploy if the expression is hourly. Confirm the plan before merging the
  cron slice (`needs:andrew` / Muse dashboard check). If the project is
  Hobby, use one daily UTC hour that lands in the morning in
  `America/Chicago`, and accept that other timezones wait until that run.

The handler is reconciliation, not "send whoever is due this minute":

1. Load companies that have the reminder on.
2. For each, compute tomorrow's `YYYY-MM-DD` in that company's timezone.
3. Select saved jobs for that date that have not been reminded for that date.
4. Send, up to the per-run cap in §7.
5. A second invocation the same day sends nothing new.

Vercel cron runs **only on the production deployment**. Preview and
`dev.squatchflow.com` do not get the schedule. QA calls the same handler
with the cron secret (or a QA-only signed-in owner path that refuses any
company that is not `qa_sandbox`). Cron does not follow redirects.

If the job is booked **on** the appointment day, or after the morning run
for tomorrow, do not send a day-before reminder. The booking email already
covered it.

If the date moves to a new day, the old reminder does not count for the new
date. One reminder per job per `scheduledDate`.

No reschedule link. Nothing in the app lets a customer change the date.
The email says to call or reply.

### 3.3 Job finished — new

**Trigger:** the job's first transition into `completed`, `invoiced`, or
`paid`, after that row is saved. `completedAt` is stamped on that first
entry (`ensureWarrantiesForJob`). Use the same moment.

Office path "Complete & invoice" lands on `invoiced` and creates the
invoice in the same save. Tech path "Mark completed" can land on
`completed` with no invoice yet.

One job-finished email per job. If the invoice is not saved yet, send the
work summary and the warranty link, and omit Pay now. Do not send a second
job-finished email when the invoice appears later. The office still has
the existing **Email invoice with Pay button** on the invoice page.

Do not also auto-send `POST /api/invoices/email`. That stays a manual
office action, so the customer is not billed twice in the inbox for the
same invoice unless the office chooses to resend.

Detection belongs on the server after the job row is saved, not in the
browser. The assignment-alert trigger is the pattern: a saved status
change writes a pending row; a worker sends it. The worker can be the
same cron, plus an immediate kick from the app after sync when the device
is online, so "same day" does not wait for the next hour.

### 3.4 Review request — new

**Trigger:** the same first completion as job finished, same calendar day
in the company's timezone.

Rules, from the research and from Google / FTC guidance cited there:

- Send to **every** customer with an email whose job finished. No
  "how did we do?" screen. No star filter. No NPS. That is review gating.
- No discount, gift, or other incentive for a review.
- One review request per job.
- The link is the company's direct Google review URL (§4.4). If that
  setting is blank, skip and record `no-review-link`. Do not fall back to
  a search page, and do not hard-code TrueSafe's URL into another
  company's mail.

Job finished and review request are two emails. Do not merge them: the
finished mail carries the invoice and Pay now, and a pay ask plus a review
ask in one message buries both.

If completion happens during quiet hours, hold the review request until
quiet hours end. If that is the next morning, send it then and record that
it left the same-day window. Do not drop it.

Imported history never gets a review request.

---

## 4. Content

Use `emailLayout`, `button`, and `esc`. From-name is the company
`businessName`. Reply-To is the company email when it is a valid address,
same as the current confirmation. Plain-text part required.

Customer-facing copy never names a supplier. Job-finished and invoice
blocks list item **names and quantities only**. The invoice total and the
amount due may appear, because the existing invoice email and pay page
already show those. Do not print per-line prices.

Omit a row when its field is blank. Do not write "Not entered" on a
customer email (that wording is for the tech assignment mail).

Greeting: `Hi <customer first name>,` or `Hi there,` when the name is blank.

### 4.1 Job booked

Keep the current subject and the current rows (Date, Arrival window,
Address, Work). Add:

| Row | Field |
| --- | --- |
| Technician | `job.assigneeName`, only when non-empty |

Keep "We'll call if anything changes" and the company phone. No new link.

### 4.2 Day-before reminder

Subject: `Reminder: <business> is scheduled tomorrow - <long date>`

Body:

- Date, arrival window, address, technician (same fields as booked)
- Work description when present
- "Need to change this? Call <phone> or reply to this email."
- No reschedule URL

### 4.3 Job finished

Subject: `Your visit from <business> is complete`

Body:

- Short thanks
- Work: `description`, then item names and quantities
- Technician when `assigneeName` is set
- Address when set
- **Warranty:** when the job has a `customerId` and a warranty record was
  created for this job, a button **View your warranty** to that customer's
  portal `/c/<token>`. The portal already lists warranties. Mint or reuse
  the portal link on the server (same rules as `portal.post.ts`: 90 days,
  one active link per customer). If there is no `customerId`, or no
  warranty record, omit the button. Do not build a new certificate PDF in
  v1.
- **Invoice:** when `invoiceId` is saved, reuse `upsertPayLink` and the
  same Pay rules as `invoices/email.post.ts` (`canPay`: not paid, company
  can take card payment, balance at least 50 cents). Button label matches
  the invoice email: `Pay <amount>` or `Pay deposit <amount>`, or
  **View invoice** when Pay is not available. Item names, total, amount
  paid, balance. No per-line prices.
- Company phone

The portal link shows that customer's other quotes, invoices, and
warranties, not only this job. That is the existing page. Say "your
warranty" on the button; the page title can stay "Your paperwork".

### 4.4 Review request

Subject: `Thanks from <business>`

Body (draft — Andrew confirms the wording, §10):

- Thanks for having us out
- One button **Leave a Google review** pointing at the company's
  `reviewUrl`
- Company phone, so a problem can come back to the shop
- No star rating widget, no "if you were happy", no incentive

`reviewUrl` is a new company setting. For TrueSafe only, the value to
enter is the website config link
`https://g.page/r/CUKhGHsgGj3yEAE/review`. Other companies paste their own
Google "write a review" link. The app does not read the website repo at
send time.

Validate `reviewUrl` as `https` and at most 500 characters. Reject
`javascript:` and non-https.

---

## 5. Per-company settings

Stored on `organizations.settings`, edited in Settings by owner/admin
(`can.manage`), same fieldset pattern as the rest of business settings.
Techs do not see the controls.

| Setting | Default | Meaning |
| --- | --- | --- |
| `notifyJobBooked` | unused for auto-send | Booking stays person-triggered. No new switch required for v1. |
| `notifyDayBefore` | `false` | Automatic day-before email |
| `notifyJobFinished` | `false` | Automatic job-finished email |
| `notifyReviewRequest` | `false` | Automatic review request |
| `notifyChannel.<type>` | `email` | Reserved for #280. v1 writes and reads `email` only. |
| `quietHoursStart` | `21:00` | Local time, inclusive |
| `quietHoursEnd` | `08:00` | Local time, exclusive |
| `timeZone` | `America/Chicago` | IANA zone. TrueSafe is in Texas; agreement mail already prints Central. |
| `reviewUrl` | `''` | Direct Google review link |

Defaults are **off** for the three new automatic emails so merging the
code does not mail real customers. Andrew turns a type on per company
after QA.

`timeZone` must be a real IANA name. Invalid values fall back to
`America/Chicago` and the settings screen shows the problem.

Copy on the settings card, plain language: each switch says what the
customer gets and that nothing sends until the switch is on. Quiet hours
say automatic emails wait until morning. Review copy says every finished
customer is asked, with no rating filter.

Tap targets at least 44px. No new Save button: settings already write
live into the synced `state.settings`.

---

## 6. Quiet hours

Automatic mail (day-before, job finished, review request) does not send
while the company's local time is inside quiet hours. Default 9:00 PM to
8:00 AM, matching the product default already written on #280 for texts.
That default is a product choice, not a legal opinion. Andrew confirms it.

A message held for quiet hours stays pending and sends on the first run
after quiet hours end, if the job is still eligible (not cancelled, still
has an email, type still on).

Job booked is **not** held. A person chose to send it, including in the
evening.

Day-before reminders should be scheduled for the morning after quiet hours
end (default 8:00 AM local), so the cron does not enqueue a pile of mail
at 9:00 PM.

There is no per-customer timezone. Use the company timezone.

---

## 7. Resend limits

From Resend's docs (rate limit and quotas), as of this spec:

- **10 requests per second** per Resend team, shared by every API key.
  Over that, Resend returns 429. There is no burst above the stated rate.
- **Free plan:** 100 emails per UTC day and 3,000 per month. Each To/Cc/Bcc
  recipient counts. Daily quota resets at midnight UTC.
- **Paid plans:** no daily cap; monthly quota depends on the plan.

This app's Resend account also sends sign-in codes, quotes, invoices,
portal links, invites, and assignment mail. Notification sends share that
budget.

Build rules:

- The cron sends **at most 5 messages per second**, sequential, so a
  reminder run cannot starve login codes.
- Cap one cron invocation at **40** notification sends. Leftovers stay
  pending for the next hour.
- On Resend 429, leave the row pending, stop the run, and try next hour.
  Do not mark the customer as emailed.
- Log the Resend status and error name only. Never log the API key or the
  message body.
- The current Resend plan (Free vs paid) is a dashboard fact. Muse or
  Andrew confirms it before any company turns automatic mail on in
  production. If the account is still on Free, 100/day is shared with
  sign-in codes and is too small for automatic customer mail.

`sendEmail` today does one recipient per request for these flows. Keep
that. Do not add the batch API in v1.

---

## 8. `EMAIL_REDIRECT_TO` and QA

Keep the existing `sendEmail` behavior. Notification code must call
`sendEmail` with `orgId` and `qaSandbox` from `getOrg`. Do not add a
second Resend client.

| Environment | What happens |
| --- | --- |
| Local / CI with `EMAIL_OUTBOX_DIR` | Written to the outbox. No Resend call. |
| Preview and Development, `EMAIL_REDIRECT_TO` set | All mail, including these notifications, goes to that one test inbox. Subject is prefixed `[TEST to <customer>]`. |
| QA Sandbox company, redirect set | Same redirect. Record `redirected`. Customer is not mailed. |
| QA Sandbox company, redirect unset | Skip. Record `skipped`. |
| Production, real company | Send to the customer. `EMAIL_REDIRECT_TO` must be unset. |

QA of the build slices: QA Sandbox company only, on
`https://dev.squatchflow.com` or a claimed QA slot. Use `@example.com`
customer addresses. Read the redirected copy in the dev test inbox, or
the skip result when no redirect is configured. Never
`https://app.squatchflow.com`. Never a real customer.

Because Vercel cron does not run on Preview, the reminder and the
completion worker need a QA trigger that only works for a `qa_sandbox`
company (or a direct call with `CRON_SECRET` on that deployment). The
trigger must not be able to mail a real company.

---

## 9. Data the build will add

Show this in the pull request **before** any migration runs. Dev database
first (`cotooydvktvngmtwahmg`). Never production unless Andrew says so.

Suggested shape (the build PR may rename columns; it may not skip the
idempotency):

```sql
-- Pending and finished customer notifications. Service role only.
create table public.customer_notifications (
  org_id uuid not null references public.organizations(id) on delete cascade,
  job_id text not null,
  kind text not null check (kind in ('day_before', 'job_finished', 'review_request')),
  -- Day-before: the scheduledDate (YYYY-MM-DD). Others: ''.
  schedule_key text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'skipped', 'redirected', 'failed')),
  attempts integer not null default 0,
  outcome text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  primary key (org_id, job_id, kind, schedule_key)
);
```

RLS on, no client policies, same as `job_assignment_alerts`. Claim with an
atomic update so two cron runs cannot send twice. Give up after 3 failed
attempts.

Job booked keeps using `job.confirmation` on the job record. Do not move
it into this table in v1.

A trigger on `jobs` inserts `job_finished` and `review_request` when status
first becomes completed, invoiced, or paid, the job is not deleted, and
`historical` is absent. The day-before rows are inserted by the cron when
it finds tomorrow's jobs, so a job booked after the reminder window does
not get a stale row.

Settings keys in §5 need no SQL migration: they live in
`organizations.settings`.

---

## 10. needs:andrew

Do not guess these. Build slices that depend on an unanswered item wait.

1. **What to send.** Confirm the four emails in §2, and that v1 does not
   add On my way, receipts, or quote follow-ups.
2. **Job booked.** Keep the current "send only if someone ticks the box"
   behavior, and only add the tech name? Or mail every booking
   automatically?
3. **How soon.** Day-before reminder at 8:00 AM company time the day
   before — yes or no? Job finished and review request as soon as the job
   is saved complete, held only for quiet hours — yes or no?
4. **Quiet hours.** Is 9:00 PM–8:00 AM company time the right default for
   email? Company timezone default `America/Chicago`?
5. **Review-link wording.** Approve or rewrite the §4.4 draft. Confirm
   the button goes straight to
   `https://g.page/r/CUKhGHsgGj3yEAE/review` for TrueSafe, and that other
   companies paste their own link in Settings.
6. **Two emails on completion.** Job finished and review request as two
   messages the same day — yes or no?
7. **Warranty link.** Is the existing customer portal acceptable as the
   warranty link for v1, given there is no certificate page?
8. **Defaults.** New automatic emails start **off** for every company
   until an owner turns them on — yes or no?
9. **Vercel plan and Resend plan.** Hourly cron needs Pro. Automatic mail
   needs a Resend plan that is not the 100/day Free cap, because sign-in
   codes share the account. Who confirms both dashboards?

---

## 11. Out of scope

- SMS, 10DLC, Twilio, shared inbox (#26, #280)
- On my way, live ETA, tech photo and bio
- Before/after photos in email (bucket is private)
- A new warranty-certificate PDF or public warranty page
- A customer reschedule link
- Auto-sending the existing invoice email
- Changing quote email, invite email, or sign-in mail
- Push notifications
- Production sends, production migrations, real customer data

---

## 12. Build slices

Paste each slice as its own issue. One issue, one owner. Suggested
builder: Claude. QA owner: Grok. QA reads mail only in the dev test inbox
or as a QA Sandbox skip/redirect. Each slice is one pull request into
`dev`. Do not start a slice whose `needs:andrew` items are still open.

Order is the order below. Slice 2 can land before Andrew answers the
automatic-send questions, because it only extends the email a person
already chooses to send.

### Slice 1 — Settings, log, and send gate

**What:** Add the settings in §5, the `customer_notifications` table in
§9 (migration shown in the PR first), and one server helper that decides
skip / hold / send for a company and a message type. No customer email
content yet. Settings UI for the switches, quiet hours, timezone, and
review URL.

**Acceptance criteria:**

- [ ] Owner/admin can turn each automatic type on or off, set quiet hours, timezone, and review URL. A tech cannot.
- [ ] Missing settings mean automatic types are off, quiet hours 21:00–08:00, timezone `America/Chicago`, blank review URL.
- [ ] Helper returns skip for QA Sandbox with no redirect, and never calls Resend in that case.
- [ ] With `EMAIL_REDIRECT_TO` set, the helper's send path uses `sendEmail` and does not address the customer.
- [ ] Migration is applied to the dev project only, and the PR body shows the SQL before it ran.
- [ ] Unit tests cover defaults, quiet-hours hold, and the QA skip. `npm run test:unit` and `npx nuxi typecheck` pass.

### Slice 2 — Job booked email includes the tech

**What:** Extend `POST /api/jobs/confirm` and its text/HTML so a non-empty
`assigneeName` appears as Technician. Keep the current trigger, checkbox,
skip rules, and QA behavior.

**Acceptance criteria:**

- [ ] Confirmation with an assignee includes that name. Unassigned jobs look as they do today, with no Technician row.
- [ ] Still skipped when the customer has no email. Still redirected or skipped for the QA Sandbox.
- [ ] No second booking email and no automatic send on save.
- [ ] Existing confirmation tests updated. Outbox e2e covers the tech row.

### Slice 3 — Day-before reminder and cron

**What:** Cron handler, `CRON_SECRET` check, day-before content in §4.2,
idempotent send, rate cap in §7. QA trigger for the Sandbox company only.
Depends on slice 1. Hourly schedule only after the Vercel plan is confirmed.

**Acceptance criteria:**

- [ ] A Sandbox job dated tomorrow gets one reminder when the type is on and the run is outside quiet hours. A second run sends nothing.
- [ ] Type off, cancelled, no email, imported history, or appointment today: no reminder.
- [ ] Request without the cron secret gets 401. Preview does not rely on Vercel invoking the cron.
- [ ] QA trigger refuses a company that is not `qa_sandbox`.
- [ ] Reminder body has date, window, address, tech when set, and the company phone. No reschedule link. No prices.
- [ ] Unit tests freeze "now" and the timezone. No real Resend call.

### Slice 4 — Job finished email

**What:** On first completion, send §4.3. Warranty button uses the
existing portal link. Pay button uses the existing pay link and the same
Pay rules as the invoice email. Depends on slice 1.

**Acceptance criteria:**

- [ ] Completing a Sandbox job with the type on sends one job-finished email. Completing it again does not send another.
- [ ] Body lists work and item names, no per-line prices, no supplier names.
- [ ] When an invoice and pay link exist and Pay is allowed, the mail has a Pay button to `/pay/<token>`. When the job is completed with no invoice, the mail sends without Pay now.
- [ ] When a warranty record and `customerId` exist, the mail links to `/c/<token>`. Otherwise the warranty button is omitted.
- [ ] Tech marking a job complete still results in a server send; the tech client does not get invoice totals back.
- [ ] QA Sandbox redirect/skip rules hold. Imported history sends nothing.

### Slice 5 — Review request email

**What:** Same-day review request in §4.4, every finished customer with an
email, direct `reviewUrl`, no gating, no incentive. Depends on slices 1
and 4. Wording waits on Andrew (§10 item 5).

**Acceptance criteria:**

- [ ] Every Sandbox job that finishes with the type on and a review URL set sends one review request, including jobs that also got a job-finished email.
- [ ] Blank review URL skips and records `no-review-link`. The mail never contains a hard-coded TrueSafe URL for a company that did not save one.
- [ ] Copy has no star filter, no "if you were happy", and no discount or gift.
- [ ] Quiet hours hold the send until morning. Cancelled and imported jobs send nothing.
- [ ] Second completion save does not send a second request.

### Slice 6 — Job page status (optional, after 3–5)

**What:** On the job page, office-only lines for reminder, job finished,
and review request: sent, redirected, skipped, or held, with the time.
Same idea as the existing confirmation line.

**Acceptance criteria:**

- [ ] Owner/admin sees the latest outcome for each type. A tech does not see customer email addresses.
- [ ] A QA redirect reads as redirected, not as emailed to the customer.

---

## 13. Test plan for every build slice

- `npm run test:unit` and `npx nuxi typecheck`.
- Playwright uses the outbox. Assert subject and body. Assert the customer
  address is not the redirect inbox when testing redirect, and that a
  Sandbox skip writes no outbox mail to the customer.
- Manual QA only in the QA Sandbox, synthetic customers, dev test inbox.
- No production migration, no production cron check that sends, no real
  customer inbox.
