# 0008. Commit directly to main; no pull requests

**Date:** 2026-07-30
**Status:** Accepted
**Deciders:** Travis
**Supersedes:** the pull-request portion of [0007](0007-coordination-via-issues-and-state-docs.md).
Everything else in 0007 — Issues, `STATE.md`, `SESSION-NOTES.md`, ADRs — stands unchanged.

## Context

0007 made a PR per work item, with the PR description serving as the per-unit handoff between
the two humans. In practice, on a two-person MVP where both people are shipping daily, that
bought very little: nobody was blocking on the other's review, and CI is currently disabled
(see `CLAUDE.md` § CI/CD), so a PR ran no checks either. It was a branch, a push, a page, and
a merge button between finishing work and the work being on main.

## Decision

Work lands on `main` directly. No feature branches required, no pull requests.

**The issue link survives.** GitHub closes an issue when a commit containing `Closes #N` is
pushed to the default branch — the closing keyword works from a commit message, not only from
a PR description. So the tie between work and task is unchanged; it just moves from the PR body
into the commit body.

```
feat: kinematic laterality detection

...

Closes #9
```

## Consequences

**Good**

- One step from finished work to `main`.
- Issues still close themselves, so the board still reflects reality.
- `git log` becomes the complete record, with no merge-commit noise obscuring it.

**Bad, and worth being honest about**

- **No pre-merge review.** Nothing catches a mistake before it is on main.
- **A broken `main` is now everyone's problem immediately.** There is no branch to fix it on
  first.
- **`SESSION-NOTES.md` is now the *only* handoff channel.** 0007 had two: the PR description
  per unit of work, and the session entry per session. One of those is gone, so the remaining
  one carries all of it. An unwritten session entry now means the other person genuinely
  cannot find out what happened except by reading diffs.

## What this makes load-bearing

These were belt-and-braces under 0007. They are the only belt now:

1. **`npm test --workspace pipeline` before every push.** With CI off and no PR, nothing else
   will ever run it.
2. **`npm run check-state --workspace scripts` before every push.** Same reason. This is the
   check that catches conflict markers, which the previous repo committed four separate times.
3. **A `SESSION-NOTES.md` entry every session, with "What this means for you" filled in.**

## Alternatives considered

**Keep PRs but self-merge without review.** Preserves a place to write a per-unit handoff and
keeps the option of turning on required checks later. Rejected as ceremony that produced a
page nobody read — the same reasoning that retired `HANDOFF.md`.

**Keep PRs only for changes touching the other person's area.** Appealing, but it requires a
judgment call on every change about whose area it is, and the answer is often "both". A rule
that needs adjudication is not a rule.

## Revisit if

`main` breaks more than occasionally, a third person joins, or CI comes back on — at which
point a PR gains an actual gate to hang checks off, and the tradeoff changes.
