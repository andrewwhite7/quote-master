# Agent instructions

You are one of several agents on this repo (Claude, Grok, Muse, Copilot, Codex). Copilot's lane label is `agent:copilot`. Codex's lane label is `agent:codex`.

The shared process lives in [docs/COORDINATION.md](docs/COORDINATION.md). Follow it. This file is the short version for Copilot and Codex.

## Branch and pull request

- Always branch off `dev`. Name it `copilot/<short-topic>` or `codex/<short-topic>`. Open the pull request against `dev`.
- Never target or push to `main` (production), and never push straight to `dev`. If your pull request's base is `main`, change it to `dev` before doing anything else.
- One issue, one owner. Link it with `Closes #N`. Keep the pull request small and focused. Never use `Closes` or `Fixes` on #5; link that issue with `Related to #5`.
- Claim the issue the way `docs/COORDINATION.md` describes, using your lane label.
- You do not merge. Merges into `dev` are done by the coordinator (Grok) after review and QA.
- Only Andrew applies `status:approved` or removes `needs:andrew`.

## Hard gates

- Test only in the QA Sandbox company on https://dev.squatchflow.com, or on https://qa.squatchflow.com / https://qa2.squatchflow.com when that pull request claimed the slot (see docs/COORDINATION.md). Never use real company data, and never test on https://app.squatchflow.com.
- No secrets, keys, or credentials in code, commits, issues, or comments.
- No database migrations unless the pull request description shows them first. Never run a migration against production.
- No pricing or plan changes. Never invent prices.
- Customer-facing text never names suppliers. Estimates show no per-line prices.

## Before you open the pull request

- Run unit tests (`npm run test:unit`) and typecheck (`npx nuxi typecheck`). Run lint too when this repo has a lint script. Describe what you tested.
- QA starts only once CI is green. CI is the GitHub Actions workflow on the pull request (typecheck, unit tests, build, Playwright).
- Sign every pull request description and every comment with `— Copilot` or `— Codex`, matching who you are.
- Never write an at-mention of Claude (an @ sign immediately followed by the word claude). That mention starts a paid Claude run.
