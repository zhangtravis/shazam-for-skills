# 0013. The app renders an attempt progressively, not as one all-or-nothing wait

**Date:** 2026-08-08
**Status:** Accepted
**Deciders:** Richard

## Context

[ADR 0012](0012-attempt-extraction-uses-python.md) cut attempt processing from what the browser
extraction path took (~20-35s for extraction alone) to ~23-25s end to end - and measured, while
doing that work, that the Claude coaching call (~13-15s) is now the single largest remaining
chunk, not extraction. Splitting that call out further (streaming, a faster model, a smaller
prompt) is a coaching-*quality* lever, explicitly deferred rather than folded into a performance
pass (see 0012's "Bad" section).

There was a cheaper, lower-risk win sitting unused: `GET /v1/attempts/:id`
(`api/src/routes/attempts.ts`) already returns `extraction`/`stillUrls` as soon as
`mocapWorker.ts` finishes (`processing_status = 'analyzing'`), independently of
`diffs`/`coachOutput`, which only exist once `coachWorker.ts`'s Claude call finishes
(`processing_status = 'complete'`). `AttemptView`'s four content fields
(`extraction`/`diffs`/`coachOutput`/`stillUrls`) are already separately nullable for exactly this
reason. `app/lib/useAttemptPolling.ts` already re-fetches and updates state every ~2s regardless
of what's populated. **None of that partial data was ever rendered** - `session.tsx` gated the
entire `AttemptComparisonCard` behind `status === 'complete'`, so a user watching the ~9-10s
extraction stage finish saw no change at all until the ~13-15s coaching stage *also* finished -
the full ~23-25s read as one undifferentiated wait even though roughly 40% of the results were
sitting in the response the whole time.

## Decision

Render `AttemptComparisonCard` as soon as `attempt.extraction` exists, not once the whole attempt
reaches `'complete'`. Within the card, each phase block's stills render as soon as available
(driven by `PHASE_ORDER` + `extraction.phases`, not by `diffs`, which is what let the card even
compile a phase block before diffs exist), the metric comparison for a phase renders once its
diff is in (`Comparing to reference…` inline spinner otherwise), and the overall coaching
text/drills render once `coachOutput` exists (`Getting your coaching feedback…` otherwise).
`ProcessingBar` (the macro 4-stage progress bar) keeps showing above the card until the attempt
is fully `'complete'` - it answers "how far through the whole pipeline are we", the card's own
inline spinners answer "which specific piece of THIS attempt isn't ready yet". No API changes
were needed - this was purely a rendering gap, not a data-availability one.

## Consequences

**Good**

- Zero new backend work - the data was already there. All the risk (and all the code) is
  contained to `AttemptComparisonCard.tsx`/`session.tsx`.
- The perceived wait drops even though the real wait doesn't - the user has something concrete
  (their own stills, side by side with the reference) to look at for the ~13-15s Claude call
  instead of a single macro progress bar with no content behind it.
- `AttemptComparisonCard` was already defensively coded for null `diffs`/`coachOutput` (it just
  silently rendered nothing for those sections) - this change is additive (an inline pending
  state instead of silence), not a rewrite of working logic.

**Bad**

- Doesn't reduce the actual ~23-25s - it's a perceived-latency fix, not a latency fix. If the
  Claude call itself needs to get faster, that's still a separate, deliberately-deferred decision
  (0012's "Bad" section).
- `AttemptSummaryRow.tsx` (the collapsed history-list row) was NOT changed - it already falls back
  to "Tap to see full detail" when `coachOutput` is missing, which is an acceptable degrade for a
  list of (almost always already-complete) past attempts, not worth the same treatment as the
  just-submitted attempt's featured card.

## Alternatives considered

**Server-Sent Events / a push-based partial-update stream instead of polling.** Would remove the
up-to-2s polling latency entirely, but is a bigger change (new API surface, new client transport)
for a smaller marginal win than just rendering what polling already fetches - the ~2s polling
interval is noise next to a ~13-15s Claude call either way. Revisit alongside Realtime once auth
exists (ADR 0010's own revisit trigger), not before.

**Optimistic UI showing placeholder/skeleton content before real data exists.** Rejected: this
app's `ProcessingBar` already communicates "real, staged progress driven by
`video_clips.processing_status` - not a fake percent bar" (its own doc comment) as a deliberate
principle. A skeleton screen guessing at content before it exists would be the same kind of fake
signal in a different shape.
