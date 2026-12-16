# Environments

| | Production | Preview + Development (local) |
|---|---|---|
| Supabase | `jsmzrhfyskidhjndpmzv` (real data) | `quote-master-dev` |
| Stripe | test keys now, live keys at go-live | test keys only |
| Resend | production key, real recipients | dev key + `EMAIL_REDIRECT_TO` (all mail goes to one test inbox) |
| Google Maps | shared key | shared key |
| Dictation (OpenAI) | `OPENAI_API_KEY`, server only | `OPENAI_API_KEY`, server only |
| QA login | on, own passphrase, only the company in `QA_LOGIN_ORG_ID` | on, own passphrase, QA Sandbox company |
| Dev quick login | off — `/dev-login` returns 404 | `/dev-login`, and only when its env vars are set ([docs/DEV-QUICK-LOGIN.md](docs/DEV-QUICK-LOGIN.md)) |

## QA sandbox

Production `/qa-login` requires `QA_LOGIN_ORG_ID`. That is the one QA company's id. The company must already be `qa_sandbox`, and the QA account's only membership must be an active owner there. If `QA_LOGIN_ORG_ID` is missing, production `/qa-login` returns 403.

A `qa_sandbox` company does not email the customer. When `EMAIL_REDIRECT_TO` is set, the message goes there and the history records redirected. When it is not set, the send is skipped and the history records skipped, not emailed or notified. The flag comes from the company row the server already loaded.

A `qa_sandbox` company cannot start a card checkout when the Stripe secret key is a live key (`sk_live` or `rk_live`). Test keys are allowed. The server reads the company from the database.

## Dictation

`POST /api/transcribe` sends the recorded audio to OpenAI. Env vars (server only, never `NUXT_PUBLIC_*`, never in the repo or chat):
- `OPENAI_API_KEY` set in Vercel (Preview and Production). Without it the endpoint returns 503 "Dictation isn’t configured" and the Dictate button shows that message.
- `TRANSCRIBE_MODEL` optional. Default `gpt-4o-transcribe`; `whisper-1` is the documented alternative.
- Audio and transcripts are not stored or logged. Rate limit: 20 recordings per user (60 per company) per 10 minutes, in `transcribe_usage` (migration `20261213150000_transcribe_rate_limit.sql`).

## Draft templates

`POST /api/template-drafts` reads the signed-in company's imported price book and asks OpenAI for draft quote templates. The same `OPENAI_API_KEY` as dictation. Optional `TEMPLATE_DRAFTS_OPENAI_KEY` overrides it for this route only. Optional `TEMPLATE_DRAFT_MODEL` (default `gpt-4o-mini`). Optional `TEMPLATE_DRAFTS_API_BASE` (default `https://api.openai.com`) is how the e2e suite points at a fake. None of these are `NUXT_PUBLIC_*`.

Drafts are not live templates. Prices are copied from the company's price book. No model call when that company has no imported items. Per company: 8 drafts a day, and an internal monthly spend estimate that stops at 500 cents (the same included amount as the transcription cap, without billing anyone). Usage rows store who, when, and that estimate. Not a customer price.

## Rules
- Schema changes: `npm run db:push:dev`, test on Preview/local, then `npm run db:push:prod` (asks before applying). Both build a **direct** connection from `POSTGRES_HOST` and refuse to run unless it matches the project ref.
- `db:*` build a direct connection from `POSTGRES_HOST` and ignore `POSTGRES_URL_NON_POOLING`. That's deliberate: a shell-level `POSTGRES_URL_NON_POOLING` overrides `--env-file`, and an old exported value once sent a dev push to production. Don't `export` database URLs in a terminal you also use for migrations.
- `.env` is always **Development** (`npm run env:pull`). Production values only ever live in `.env.production.local` (`npm run env:pull:prod`), used for `db:push:prod` and nothing else.
- e2e tests refuse to run against production.
- Secrets only in Vercel / Supabase / Stripe dashboards and git-ignored `.env*` files.

## Local setup (Mac)
```sh
nvm install 24 && nvm use          # app needs Node 22+; .nvmrc says 24
npx vercel link                     # once: pick the quote-master project
npm run env:pull                    # writes .env with Development values
npm install
npm run dev                         # http://localhost:3000
```
Card payments locally (Stripe CLI):
```sh
brew install stripe/stripe-cli/stripe && stripe login   # once, test mode
stripe listen --forward-to localhost:3000/api/stripe/webhook
# copy the whsec_... it prints, then in another terminal:
STRIPE_WEBHOOK_SECRET=whsec_... npm run dev
```
Stripe Connect (each company takes card payments into its own Stripe account, Standard accounts, direct charges):
- Env var `STRIPE_CONNECT_WEBHOOK_SECRET` (`whsec_...`) from the **Connect** webhook endpoint. Vercel Preview/dev first, Production at release. Never in chat or the repo.
- Stripe Dashboard: enable Connect on the platform account (test mode first), then add a webhook endpoint with **Events on Connected accounts** pointing at `/api/stripe/connect/webhook` (e.g. `https://dev.squatchflow.com/api/stripe/connect/webhook`) for these three events: `account.updated`, `account.application.deauthorized`, `checkout.session.completed`.
- `/api/stripe/webhook` stays the platform-account endpoint (`STRIPE_WEBHOOK_SECRET`): only the legacy company (`stripe_use_platform_account`) is recorded there.
- Local testing: `stripe listen --forward-connect-to localhost:3000/api/stripe/connect/webhook`, then `STRIPE_CONNECT_WEBHOOK_SECRET=whsec_... npm run dev`.

New dev database (once): `npm run db:push:dev && npm run qa:setup`.
