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
- `supabase-client` data layer + `scripts/` CLI tooling exist and compile. **Not run against a live DB from this machine** (no `scripts/.env` here)

## Not built yet

API service · both workers · both pgmq queues · the Expo app · any real Claude call
(`pipeline/src/coachOutput.ts`'s `fallbackFeedback` is a deterministic stand-in) · auth ·
the Python pose extractor · reference generation

## In flight

- Nothing. Phase 0a (this doc set) is the only completed work; no code has been written.

## Blocked / needs a human

- **RLS is enabled on all four tables with no table policies** → currently deny-all for
  `anon`/`authenticated`. Invisible today because `scripts/` uses the service-role key,
  which bypasses RLS. Blocks the app.
- **`0002_storage_policies.sql` grants unscoped read on the whole `video-clips` bucket**
  to `anon, authenticated` → cross-user video leak once accounts exist. Fix before Phase 3.
- **Migrations are applied by hand in the Supabase Studio SQL editor.** No CLI or DB
  credentials configured. Needs a Supabase access token + DB password as CI secrets.
- **No `scripts/.env` on Travis's machine** → cannot run anything that touches Supabase.

## Where truth lives

| Question | File |
|---|---|
| What is the architecture? | `docs/ARCHITECTURE.md` |
| What does the v2 system look like? | `docs/design/README.md` (diagrams) |
| How does the pose math work? | `docs/PIPELINE.md` |
| Why was X decided? | `docs/decisions/NNNN-*.md` |
| What is the DB schema? | `supabase/migrations/` |
| What changed recently, and why? | `SESSION-NOTES.md` |
| What is assigned and open? | GitHub Issues |
| How do I work in this repo? | `CLAUDE.md` |
