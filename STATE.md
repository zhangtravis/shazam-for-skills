# STATE — read this first

<!-- HARD RULES (CI-enforced by scripts/checkState.ts):
     1. This file is REWRITTEN in place, never appended to. Max 60 lines.
     2. It holds only CURRENT state. History goes in SESSION-NOTES.md.
     3. Nothing enters "Works today" without the command that verified it.
     4. Conflict markers are a CI failure. Resolve, never commit. -->

**Last updated:** 2026-07-29 · Travis's session

## Works today

- `pipeline/` analysis math, reference + attempt entrypoints — `npm test --workspace pipeline` → 101 passing, 13 files
- All three workspaces typecheck — `npx tsc --noEmit` clean in `pipeline`, `supabase-client`, `scripts`
- Dependencies install clean from the repo root — `npm install` → 0 vulnerabilities
- `supabase-client` data layer + `scripts/` CLI tooling exist and compile. **Still not run against a live DB from this machine** — `scripts/.env` now exists (copied from v1, whose project v2 reuses) but no command has been run against it, so the credentials are unverified
- RLS policies on all four tables, read-only for `authenticated` — `npm test --workspace scripts` → 6 passing (two real users, isolation proven both directions)

## Not built yet

API service · both workers · both pgmq queues · the Expo app · any real Claude call
(`pipeline/src/coachOutput.ts`'s `fallbackFeedback` is a deterministic stand-in) · auth ·
the Python pose extractor · reference generation

## In flight

- Nothing assigned. Phase 0a (this doc set) is the only completed work; no code written yet.
- **All seven ADRs are Accepted** — 0003 (laterality) and 0005 (canonicalization) got Richard's
  sign-off, so **#9 and #10 are unblocked**. 0003 still lands before 0005.
- **32 open issues** cover the whole backlog: 25 in `v1`, 1 in `v1.5`, 6 in `v2`.
  Start with `gh issue list --label phase:0b-foundations` — #2 and #3 are the security ones.

## Blocked / needs a human

- **`0002_storage_policies.sql` grants unscoped read on the whole `video-clips` bucket**
  to `anon, authenticated` → cross-user video leak once accounts exist. Fix before Phase 3.
- **Migrations are applied by hand in the Supabase Studio SQL editor.** No CLI or DB
  credentials configured. Needs a Supabase access token + DB password as CI secrets.
- **The v1 Supabase project is repurposed for v2** (confirmed 2026-07-29), so `scripts/.env`
  targets the right project. No command has been run against it yet, so whether those
  credentials still authenticate is unverified.
- **`0003_rls_policies.sql` is confirmed applied** — `scripts/auditRlsState.ts` measured the
  publishable key reading 0 rows from all four tables while the secret key sees them, and
  `scripts/test/rlsIsolation.test.ts` (6/6) proves per-user isolation. Whether `0001_schema.sql`
  and `0002_storage_policies.sql` fully match the live schema is still unverified — only RLS
  state on the four tables has been directly measured.

## Where truth lives

| Question | File |
|---|---|
| What is the architecture? | `docs/ARCHITECTURE.md` |
| What does the v2 system look like? | `docs/design/README.md` (diagrams) |
| How does the pose math work? | `docs/PIPELINE.md` |
| Why was X decided? | `docs/decisions/NNNN-*.md` |
| What is the DB schema? | `supabase/migrations/` |
| What changed recently, and why? | `SESSION-NOTES.md` |
| What is assigned and open? | GitHub Issues (`gh issue list --milestone v1`) |
| How do I work in this repo? | `CLAUDE.md` |
