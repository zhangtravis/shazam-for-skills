# 0019. Queue access goes through `public` wrappers, not the `pgmq_public` schema

**Date:** 2026-09-11
**Status:** Accepted
**Deciders:** Travis

## Context

`QueueStore` called pgmq through the `pgmq_public` schema, using
`supabase-js`'s `.schema('pgmq_public').rpc(...)`. That schema is created and exposed by a
project-level dashboard toggle — Queues → Settings → "Expose Queues via PostgREST" —
which [`0006_queues.sql`](../../supabase/migrations/0006_queues.sql) documents at length as a
manual step no migration can perform.

The first production deployment showed what that dependency actually costs. The trigger was
not drift or a half-configured project: earlier in the same session, a `supabase config push`
run against a `config.toml` that declared only four keys rewrote the project's exposed API
schemas from `public, graphql_public, pgmq_public` to the CLI's local-development default of
`public, graphql_public`. One command, aimed at a single Auth setting, silently removed the
schema the worker read through. That is the point: the dependency was on project state that
an unrelated command could delete, without anything in this repository noticing.

Everything deployed cleanly. `/health` returned 200, unauthenticated attempt routes returned 401,
the private worker returned 401 without its secret and 202 with it, and `pg_cron` woke the worker
every ten seconds with `net._http_response` recording an unbroken run of `202 {"accepted":true}`.
An attempt submitted through the real API sat in `analyzing` until the acceptance run gave up
after three minutes.

The queue told the real story:

| measurement | value |
|---|---|
| `pgmq.q_evaluate_jobs` depth | 1 |
| `max(read_ct)` on that message | **0** |
| `net._http_response` statuses | 202, every 10s |

The job was enqueued and never *read*. Called directly, PostgREST said why:

```
PGRST106  Invalid schema: pgmq_public
hint: Only the following schemas are exposed: public, graphql_public
```

Two things made this invisible until production:

1. **The two ends of the queue cross different boundaries.** The hosted enqueue runs *inside*
   Postgres — `submit_extraction_and_enqueue` calls `pgmq.send` in SQL — so it never touches
   PostgREST and never noticed. Only the read went over HTTP. A half-configured project therefore
   accepts work and silently drops it, which is worse than failing outright.
2. **The failure lands in a background task.** The worker answers `202` from `Deno.serve` and does
   its work in `EdgeRuntime.waitUntil`. The rejection went to `console.error` inside that task, so
   every observable signal — HTTP status, cron run status, function deploy — stayed green.

`scripts/edge/verifyRuntime.ts` had the same blind spot and printed
`PASS private worker and empty-queue invocation` while the read was failing against its own
network double, for exactly the reason the live system looked healthy: it asserted the 202.

Restoring the exposed schema would have fixed the immediate symptom, and it was restored
separately — `supabase/config.toml` now records the project's real configuration, so a push
stops rewriting it. But restoring it would not have removed the class of failure: project state
that no test in this repo can observe, silently deciding whether the backend works.

## Decision

Queue access goes through three wrapper functions in `public`, added by migration
`20260911034212_queue_access_via_public_schema.sql`: `queue_send`, `queue_read`, `queue_archive`.
`QueueStore` calls those. Nothing in this repo references `pgmq_public` any more.

- `public` is always exposed by PostgREST, so the read path no longer depends on a toggle.
- The wrappers are `SECURITY INVOKER`, matching Supabase's own `pgmq_public` wrappers. pgmq's
  functions are already granted to `service_role`, so a `SECURITY DEFINER` function would add
  privilege without adding capability.
- `EXECUTE` is revoked from `public`, `anon` and `authenticated`, and granted to `service_role`
  alone. This matters more here than it did in `pgmq_public`: Postgres grants `EXECUTE` to
  `PUBLIC` by default, and `public` *is* an exposed schema, so without the revoke any holder of
  the publishable key could read and archive other people's coaching jobs.
- `queue_read` returns scalar columns instead of `setof pgmq.message_record`. The composite type
  lives in the unexposed `pgmq` schema, and the point of the change is to stop routing anything
  through a schema PostgREST may not know about.

`scripts/edge/verifyRuntime.ts` now records every RPC the bundle issues, fails on a rejected
background task, and asserts `queue_read` was actually called — so a worker that returns 202 and
reads nothing fails the check that previously passed it.

## Consequences

- The Queues dashboard toggle is no longer a deployment prerequisite, and `pgmq_public` being
  exposed or not no longer changes whether this system works. `0006_queues.sql`'s header comment
  still describes the toggle as required; that file is applied and is not edited (see the repo's
  migration rule), so this ADR is the correction.
- Local development picks up the same wrappers through the same migration, so both paths stay
  identical. There is no compatibility shim: after this migration, an older `QueueStore` calling
  `pgmq_public` still works if the toggle happens to be on, but nothing in this repo does.
- A queue operation is now two hops (`public.queue_read` → `pgmq.read`) instead of one. It is a
  plpgsql call inside the same transaction; it costs nothing measurable next to the HTTP round
  trip that carries it.
- `scripts/verifyHostingDatabase.mjs` asserts the privilege set in disposable Postgres, so a
  future migration that widens these grants fails locally rather than in production.
