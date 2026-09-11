import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import { listSkillIds } from 'skill-registry';

export interface ReferenceFrames {
  side: string;
  /** Phase to that key frame's landmarks, as [x, y] pairs. Already
   * normalized to [0,1] - see pipeline/src/types.ts. Never converted here. */
  frames: Record<string, Array<[number, number]>>;
}

/**
 * The primary reference clip's key-frame landmarks, so the app can draw a
 * matching callout ring over the reference still beside the athlete's own.
 *
 * Memoised by extraction id, and that is not an optimisation - it is what
 * makes the route affordable. `POSE_EXTRACTION_SUMMARY_COLUMNS` excludes
 * `landmarks` because a full pose_extractions row is 2.73 MB, so there is no
 * cheap read of this data; `getLatestPoseExtraction` pulls the whole thing.
 * The primary reference clip is the same clip for every attempt of a skill
 * (getPrimaryReferenceClip), so one cold read per skill per process serves
 * every request after it from a ~2 KB projection.
 *
 * Never evicted on purpose: the map holds one small entry per skill, and a
 * reference clip changing means a redeploy anyway (references are ingested
 * offline, not at runtime).
 */
const memo = new Map<string, ReferenceFrames>();

export function registerReferenceFrameRoutes(app: FastifyInstance, store: SupabaseStore): void {
  app.get<{ Params: { id: string } }>('/v1/skills/:id/reference-frames', async (req, reply) => {
    const skill = req.params.id;
    if (!listSkillIds().includes(skill)) return reply.code(404).send({ error: 'no such skill' });

    const clip = await store.getPrimaryReferenceClip(skill);
    if (!clip) return reply.code(404).send({ error: 'no reference clip for this skill' });

    const cached = memo.get(clip.id);
    if (cached) return reply.send(cached);

    const extraction = await store.getLatestPoseExtraction(clip.id);
    if (!extraction) return reply.code(404).send({ error: 'no extraction for this skill reference clip' });

    // shooting_side is nullable on the row (side detection can fail) - same
    // gap scripts/renderExtractionStills.ts already guards against. Never
    // defaulted to a guessed side: a wrong side silently mirrors every
    // landmark the client would draw a ring at.
    if (!extraction.shooting_side) {
      app.log.warn(`reference-frames: ${skill}'s reference extraction ${extraction.id} has no shooting_side recorded`);
      return reply.code(404).send({ error: 'reference extraction has no shooting_side recorded' });
    }

    const frames: ReferenceFrames['frames'] = {};
    for (const [phase, frameIndex] of Object.entries(extraction.key_frames as Record<string, number>)) {
      const image = extraction.landmarks[frameIndex]?.image;
      // A key frame whose landmarks are missing is skipped, not defaulted:
      // a ring drawn at [0,0] would sit in the corner of the reference still
      // looking exactly like a real callout.
      if (!image) {
        app.log.warn(`reference-frames: ${skill} phase "${phase}" has no image landmarks at frame ${frameIndex}`);
        continue;
      }
      frames[phase] = image.map(([x, y]) => [x, y] as [number, number]);
    }

    const body: ReferenceFrames = { side: extraction.shooting_side, frames };
    memo.set(clip.id, body);
    return reply.send(body);
  });
}

/** Test seam only - the memo is process-lifetime by design. */
export function clearReferenceFrameMemo(): void {
  memo.clear();
}
