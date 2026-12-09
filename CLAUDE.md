# Claude Code

Standing rules for Claude Code in this repo. The shared process is [docs/COORDINATION.md](docs/COORDINATION.md). Follow that too. `dev` is the integration branch. `main` is production.

## Branch and pull request

- Always branch from `dev`. Do not branch from `main`.
- Always open a pull request into `dev` when the work is done. If the GitHub CLI is available, use `gh pr create --base dev`.
- Never push to `main` or `dev`.
- Keep diffs scoped to the issue. Do not fix, reformat, or refactor unrelated code in the same pull request.
- Never change files under `.github/workflows` unless the issue asks for that change.
- When the work has an issue number, put `issue-N` in the branch name (for example `claude/issue-123-short-topic`) and put `Closes #N` in the pull request body. Never use `Closes` or `Fixes` on #5.

If a push lands before the pull request exists, `.github/workflows/auto-pr.yml` opens one into `dev` for branches named `claude/**`, `copilot/**`, and `cursor/**`. That backstop is not a reason to skip opening the pull request yourself.

## Product

- Tap targets are at least 44px.
- Customer-facing text never shows per-line prices on estimates.
- Test only in the QA Sandbox company, on https://dev.squatchflow.com, or on https://qa.squatchflow.com / https://qa2.squatchflow.com when that pull request claimed the slot (see docs/COORDINATION.md). Never use real company data, and never test on https://app.squatchflow.com.

## Hard gates

- No secrets, keys, tokens, or credentials in code, commits, issues, or comments.
- No database migrations unless the pull request description shows them first. Never run a migration against production.
- No pricing or plan changes. Never invent prices.
- Customer-facing text never names suppliers.

## Risk tiers

Every pull request body states its tier.

- **Low** (copy/UI-only): merge on green CI and Reviewer 0 BLOCKING.
- **Medium** (new UI flows covered by e2e): the same gates, with QA after merge on dev.
- **High** (sync, money, auth, schema, prod data): needs manual QA before release.
