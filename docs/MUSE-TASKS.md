# Tasks for Muse: round 2

Account and dashboard work, plus a price check with Andrew. Code is handled in
this repo separately.

## Rules (same as last time)

- **Don't change app code**, add packages, edit the database by hand, or push commits.
- **Never put a key, secret or password in the repo, a commit, an issue, or chat.** Keys go only into the dashboard fields named below.
- **Anything that costs money needs Andrew's OK first.** None of the tasks below should, except 10DLC registration fees (about $46 one-time, plus a few dollars a month).
- **Report back** (none of this is secret): which tasks are done, anything that failed and why, and the filled-in price table from task 6.

---

## 1. Custom address: `quotes.truesafegaragedoors.com`

Do this before any tech starts using the app. Each web address keeps its own
saved data on a device, so moving later means re-signing in everywhere.

| Step | Done |
|---|---|
| Vercel → **quote-master** → Settings → **Domains** → Add `quotes.truesafegaragedoors.com`. | ☐ |
| Vercel shows one DNS record (a CNAME). Add it where truesafegaragedoors.com's DNS is managed (the same place the Resend records went). Wait until Vercel shows **Valid Configuration**. | ☐ |
| Supabase → **Authentication** → **URL Configuration** → **Site URL**: change to `https://quotes.truesafegaragedoors.com`. | ☐ |
| Same page → **Redirect URLs**: add `https://quotes.truesafegaragedoors.com/**`. Keep the existing `quote-master-sandy.vercel.app` and localhost entries. | ☐ |
| Google Cloud → project **TrueSafe Quotes** → Google Auth Platform → **Branding** → Authorized domains: make sure `truesafegaragedoors.com` is listed. The redirect URI (the `supabase.co/auth/v1/callback` one) does **not** change. | ☐ |
| Test: open `https://quotes.truesafegaragedoors.com` and sign in with an email code. | ☐ |
| Tell Andrew: on his iPhone and iPad, open the new address in Safari, sign in, **Add to Home Screen**, and delete the old home-screen icon. His data is in the cloud, so nothing is lost. | ☐ |

## 2. Two-factor sign-in on every account that controls the app

Andrew's phone is needed for these, so do them together with him.

| Account | Where | Done |
|---|---|---|
| Vercel | Account Settings → Authentication → Two-Factor | ☐ |
| Supabase | Account → Security → Multi-factor authentication. (If Supabase is only reached through Vercel's login, Vercel 2FA covers it; note which.) | ☐ |
| GitHub (`andrewwhite7`) | Settings → Password and authentication | ☐ |
| Google account that owns the Google Cloud project | myaccount.google.com → Security → 2-Step Verification | ☐ |
| Resend | Settings → Account security | ☐ |
| Wherever truesafegaragedoors.com DNS is managed | That provider's security settings | ☐ |

## 3. Resend API key for sending quotes by email

The existing Resend key only lives inside Supabase (for sign-in codes). The app
needs its own key to email quotes and signed PDFs.

| Step | Done |
|---|---|
| Resend → **API Keys** → Create. Name `quote-master`. Permission **Sending access**. Domain: **truesafegaragedoors.com** only. | ☐ |
| Vercel → **quote-master** → Settings → **Environment Variables** → add `RESEND_API_KEY` = the key. Environments: **Production, Preview, Development**. | ☐ |
| Close the Resend tab. Don't save the key anywhere else. | ☐ |

## 4. Texting registration (A2P 10DLC): gather what's needed

Texting customers ("On my way", quote links, review requests) can't work until
US carriers approve the business. Approval takes up to about a week, and longer
if rejected. **Don't submit yet**: the website needs a privacy policy with an
SMS section first, and Claude is writing it. Gather this now:

| Item | Done |
|---|---|
| Legal business name, exactly as on IRS/state records | ☐ |
| EIN (tax ID). With an EIN it must be a **Standard** brand, not Sole Proprietor. | ☐ |
| Business type (LLC / sole prop / corp) and state of registration | ☐ |
| Business address as registered (it won't be shown publicly) | ☐ |
| Business email and phone (469-238-1831) | ☐ |
| Website: `https://www.truesafegaragedoors.com` | ☐ |
| Ask Andrew: **Twilio** account? (Recommended provider.) If yes, create it under the business email; don't start the A2P registration yet. | ☐ |

Report back when gathered. The privacy page goes up next, then the registration.

## 5. Stripe account (prep for payments, next stage)

| Step | Done |
|---|---|
| Ask Andrew: does he already have Stripe? HousecallPro payments usually run through HCP's own processor, not a Stripe account he controls. | ☐ |
| If not: create one at stripe.com under the business email, with the business bank account for payouts. Finish identity verification. **Don't create API keys yet.** | ☐ |

## 6. Confirm current prices with Andrew

Andrew's two price files disagree, and the app follows one of them. Go through
this table with him and fill in the **Correct price** column. Where the app
already matches, write "app is right".

Sources:
- **Build sheet** = `pricebook/ESTIMATE-TEMPLATES-BUILD-SHEET.md` (the app was built from this)
- **HCP import** = `pricebook/hcp-services-import.csv`
- **In the app now** = the live pricebook today (Pricebook tab)

### Springs

| Item | In the app now | Build sheet | HCP import | Correct price | Correct warranty |
|---|---|---|---|---|---|
| Package 1 - Repair | $650 · 1-year parts & labor | $650 | $650 · 1-year | | Andrew set **2-year** on his iPad before cloud saving existed; the cloud still says 1-year. Which? |
| Package 2 - Protect | **$895** · 5-year spring | $895 | **$995** · 5-year | | |
| Package 3 - TrueSafe Lifetime | **$1,395** · Lifetime spring | $1,395 | **$1,450** · Lifetime | | |
| Heavy door upcharge T3 / T4 / T5 | $95 / $175 / $265 | — | $95 / $175 / $265 | | |

Also confirm the **Protect** and **Lifetime** "itemized value … you save" numbers in
the HCP import ($1,197 / save $202; $1,995 / save $545). They were worked out
against $995 and $1,450, so they're wrong if $895 / $1,395 are right. The app
doesn't show them; it's only needed if they're used elsewhere.

### Openers: two different line-ups

| In the app now (build sheet) | Price | HCP import | Price |
|---|---|---|---|
| Good · Chamberlain | $1,000 | OPENER 1 - GOOD (Chain Drive) | $675 |
| Better · LiftMaster Belt Drive | $1,250 | OPENER 2 - BETTER (Belt + Battery + WiFi) | $1,095 |
| Premium · LiftMaster Heavy Duty (Battery + WiFi) | $1,849 | OPENER - HEAVY DUTY (Wood / Oversize) | $1,395 |
| Best · Wall Mount Jackshaft (Battery + WiFi) | $2,295 | OPENER 3 - BEST (Wall Mount Jackshaft) | $1,595 |

Ask Andrew: **which line-up does he sell today**, and what are the four (or three)
prices? Also the **warranty** for each opener option; the app has none set for
openers. (The HCP import lists 1-year / 3-year / 5-year labor plus manufacturer
warranty.)

### Doors (build sheet only)

| Option | In the app now | Correct price |
|---|---|---|
| 16x7 Non-Insulated Steel (door $2,110 + install $700 + haul-away $300) | $3,110 | |
| 16x7 Vinyl-Back Insulated ($2,975 + $700 + $300) | $3,975 | |
| 16x7 Steel-Back Insulated ($3,185 + $700 + $300) | $4,185 | |

Open questions from the build sheet, for Andrew:
- **Steel-back vs vinyl-back are only $210 apart**, because the same supplier cost range was used for both. What's the real steel-back cost? If it's $1,600+, steel-back should be nearer $4,600.
- **Chamberlain opener cost** ($200 pre-tax) was an estimate. What's the real cost? It sets the margin on the entry opener.
- **Warranty** for each door option. The app has none set.

### Costs that look wrong

| Item | Cost in app | Note | Correct cost |
|---|---|---|---|
| Spring packages | $99 / $191 / $301 | HCP import says $132 / $274 / $508 | |
| Nylon Rollers - Set of 10 (HCP materials) | — | Build sheet: real landed cost is **$15.59**, HCP has $45 | |
| Nylon Roller Precision (Each) (HCP materials) | — | Build sheet: real is **$1.56**, HCP has $6 | |

### Report back

Paste the filled-in tables. Claude will update the app's pricebook to match, and
ask Andrew once whether to push the changes into existing draft quotes.
