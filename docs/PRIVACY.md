# Privacy & data deletion

The user-facing policy is published at
**https://claude.ai/code/artifact/36aeae6f-e67f-472d-9ede-c7bd23c365dc** (host it on a real
domain before a public App Store submission - a claude.ai artifact link is fine for TestFlight,
Apple will not accept it as the permanent policy URL for a live listing). Support/deletion
requests go to **fusialabs@gmail.com** - that address is not code, so update it in the artifact
directly (republish the same artifact file/path) if it ever changes, and update this file's copy
of it too.

This file is the internal, technical companion: what the policy promises, and exactly where in
the code that promise is kept - so a change to any of these files is a reason to re-check the
policy still describes reality, not the other way around.

| The policy says | Enforced by |
|---|---|
| Video never leaves the phone | ADR 0015 - extraction is on-device; `video_clips.storage_path` for `role='attempt'` is a schema placeholder nothing ever writes an object to (`docs/ARCHITECTURE.md`) |
| Only measurements reach Claude, never images | `coach/src/prompt.ts`'s system prompt states this outright, and the request body it builds genuinely contains no image/video field for a model to ignore |
| No name/email/phone to use the app | Supabase anonymous auth (`POST /v1/auth/anonymous`, `api/src/edgeHandler.ts`) |
| Kept until you ask us to delete it | No retention/TTL job exists anywhere in `supabase/migrations/` or `scripts/` - true by absence, not by a coded guarantee. If one is ever added, update the policy's "How long we keep it" row. |
| "Email us and we'll delete everything" | `SupabaseStore.deleteAllDataForUser()` (`supabase-client/src/SupabaseStore.ts`) + `POST /v1/me/delete-data` (`api/src/routes/account.ts`) - deletes every `video_clips` row (and, via `on delete cascade`, every `pose_extractions`/`attempt_evaluations` row) the caller's verified anonymous session owns, plus the `rendered-frames` stills those extractions produced. **There is no in-app button for this yet** - a support human runs it via the API using the requester's own session, or (today) it's exercised via `scripts/hostedAcceptance.ts`. A real App Store submission (not just TestFlight) needs a real in-app delete control, per Apple's account-deletion requirement - track that as its own piece of work before submitting, not a copy-edit to this file. |

## Verifying the delete path against real hosted data

`scripts/hostedAcceptance.ts` (see its own top comment - **this mutates the target project**)
now ends its run by calling `POST /v1/me/delete-data` for both the run's throwaway accounts and
asserting the owner's one attempt is both reported deleted (`clipsDeleted: 1`) and actually gone
(`GET /v1/attempts/:id` denies afterward, not just omits it from history). Run it the same way as
any other hosted acceptance check:

```bash
HOSTED_API_URL=https://<ref>.supabase.co/functions/v1/api \
  node --import tsx scripts/hostedAcceptance.ts
```

## What this does NOT cover

- **Reference clips are never deleted by this path** - `deleteAllDataForUser` filters on
  `user_id`, and no reference row has one. That's correct: reference clips aren't a user's data.
- **Cost/abuse controls beyond the existing per-account quota** (`consume_api_quota`, 20
  attempts/60 submissions per account per hour) are a human/dashboard action, not code: set a
  spend limit in the Anthropic console, and check the anonymous sign-in rate limit in the
  Supabase dashboard (Auth → Rate Limits) before sharing a TestFlight link widely. Anonymous
  identity alone is not a signup-abuse control - anyone can mint a new anonymous account and a
  fresh quota window (`docs/DEPLOYMENT.md` already says this).
- **Crash reporting** (Sentry or similar) is deliberately not installed - TestFlight's own crash
  reports and screenshot feedback are the accepted tool for a small beta. Revisit before a
  public launch.
