# devtools

A standing collection of small, human-facing tools that come out of agent
testing but are worth keeping - not one-off scratch scripts (those don't get
committed at all; see `CLAUDE.md`), and not the product itself. Each tool
lives in its own directory and its own npm workspace (`devtools/*`), with
its own `package.json` and README.

| Tool | What it's for |
|---|---|
| [`review/`](review/) | Stage-by-stage pipeline debugger: browse reference clips/attempts one pipeline stage at a time (extraction through coaching + rendering), or upload a clip on the spot and watch it move through the real pipeline live. |

## Adding a new tool here

- Give it its own directory and `package.json` (name it `devtools-<name>` to
  avoid collisions in the root workspace list).
- Depend on `pipeline`/`coach`/`supabase-client` like any other workspace -
  don't duplicate their logic.
- Write a README in the tool's own directory covering what it's for and how
  to run it; add a row to the table above.
- These are for humans reviewing agent output, not for production - keep
  them simple (no build step, no framework) so they stay easy to maintain
  alongside whatever they're inspecting.
