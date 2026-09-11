# Supabase Hosting Implementation Plan

> Execute with superpowers:subagent-driven-development; approved implementation
> continues without another design approval. Work directly on main per AGENTS.md.

**Goal:** Deploy the API and durable coaching worker on Supabase.
**Architecture:** Fetch adapters wrap shared application code; Supabase Auth owns
identity, Postgres owns durable jobs, and bounded Edge Functions execute them.
**Tech stack:** TypeScript, Fastify, Supabase Edge Runtime, Postgres, Anthropic.
**Spec:** ../specs/2026-09-10-supabase-hosting-design.md

## Global constraints

- Preserve unrelated skill-installation edits; do not stash or commit them.
- Keep pipeline pure; all data operations use SupabaseStore or QueueStore.
- Never edit applied migrations or expose service credentials to the app.
- Every feature includes happy-path, edge-case, and failure tests.

## Tasks

- [x] Runtime packaging: isolate skill validation from disk loading, bundle skill
  JSON and workspace imports, adapt Fetch requests to Fastify without listening.
  Test route/query/body preservation, errors, and request size limits.
- [x] Durable worker: extract one-job handler, use explicit model deadline,
  owner-scoped memory, repeat-safe completion, bounded retries and private
  invocation. Test duplicate delivery, database failures, malformed jobs, lease
  timing and terminal failure. Add migration and data-layer operations.
- [x] Hosted API: validate user tokens, scope reads/writes, enforce persisted
  request quotas and preserve direct media uploads. Add tests proving another
  user's clip cannot be read/submitted/signed and history excludes others.
- [x] Client identity: implement selected authentication flow through the API,
  persist credentials safely and refresh once on expiry. Test refresh races,
  failure handling and local development compatibility.
- [ ] Deployment: build both function bundles, configure private worker and
  scheduled recovery, validate on a real extraction if credentials permit.
  Run pipeline, API, workers, coach, data-layer, skill-registry and app suites;
  typecheck changed packages. Update README, STATE and SESSION-NOTES, then run
  npm run check-state --workspace scripts.

## Verification and rollout status

Local implementation and artifact verification completed. See docs/DEPLOYMENT.md
for repeatable commands. The deployment task remains open: automatic approval
review rejected live migrations, credential upload and anonymous Auth enablement.
No functions deployed or live database changes applied. The linked project was
read-only inspected. Native secure storage requires a new device build.
