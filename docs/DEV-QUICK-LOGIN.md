# Dev quick login

On the dev site (`https://dev.squatchflow.com`) and on Vercel Preview and Development deployments, `/dev-login` signs an allowlisted owner in with a passphrase. No email code is sent. The session is a normal Supabase session, finished on `/confirm` the same way QA sign-in is.

Production (`app.squatchflow.com`, `VERCEL_ENV=production`, Supabase project `jsmzrhfyskidhjndpmzv`) does not have this page. The server returns **404**. A missing variable is also **404**.

## Vercel — Preview and Development only

In the Vercel project → Settings → Environment Variables, add these for **Preview** and **Development**. Do not add them for Production.

| Variable | Value |
|---|---|
| `DEV_QUICK_LOGIN_ENABLED` | `true` |
| `DEV_QUICK_LOGIN_PASSPHRASE` | `<24+ character secret>` |
| `DEV_QUICK_LOGIN_EMAILS` | `owner@example.com` |

`DEV_QUICK_LOGIN_EMAILS` is a comma-separated allowlist. Use the person’s real address; `owner@example.com` is a placeholder. An **active owner or admin** on that list can sign in. The membership is found by a case-insensitive exact match on `members.email`. The sign-in token is minted only for that row’s auth user (`getUserById`), using that user’s own email. If the address has several memberships, an owner row qualifies before an admin row. A wrong passphrase, an email that is not on the list, and an email that is not an active owner or admin all get the same “Sign-in failed.” response. The specific reason is written to the server log only.

`DEV_QUICK_LOGIN_PASSPHRASE` is server-only. Shorter than 24 characters is treated as missing, and the page stays 404. The placeholder above is not a passphrase — pick a random string and do not commit it.

Saving the variables does not change a deployment that is already live. Redeploy Preview (and Development) after they are saved. Until that deploy, `/dev-login` stays 404.

These are already set per environment by the Supabase integration. Preview and Development must point at the **dev** project, not production:

| Variable | Required |
|---|---|
| `VERCEL_ENV` | Set by Vercel (`preview` or `development`). Do not set this yourself in Vercel. |
| `SUPABASE_URL` | Dev project URL, `https://<dev-ref>.supabase.co`. Must not contain `jsmzrhfyskidhjndpmzv`. |
| `SUPABASE_SECRET_KEY` | Dev project secret key. Used to mint the one-time sign-in token. |

The page also stays 404 if `SUPABASE_PROJECT_REF`, `POSTGRES_URL`, `POSTGRES_URL_NON_POOLING`, `POSTGRES_PRISMA_URL`, `DATABASE_URL`, or the `ref` inside `SUPABASE_SECRET_KEY`, `NUXT_SUPABASE_SECRET_KEY`, or `NUXT_SUPABASE_SERVICE_KEY` is the production project.

The sign-in uses the Supabase URL the server actually connects with (`useRuntimeConfig().public.supabase.url`), which can be baked in at build time and can differ from `process.env.SUPABASE_URL`. If that URL is missing or contains `jsmzrhfyskidhjndpmzv`, the page is 404. A newer `sb_secret_…` key is not a JWT, so it has no project ref to check — the resolved URL is what refuses production.

## Supabase — dev project only

No migration and no new Supabase setting. The owner already has to exist on the **dev** project (an active `owner` row). Do not enable this on the production project.

## Local

`npm run env:pull` writes Development values to `.env`. Vercel does not put `VERCEL_ENV` in that file. To open the page locally, add this to `.env` only (never `.env.production.local`):

```sh
VERCEL_ENV=development
```

The three `DEV_QUICK_LOGIN_*` variables come along on the next `npm run env:pull` after they are saved for the Development environment.
