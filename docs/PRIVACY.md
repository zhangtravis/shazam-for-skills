# Privacy & data deletion

The user-facing policy is published at
**https://claude.ai/artifact/Wy9GtPPb6bbnJCF9LY2wdv** (rewritten 2026-10-16 - see "What
changed" below; host it on a real domain before a public App Store submission - a claude.ai
artifact link is fine for TestFlight, Apple will not accept it as the permanent policy URL for
a live listing). Shared publicly on 2026-10-16, so Beta App Review can read it; if the link is ever
set back to private, Apple's review will fail on it. Support/deletion
requests go to **fusialabs@gmail.com** - that address is not code, so update it in the artifact
directly (republish the same artifact) if it ever changes, and update this file's copy of it
too.

The previous policy (`claude.ai/code/artifact/36aeae6f-...`) was published from a different
account and could not be edited from this one, which is why 2026-10-16's rewrite is a new
artifact rather than a new version of that one. Retire the old link wherever it is referenced.

This file is the internal, technical companion: what the policy promises, and exactly where in
the code that promise is kept - so a change to any of these files is a reason to re-check the
policy still describes reality, not the other way around.

| The policy says | Enforced by |
|---|---|
| Video never leaves the phone | ADR 0015 - extraction is on-device; `video_clips.storage_path` for `role='attempt'` is a schema placeholder nothing ever writes an object to (`docs/ARCHITECTURE.md`). **Still true of the video; no longer true of every pixel** - see the row below. |
| Only the measurements are used to write coaching, and the video file itself never leaves the phone | Coaching is measurements-only (`coach/src/prompt.ts`'s system prompt says so, and the body it builds has no image field). The attempt video is never uploaded: `video_clips.storage_path` for `role='attempt'` is a schema placeholder nothing writes an object to. |
| If you let the app detect the sport, a few frames of that clip go to Anthropic, and are not stored | `app/lib/skillDetection.ts` → `POST /v1/clip-classification` (`api/src/routes/classify.ts`) → `coach/src/classify.ts`, up to 4 evenly-spaced JPEG frames. Held in memory for the one request, never written to Supabase storage or any table. Only on the "Detect my sport" path - **which is the default**, so assume most clips take it; choosing a skill explicitly skips the call. Stated plainly in the policy as of the 2026-10-16 rewrite. |
| Still images of your key moments are uploaded and stored | The phone renders key-frame stills and uploads them to the `rendered-frames` bucket (`app/lib/overlayRender.ts`, ADR 0018) so the results card can show the athlete beside the reference. These are photographs of the user - the policy now says so in the same table as everything else, rather than leaving "video never leaves the phone" to imply no imagery is kept. |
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
