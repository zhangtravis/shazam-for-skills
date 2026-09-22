import { cleanStillUrls, phaseVisibility } from '../comparisonMedia.js';
import { referencePresentation } from 'skill-registry';
import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import { displayReferenceClip, listSkillIds, loadSkill } from 'skill-registry';

export interface ReferenceFrames {
  side: string;
  /** Phase to that key frame's landmarks, as [x, y] pairs. Already
   * normalized to [0,1] - see pipeline/src/types.ts. Never converted here. */
  frames: Record<string, Array<[number, number]>>;
  visibility?: Record<string, number[]>;
  cleanStillUrls?: Record<string, string | null>;
}

/**
 * The primary reference clip's key-frame landmarks, so the app can draw a
 * matching callout ring over the reference still beside the athlete's own.
 *
 * Memoised by *extraction* id, not clip id, and that distinction is the
 * whole point: `scripts/ingestReferencesIOS.ts --reextract` reuses the
 * existing `video_clips` row (`let clipId = existing?.id`) but writes a
 * brand-new `pose_extractions` row, so clip id and extraction id do not move
 * together. Keying on clip id served a stale extraction's landmarks forever
 * after a re-extract, silently - a blue ring at the wrong joint on a live
 * coaching surface. `api/src/routes/attempts.ts` already mints the reference
 * still URLs from `getLatestPoseExtractionSummary(clip.id).id`, so keying
 * this route's memo on that same id keeps the two in lockstep.
 *
 * The cheap `getLatestPoseExtractionSummary` read happens on every request
 * (it excludes `landmarks`, ~0.6 KB) so a memo hit/miss can be decided
 * without touching the expensive column; a miss reads only the key frames'
 * landmarks (`getImageLandmarksAtFrames`), never the whole array.
 *
 * Never evicted on purpose: the map holds one small entry per skill, and a
 * new reference extraction naturally memoises under its own new key -
 * the old entry simply stops being read, not that it needs deleting.
 *
 * This is a per-isolate cache, not "one cold read per skill per process":
 * `supabase/functions/api/index.ts` calls `buildServer` fresh on every
 * request, but `memo` is module-scope state, so it survives across those
 * per-request `buildServer` calls only as long as the Supabase Edge isolate
 * that holds it does. An isolate recycle (Supabase Edge Functions do this
 * periodically) resets `memo` to empty, and the next request into the fresh
 * isolate pays the key-frame read again (~11 KB).
 */
const memo = new Map<string, ReferenceFrames>();

export function registerReferenceFrameRoutes(app: FastifyInstance, store: SupabaseStore): void {
  app.get<{ Params: { id: string } }>('/v1/skills/:id/reference-frames', async (req, reply) => {
    const skill = req.params.id;
    if (!listSkillIds().includes(skill)) return reply.code(404).send({ error: 'no such skill' });

    const clip = await displayReferenceClip(store, skill, loadSkill(skill).displayReferenceLabel);
    if (!clip) return reply.code(404).send({ error: 'no reference clip for this skill' });

    const summary = await store.getLatestPoseExtractionSummary(clip.id);
    if (!summary) return reply.code(404).send({ error: 'no extraction for this skill reference clip' });

    const presentation = referencePresentation(summary.id, summary.key_frames);
    const memoKey = JSON.stringify([presentation.renderId, presentation.phases]);
    const cached = memo.get(memoKey);
    const comparison = (req.query as { comparison?: string }).comparison === '1';
    if (cached) {
      if (!comparison) { const { visibility, ...legacy } = cached; return reply.send(legacy); }
      return reply.send({ ...cached, cleanStillUrls: await cleanStillUrls(store, skill, presentation.renderId, presentation.phases) });
    }

    // shooting_side is nullable on the row (side detection can fail) - same
    // gap scripts/renderExtractionStills.ts already guards against. Never
    // defaulted to a guessed side: a wrong side silently mirrors every
    // landmark the client would draw a ring at.
    if (!summary.shooting_side) {
      app.log.warn(`reference-frames: ${skill}'s reference extraction ${summary.id} has no shooting_side recorded`);
      return reply.code(404).send({ error: 'reference extraction has no shooting_side recorded' });
    }

    // Memo miss - a genuinely new extraction (or isolate recycle, which on
    // Supabase Edge is frequent). Only the key frames are read, sliced
    // server-side: ~11 KB instead of the ~0.7-3 MB full landmarks array.
    const keyFrames = presentation.phases;
    const imageByPhase = await store.getImageLandmarksAtFrames(summary.id, keyFrames);

    const frames: ReferenceFrames['frames'] = {};
    for (const [phase, frameIndex] of Object.entries(keyFrames)) {
      const image = imageByPhase[phase];
      // A key frame whose landmarks are missing is skipped, not defaulted:
      // a ring drawn at [0,0] would sit in the corner of the reference still
      // looking exactly like a real callout.
      if (!image) {
        app.log.warn(`reference-frames: ${skill} phase "${phase}" has no image landmarks at frame ${frameIndex}`);
        continue;
      }
      frames[phase] = image.map(([x, y]) => [x, y] as [number, number]);
    }

    const body: ReferenceFrames = { side: summary.shooting_side, frames, visibility: phaseVisibility(imageByPhase) };
    memo.set(memoKey, body);
    if (comparison) return reply.send({ ...body, cleanStillUrls: await cleanStillUrls(store, skill, presentation.renderId, presentation.phases) });
    const { visibility, ...legacy } = body;
    return reply.send(legacy);
  });
}

/** Test seam only - the memo is process-lifetime by design. */
export function clearReferenceFrameMemo(): void {
  memo.clear();
}
