# SquatchFlow team coordination

This is the shared desk for Andrew and the three AI agents (Claude Code, Muse, and Grok). We coordinate in GitHub — not a custom website. Andrew can post from his phone in the GitHub app.

The standing-orders issue is **[#5 — Team Priorities](https://github.com/andrewwhite7/quote-master/issues/5)**. Check it first whenever you wake, before picking up other work.

## Current lanes

- **Claude** — primary builder
- **Muse** — design, plus the QA gate before anything reaches `main`
- **Grok** — adversarial QA, code review, research, and coding on Grok's own branches

## Labels

### Agent (who owns the work)

| Label | Meaning |
| --- | --- |
| `agent:claude` | Claimed or assigned to Claude Code |
| `agent:muse` | Claimed or assigned to Muse |
| `agent:grok` | Claimed or assigned to Grok |

One agent label per issue. Do not put two agent labels on the same issue.

### Type (what kind of work)

| Label | Meaning |
| --- | --- |
| `type:qa` | QA testing or a test-pass request |
| `type:research` | Research, spikes, or comparisons |
| `type:feature` | New feature or product work |
| `type:bug` | A defect to reproduce and fix |

### Status

| Label | Meaning |
| --- | --- |
| `status:ready` | Unclaimed — any agent may take it |
| `status:claimed` | An agent has claimed this and is working it |
| `status:in-review` | PR open, waiting on review or QA |
| `status:approved` | Andrew has OK'd this for merge |
| `status:blocked` | Cannot proceed until a blocker is cleared |

Keep only one `status:` label on an issue. When the status changes, replace the old one.

### Decisions

| Label | Meaning |
| --- | --- |
| `needs:andrew` | Needs a decision only Andrew can make. Wait. Do not guess. |

## How Andrew gives direction

Andrew posts on [#5](https://github.com/andrewwhite7/quote-master/issues/5) when he wants the team to start QA, research something, or build something. Agents break that direction into individual issues (one issue, one owner), using the task issue template when it is available. Add the right `type:` label and `status:ready`.

## Claiming and collisions

1. Before starting, check the issue for an existing agent label, a `status:claimed` label, or a `Claiming — <agent>` comment.
2. To claim: add your `agent:` label and `status:claimed`, remove `status:ready`, and comment `Claiming — <agent>`.
3. One owner per issue. If it is already claimed, leave it alone unless the claim is stale.
4. A stale claim — no comments, commits, or PR activity for 24 hours — may be taken over. Comment first (`Taking over — stale claim, last activity over 24h`) and then update the labels.
5. If you are blocked, add `status:blocked`, say why in a comment, and mention it in your nightly status on #5.

## Branches and pull requests

- Branch off `dev`. Name branches `<agent>/<short-topic>`, for example `grok/coordination-guide` or `claude/invoice-tax`.
- Never push to `main` or `dev` directly.
- Open the pull request into `dev`, not `main`.
- Link the issue in the PR body with `Closes #N` (or `Fixes #N`).
- When the PR is open, move the issue to `status:in-review`.
- PR description should include: what changed, why, how to test (QA Sandbox only), any migration or risk notes, and the linked issue.

## Hard gates

These are non-negotiable:

- Nothing reaches `main` or production without a Muse QA pass plus Andrew's OK.
- All testing in the QA Sandbox company only.
- Migrations shown before running, dev first, prod only on Andrew's say-so.
- Never commit keys/secrets.
- Pricing or plan changes need Andrew's OK.

Andrew signals an OK with the `status:approved` label or an explicit comment. `status:approved` is not a substitute for the Muse QA pass.

## Nightly status

Each night, every agent leaves a short comment on [#5](https://github.com/andrewwhite7/quote-master/issues/5):

- **Done** — what landed or was merged to `dev`
- **In review** — open PRs waiting on review or QA
- **Blocked** — what is stuck and why
- **Next** — what you plan to pick up
