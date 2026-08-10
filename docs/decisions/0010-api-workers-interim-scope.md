# 0010. Build the real API/worker shape now, against three named interim substitutions

**Date:** 2026-08-02
**Status:** Accepted — the auth/Realtime scoping below is still current. The extraction row in the
table and "coachWorker re-downloads the video" are not: extraction moved on-device and the video
stopped being uploaded at all, see [0015](0015-on-device-ios-extraction.md).
**Deciders:** Richard

## Context

The app needed something to talk to. The full production architecture
(`docs/design/README.md`'s system diagram) has five real pieces standing
between "record a video" and "see feedback": Supabase Auth, a TypeScript
API, two pgmq queues, a MoCap worker calling a Python pose-extraction
service, a Coach worker, and Realtime push back to the phone. None of that
existed yet, and building all of it - including a new Python service - in
one pass was explicitly out of scope for "build the frontend app."

The alternative to building the real shape now was a throwaway local bridge
(a thin devtools-style script wrapping `SupabaseStore` directly) - faster to
stand up, but everything in it would need rebuilding once the real API
existed, and it would validate nothing about the actual architecture's
shape (route contracts, queue message shapes, worker statelessness) before
the app is built on top of it.

## Decision

Build the real thing - a Fastify `api/`, two pgmq-backed queue workers,
Supabase Storage signed URLs for upload - with three specific, named
substitutions, each isolated behind a boundary narrow enough to swap later
without touching the app or the route contracts:

| Real architecture | This decision |
|---|---|
| Supabase Auth, JWT-verified requests | Skipped entirely. No auth middleware, open CORS. `api/` is the only thing holding the service key; the app never had a reason to need direct Supabase access even once auth exists. |
| Python/MediaPipe pose-extraction service | `mocapWorker.ts` calls the same Node/Playwright/Chromium harness `scripts/` already proves out (`scripts/browserExtraction.ts`) - the "local tooling" path ADR 0002 explicitly kept alive. |
| Realtime push to the phone | The app polls `GET /v1/attempts/:id` every ~2s. Realtime's `postgres_changes` subscriptions are RLS-scoped to whoever is signed in, which doesn't exist without auth - polling doesn't need that. |

Everything else is built to the real shape: real `pose_extractions`/
`attempt_evaluations` writes, real signed upload URLs, real pgmq queues, two
independently-stateless worker processes (`coachWorker.ts` re-downloads the
video rather than trusting `mocapWorker.ts`'s temp file survived - see
`docs/ARCHITECTURE.md`'s "API, workers, and the app").

## Consequences

**Good**

- The app is built against real route contracts, real queue semantics, real
  worker statelessness - none of that needs rework when auth/Realtime/Python
  land, only the three substitutions above do.
- `npm run mocap-worker` / `npm run coach-worker` plus `npm run start
  --workspace api` gives a genuinely working end-to-end loop on one laptop
  today, verified with a real clip through `curl` before the app ever
  touched it.
- Each substitution has a single, named call site - `api/src/server.ts`
  (no auth middleware), `workers/src/mocapWorker.ts` (which extraction
  path), `app/lib/useAttemptPolling.ts` (poll instead of subscribe).

**Bad, and worth being honest about**

- **No auth means no real access control.** Every attempt is readable by
  anyone who can reach `api/` - fine on a laptop today, not shippable.
- **Polling is strictly worse UX than Realtime** (2s latency floor, more
  requests) and doesn't scale the way a push model does.
- **The Playwright/Chromium extraction path is the one `docs/ARCHITECTURE.md`
  already calls "known-fragile"** (`WebGL: CONTEXT_LOST_WEBGL` under memory
  pressure) - fine for one worker processing one job at a time locally, a
  real risk under any real concurrency.
- **pgmq requires a manual one-time dashboard step** (enable the extension,
  expose `pgmq_public`) before either queue exists - the same category of
  manual step every migration in this repo already needs, but one more
  thing that can be forgotten on a fresh environment.

## Alternatives considered

**A throwaway local bridge** (thin script wrapping `SupabaseStore` directly,
no queues, no real route contracts). Faster to build, but validates nothing
about the real architecture's shape and would need a full rewrite once the
real API existed - rejected for exactly the reason `pipeline/` was rebuilt
from the old hackathon scripts instead of patched: build it right once
instead of twice.

**Build the Python extractor now too.** Would remove one of the three
substitutions, but a new language/toolchain/deployment target is
substantial scope on its own (ADR 0002 already treats it as a dedicated
piece of work) - explicitly out of scope for this pass.

## Revisit if

Auth is the natural trigger for revisiting all three at once: it unblocks
RLS-scoped Realtime (removing the polling substitution) and gives the app a
principled reason to ever hold a client-side key (though `api/`-as-gateway
may still be worth keeping regardless). The Python extractor substitution
should be revisited independently, whenever real concurrent load makes the
Playwright path's fragility a real (not theoretical) problem.
