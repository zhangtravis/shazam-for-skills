# 0007. Coordination via GitHub Issues plus two small docs

**Date:** 2026-07-29
**Status:** Accepted — pull-request portion superseded by [0008](0008-commit-directly-to-main.md)
**Deciders:** Travis

> **Amendment (2026-07-30):** work now lands on `main` directly; there are no pull requests.
> The `Closes #N` link moved from the PR description into the commit message, which GitHub
> honours identically. Everything else below stands. See [0008](0008-commit-directly-to-main.md)
> for what that costs — chiefly that `SESSION-NOTES.md` is now the *only* handoff channel.

## Context

Two humans on two machines, each running a Claude session with zero context outside the repo.

The previous build coordinated through a single `HANDOFF.md`. It failed, and the failure is worth
naming precisely because the obvious lesson ("don't use a file") is the wrong one. It failed
because of four fixable properties:

1. **Unbounded growth.** It reached 557 lines with no eviction policy, so a cold-start agent had
   to read all of it before touching anything.
2. **Four concerns in one file:** frozen spec, mutable status, changelog, and environment
   gotchas. Only the spec is something both agents need in full.
3. **Entries labeled "one line each" that ran 500 words.**
4. **Both agents appending prose to scattered regions of the same file**, which cannot be merged
   by a tool or validated by one. The same conflict-marker bug was fixed three times and is
   *still* present at that repo's HEAD.

## Decision

Four surfaces, each answering exactly one question.

| Surface | Answers | Shape |
|---|---|---|
| GitHub Issues | What is assigned and open? | No merge conflicts by construction |
| `STATE.md` | What is true right now? | Snapshot, rewritten in place, max 60 lines |
| `SESSION-NOTES.md` | What changed, and does it affect me? | Chronological, prepend-only, human voice |
| `git log` | What changed, line by line? | Conventional Commits with issue refs |

Splitting `STATE.md` and `SESSION-NOTES.md` by *question answered* rather than by *audience* is
what stops them becoming two copies of the same content. One is a snapshot, one is a diff.

`SESSION-NOTES.md` is written by the humans, for the humans. Its distinguishing section is
**"What this means for you"**, which is the one thing genuinely hard to reconstruct from a diff
and exactly what was missing when the previous build's two sessions kept surprising each other.

`CLAUDE.md` is the auto-loaded entry point, kept under 80 lines, routing to everything else.
Per-package `CLAUDE.md` files keep an agent's read cost proportional to what it is working on.

Decisions live in `docs/decisions/`, one immutable file each, superseded rather than edited.

### Mechanical guards

Each aimed at a failure that actually happened:

- **`scripts/checkState.ts` in CI** rejects conflict markers in any tracked file and enforces
  the size limits. The protocol is mechanical, not aspirational.
- **Migrations run in CI on merge**, never pasted into Studio by hand. This kills the entire
  "written but never applied" class, which left 3 of 8 migrations unapplied in the previous build
  and produced bugs that looked like logic errors.
- **`make verify` is the gate.** "Unverified is not done" becomes a CI status rather than a claim.
- **Nothing enters `STATE.md`'s "Works today" without the command that verified it.** The previous
  build was full of "CODE COMPLETE, NOT YET DEVICE-TESTED" entries that read as done to the next
  reader.

## Consequences

**Good**

- Status lives where concurrent edits cannot conflict.
- A cold-start agent's read cost is bounded and stays bounded.
- The humans get a doc written for humans instead of parsing an agent's changelog.

**Bad**

- Four surfaces to keep current instead of one, and discipline is required to not duplicate
  across them.
- Depends on GitHub. A fully offline agent gets `STATE.md` and `SESSION-NOTES.md` but not
  assignment state.
- `SESSION-NOTES.md` is prose, so it can still conflict. The prepend anchor and the size cap
  reduce the surface; the CI marker check catches the rest.

## Alternatives considered

**One restructured in-repo file.** Simpler, no GitHub dependency. Rejected: it keeps status as
prose, which is the property that caused the conflicts, not the file count.

**Issues only, no in-repo state.** No duplication risk at all. Rejected: an agent would need
network access and several `gh` calls to answer "what is true right now", which is the single
most common question at session start.
