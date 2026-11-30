# Backend setup checklist

One-time setup of accounts and settings for Quote Master's database, login and
email. Code, database tables and security rules are handled in this repo; this
list is only the parts that need someone signed in to the accounts.

## If you are an assistant or agent doing this setup

- **Scope:** steps 1–5 below, in the Vercel, Supabase, Resend, Google Cloud and DNS dashboards. Nothing else.
- **Do not change app code**, add packages, create database tables, or push commits. The tables and security rules are created from code in this repo afterwards; creating them by hand would conflict.
- **Do not put any key, secret or password in the repo, a commit, an issue, or chat.** Keys go only into the dashboard fields named below, or connect automatically.
- **Skip step 6.** It has to run on Andrew's Mac, where development happens.
- **Pricing decisions** (Vercel Pro, Supabase Pro) need Andrew's OK before you upgrade.
- **When finished, report back** (none of this is secret):
  - which steps are done, and any that failed and why
  - the production address of the app
  - the Supabase project ref (the `xxxx` in `https://xxxx.supabase.co`) and its region
  - whether Resend shows the domain as Verified

**Never paste keys or passwords into chat, email or this repo.** Everything below
either connects automatically or goes straight into a dashboard field.

Stack: **Supabase** (Postgres database, login, file storage) connected through the
**Vercel Marketplace**, **Resend** for sending email, **Google Cloud** for
"Continue with Google".

Mark each step done in the right column when finished.

---

## 1. Vercel plan

| Step | Done |
|---|---|
| Vercel → team settings → Billing: move the team from **Hobby** to **Pro**. Hobby is for non-commercial use only; this app and truesafegaragedoors.com are business use. | ☐ |

## 2. Create the database (Supabase via Vercel)

| Step | Done |
|---|---|
| Vercel → **quote-master** project → **Storage** tab → **Create Database** → **Supabase**. | ☐ |
| Plan: **Pro** ($25/mo). The free plan pauses the database after a week without use, which would take the app offline. | ☐ |
| Region: **East US (North Virginia)**. Vercel's functions run in Washington, D.C. by default; same region keeps the app fast. | ☐ |
| Connect it to the **quote-master** project, all environments (Production, Preview, Development). Vercel adds the keys to the project automatically. | ☐ |

## 3. Email sending (Resend)

Supabase's built-in email only sends to your own team and only 2 emails an hour,
so login codes would not reach techs. This step is required.

| Step | Done |
|---|---|
| Create an account at resend.com. | ☐ |
| Resend → **Domains** → Add `truesafegaragedoors.com`. It shows DNS records (SPF, DKIM). | ☐ |
| Add those DNS records wherever truesafegaragedoors.com is managed (GoDaddy / Cloudflare / Google Domains / Vercel). Wait until Resend shows **Verified**. | ☐ |
| Resend → **API Keys** → Create key, permission **Sending access**. Keep the tab open for the next step. | ☐ |
| Supabase dashboard (open from Vercel → Storage → the Supabase database → **Open in Supabase**) → **Authentication** → **Emails** → **SMTP Settings** → Enable custom SMTP: | ☐ |
| &nbsp;&nbsp;Host `smtp.resend.com` · Port `465` · Username `resend` · Password = the Resend API key | ☐ |
| &nbsp;&nbsp;Sender email `quotes@truesafegaragedoors.com` · Sender name `TrueSafe Garage Door Repair` | ☐ |
| Supabase → **Authentication** → **Rate Limits** → emails per hour: **100**. | ☐ |

## 4. Login settings (Supabase)

| Step | Done |
|---|---|
| Supabase → **Authentication** → **URL Configuration** → Site URL: the app's production address (e.g. `https://quotes.truesafegaragedoors.com` or the `.vercel.app` address). | ☐ |
| Same page → Redirect URLs, add: `https://<production address>/**` and `http://localhost:3000/**` | ☐ |
| Supabase → **Authentication** → **Sign In / Providers** → **Email**: enabled. **Confirm email** on. | ☐ |
| Same page → turn **off** "Allow new users to sign up". Techs join by invite only. | ☐ |
| Supabase → **Authentication** → **Emails** → **Templates** → **Magic Link**: replace the body with the template below, so the email contains a 6-digit code. (On iPhone home-screen apps, a code keeps the user inside the app; a link opens Safari instead.) | ☐ |

Magic Link template:

```html
<h2>Your TrueSafe sign-in code</h2>
<p>Enter this code in the app:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px">{{ .Token }}</p>
<p>It expires in 1 hour. If you didn't ask for it, ignore this email.</p>
```

## 5. "Continue with Google" (Google Cloud)

| Step | Done |
|---|---|
| console.cloud.google.com → create project **TrueSafe Quotes**. | ☐ |
| **APIs & Services** → **OAuth consent screen** (Google Auth Platform → Branding): User type **External**; app name `TrueSafe Quotes`; support email; authorized domain `truesafegaragedoors.com` (and `supabase.co`). Publish the app (status **In production**). | ☐ |
| **Clients** (Credentials) → **Create OAuth client** → type **Web application**. | ☐ |
| Authorized redirect URI: `https://<project-ref>.supabase.co/auth/v1/callback` (the exact URL is shown in Supabase → Authentication → Providers → Google). | ☐ |
| Copy the **Client ID** and **Client secret** straight into Supabase → **Authentication** → **Providers** → **Google** → enable → paste → Save. | ☐ |

## 6. Give the developer access

| Step | Done |
|---|---|
| In a terminal, in the `quote-master` folder: `npx vercel login`, then `npx vercel link` (pick the quote-master project). This lets the database keys be pulled locally and the database tables be created from code, without copying keys by hand. | ☐ |

---

## Later (not needed for stage 1)

- **Stripe** (payments): create the account at stripe.com with the business bank account. Keys connect the same way when we get there.
- **Twilio** (texting customers): US carriers require business-text registration (A2P 10DLC), which takes days to weeks. Start it early if texting quotes matters.
- **Custom address**: Vercel → quote-master → Settings → Domains → add `quotes.truesafegaragedoors.com`. Do this before techs start using the app, because each address keeps its own saved data on the device.
