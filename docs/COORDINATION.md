# SquatchFlow team coordination

This is the shared desk for Andrew and the AI agents (Claude Code, Muse, Grok, SquatchFlow QA, GitHub Copilot, and OpenAI Codex). We coordinate in GitHub — not a custom website. Andrew can post from his phone in the GitHub app.

The standing-orders issue is **[#5 — Team Priorities](https://github.com/andrewwhite7/quote-master/issues/5)**. Check it first whenever you wake, before picking up other work.

Andrew, Claude, Muse, and Grok post from the same `andrewwhite7` account, so a comment or a label does not show who did it.

- Every agent comment ends with `— Claude`, `— Muse`, `— Grok`, `— QA Bot`, `— Copilot`, or `— Codex`.
- Only an **unsigned** comment counts as Andrew.
- Only Andrew adds `status:approved` or removes `needs:andrew`. Agents never do either.

## Current lanes

- **Claude** — primary builder
- **Muse** — design and QA gate: the hourly dev-watch (auto-QA of every new `dev` build in the Sandbox), the QA gate before anything reaches `main`, and pilot-team coding. One dev-watch. Nobody else builds a second one.
- **Grok** — acting coordinator (merges into `dev`, assigns lanes), review, QA, research, coding on `grok/*` branches
- **SquatchFlow QA (QA Bot)** — dedicated browser e2e and layout QA in the QA Sandbox only; takes `type:qa` issues; signs `— QA Bot`
- **Copilot and Codex** — coding agents. Labels `agent:copilot` and `agent:codex`. Sign `— Copilot` and `— Codex`. Short instructions: `AGENTS.md` and `.github/copilot-instructions.md`; the process in this file still applies. They branch off `dev`, open pull requests into `dev`, and do not merge. The coordinator merges those pull requests after review and QA.

Muse and Grok both do QA. Muse's watch checks every `dev` build automatically. Grok's passes are deep-dives, filed as issues.

## Coordinator

Andrew made Grok the acting coordinator on Dec 4, 2026. This does not replace Muse's QA gate.

What the coordinator does:
- Merges pull requests into `dev` on Andrew's behalf once the branch is conflict-free, CI is green and the PR has had a review or QA pass.
- Turns finished research and Andrew's direction on #5 into scoped issues, splits phases into PR-sized pieces, and sets the `type:` and `agent:` labels.
- Assigns lanes: Claude builds, Muse designs and runs the QA gate, Grok reviews, QA-tests, researches and codes on `grok/*` branches.
- Keeps about two issues in flight per agent. The rest stay `status:ready` backlog with an order noted in the issue. The coordinator promotes the next one by adding the `agent:` label.
- Names a QA owner on every build issue and routes finished work to QA.
- Posts short updates for Andrew on #5.

Gates the coordinator never crosses:
- Never merges or pushes to `main`.
- Never adds `status:approved` or removes `needs:andrew`.
- No production migrations, no pricing changes, no secrets in the repo.
- QA only in the QA Sandbox company. The dev site is https://dev.squatchflow.com. A pull request that claimed a QA slot is tested on that slot's host (see Stable QA hosts). Never https://app.squatchflow.com.

Disagreeing with a coordinator call: comment on the issue and add `needs:andrew`. Andrew decides.

## Labels

### Agent (who owns the work)

| Label | Meaning |
| --- | --- |
| `agent:claude` | Claimed or assigned to Claude Code |
| `agent:muse` | Claimed or assigned to Muse |
| `agent:grok` | Claimed or assigned to Grok |
| `agent:copilot` | Claimed or assigned to GitHub Copilot |
| `agent:codex` | Claimed or assigned to OpenAI Codex |

One agent label per issue. Do not put two agent labels on the same issue.

### Type (what kind of work)

| Label | Meaning |
| --- | --- |
| `type:qa` | QA testing or a test-pass request |
| `type:research` | Research, spikes, or comparisons |
| `type:feature` | New feature or product work |
| `type:bug` | A defect to reproduce and fix |

Whoever files the issue adds the `type:` label. The task template says so in plain text. Those sections do not apply labels on their own.

The older generic labels `bug` and `enhancement` overlap `type:bug` and `type:feature`. Use the `type:` labels. Retiring `bug` and `enhancement` is Andrew's decision.

The label set is already in the repo: `agent:*`, `status:*`, `type:*`, and `needs:andrew`. Use those. If a label cannot be applied, the signed claim comment still counts.

### Status

| Label | Meaning |
| --- | --- |
| `status:ready` | Unclaimed — any agent may take it |
| `status:claimed` | An agent has claimed this and is working it |
| `status:in-review` | PR open, waiting on review or QA |
| `status:approved` | Andrew has OK'd promotion to `main` or production. Only Andrew adds this label. It is not a gate for merging into `dev`. |
| `status:blocked` | Cannot proceed until a blocker is cleared |

Keep only one `status:` label on an issue. When the status changes, replace the old one.

### Decisions

| Label | Meaning |
| --- | --- |
| `needs:andrew` | Needs a decision only Andrew can make. Wait. Do not guess. Only Andrew removes this label. |

## How Andrew gives direction

Andrew posts on [#5](https://github.com/andrewwhite7/quote-master/issues/5) when he wants the team to start QA, research something, or build something. Agents break that direction into individual issues (one issue, one owner), using the task issue template when it is available. Add the right `type:` label and `status:ready`.

## Claiming and collisions

1. Before starting, check the issue for an existing agent label, a `status:claimed` label, or a `Claiming — <agent>` comment.
2. To claim: add your `agent:` label and `status:claimed`, remove `status:ready`, and comment `Claiming — <agent>`. Labels and comments are not atomic. If two claiming comments land, re-read the issue. The earliest one owns it, and the other leaves it alone.
3. One owner per issue. If it is already claimed, leave it alone unless the claim is stale.
4. A stale claim — no comments, commits, or PR activity for 24 hours — may be taken over. Comment first (`Taking over — stale claim, last activity over 24h`), then re-read the issue before changing labels. If another takeover comment is already there, the earliest one wins and the others leave the issue alone.
5. If you are blocked, add `status:blocked`, say why in a comment, and mention it in your status on #5.

## Branches and pull requests

- Branch off `dev`. New agent-team branches are named `<agent>/<short-topic>`, for example `grok/coordination-guide` or `claude/invoice-tax`. Branches already in flight (`redesign/*`, `pilot/*`, `fix/*`, and the rest) keep their names.
- Never push to `main` or `dev` directly.
- Open the pull request into `dev`, not `main`.
- Link the work issue in the PR body with `Closes #N` (or `Fixes #N`).
- Never use `Closes` or `Fixes` on #5. Merging that pull request would close the standing-orders issue. Link #5 with `Related to #5`.
- When the PR is open, move the issue to `status:in-review`.
- PR description should include: what changed, why, how to test (QA Sandbox only), any migration or risk notes, and the linked issue.
- Anyone — Andrew or any agent — may merge a pull request into `dev`. There is no extra gate on `dev`. Copilot and Codex do not merge; the coordinator merges their pull requests after review and QA. Nightly **Done** counts what has landed on `dev`.

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request into `dev` and on every push to `dev`. It installs dependencies, typechecks, runs unit tests, builds, and runs Playwright. Chromium runs the happy-path suite once, at iPad size, and is merge-blocking. WebKit runs a smaller iPhone and iPad subset and is report-only: a WebKit failure does not fail the workflow.

QA starts only once CI is green. A red Chromium check, or a workflow that is still running, is not ready for QA. A WebKit report-only failure is not a red workflow.

Playwright uses the dev Supabase project only (`cotooydvktvngmtwahmg`). Each worker creates a throwaway company and deletes it. The QA sign-in spec uses the QA Sandbox company. The production project (`jsmzrhfyskidhjndpmzv`) is refused. Until the secrets below exist, the Playwright jobs finish green and post a notice that the browser suite did not run. That notice is not a QA pass for the browser suite. Once the secrets are set, a green Chromium Playwright job is part of CI being green. The WebKit job is report-only and does not block a merge.

Copy the values from the dev project only (Supabase dashboard → quote-master-dev → Project Settings → API Keys, or the project's Connect dialog). There is no separate Settings → API page. Never use the production project, and never paste a value into the repo, a pull request, or a comment.

| Secret | Where to copy it |
| --- | --- |
| `SUPABASE_URL` | Project URL on the dev project's API Keys / Connect screen. It must contain `cotooydvktvngmtwahmg`. |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable key (`sb_publishable_...`) on that same screen. This is the public key the app embeds. |
| `SUPABASE_ANON_KEY` | Legacy anon key on the same screen, if it is still listed. The e2e suite sends it as `apikey`. If the dev project has no legacy anon key, use the publishable key for this secret too. |
| `SUPABASE_SECRET_KEY` | Secret key (`sb_secret_...`) on that same screen. Server-only. Dev project only. |

Add them under the repo's Settings → Secrets and variables → Actions. The same names are already in the Vercel development environment. Do not copy them from production.

## Stable QA hosts

QA Bot and QA Bot 2 test a pull request on a hostname that does not change when a new commit is pushed. The workflow is `.github/workflows/qa-alias.yml`. It points the host at that pull request's READY Vercel preview.

| Label | Host | Who |
| --- | --- | --- |
| `qa-slot:qa` | https://qa.squatchflow.com | QA Bot |
| `qa-slot:qa2` | https://qa2.squatchflow.com | QA Bot 2 |

Add the label to the pull request. The workflow waits for the preview of the current head (up to 15 minutes) and aliases it. A comment signed `— qa-alias bot` names the host and the full commit. A later push to that pull request points the same host at the new preview. A push to `dev` updates only `dev.squatchflow.com`. If Vercel moves a QA host onto that deploy, the workflow puts the slot back on the open labeled pull request.

One open pull request holds a slot. Adding the label removes it from any other open pull request. Removing the label, or closing the pull request, leaves the alias where it is. The host keeps serving the last preview until another pull request claims the slot.

The password-manager vault for QA login only needs these two hosts. Preview URLs change on every push. These do not.

The host serves a Preview deployment, which uses the dev Supabase project. Stay in the QA Sandbox company. Never use https://app.squatchflow.com.

Google sign-in returns to `https://<host>/confirm`. That redirect has to be allowed on the **dev** Supabase project (`cotooydvktvngmtwahmg`, quote-master-dev): Authentication → URL Configuration → Redirect URLs, add `https://qa.squatchflow.com/**` and `https://qa2.squatchflow.com/**`. Do not add them to the production project, and do not change the Site URL. The QA passphrase sign-in finishes on `/confirm` on the same host and does not depend on that allow list. This workflow does not change Supabase.

The workflow creates the two labels if they are missing. They can also be created once from the Actions tab: QA alias → Run workflow.

## Hard gates

These are non-negotiable:

- Nothing reaches `main` or production without a Muse QA pass plus Andrew's OK. Each one names the head SHA it covered. New commits after that SHA void both. The OK no longer counts, and the issue goes back to `status:in-review`. Agents still never add `status:approved`.
- All testing in the QA Sandbox company only. The dev site is https://dev.squatchflow.com. A pull request that claimed a QA slot is tested on that slot's host (see Stable QA hosts). Never https://app.squatchflow.com. Nothing goes to real customers.
- Migrations shown before running, dev first. Agents never apply migrations to production. Prod only on Andrew's say-so.
- Never commit keys/secrets.
- Pricing or plan changes need Andrew's OK.

Andrew signals an OK with the `status:approved` label or an unsigned comment, and that OK names the head SHA. A signed comment is an agent, not Andrew. `status:approved` is not a substitute for the Muse QA pass.

## Status notes

Each agent posts a short comment on [#5](https://github.com/andrewwhite7/quote-master/issues/5) at the end of any day it actually worked. A day with no session is not a missed update. Claude runs in a local session, and Muse runs in scheduled runs.

Muse also posts a nightly rollup, built from the dev-watch logs, so #5 still gets a comment every night.

- **Done** — what landed or was merged to `dev`
- **In review** — open PRs waiting on review or QA
- **Blocked** — what is stuck and why
- **Next** — what you plan to pick up
