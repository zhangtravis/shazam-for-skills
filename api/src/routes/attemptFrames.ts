import { cleanStillUrls, phaseVisibility } from '../comparisonMedia.js';
import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import type { ReferenceFrames } from './referenceFrames.js';

/** Same shape as the reference route's body, on purpose: the app crops both
 * stills of a pair with one function, so the athlete's side and the
 * reference's side must never need two parsers. */
export type AttemptFrames = ReferenceFrames;

/**
 * The athlete's OWN key-frame landmarks, so the results card can frame both
 * stills of a pair around the body at the same scale.
 *
 * Why this exists: a phone clip filmed from the baseline puts the athlete at
 * a fifth of the frame's height, and the reference is broadcast footage with
 * a different aspect. Shown whole, the two bodies differed several-fold in
 * size and could not be compared joint for joint. Cropping needs the body's
 * position in each still, which the attempt view deliberately does not carry
 * (it never reads the `landmarks` column - see `docs/DEPLOYMENT.md` § Cost).
 *
 * Reads only the key frames' image landmarks (a few KB), never the full row,
 * exactly like `GET /v1/skills/:id/reference-frames`. Ownership is enforced
 * the way every other attempt read enforces it: `getVideoClipById` runs under
 * the caller's own session in hosted mode, so someone else's attempt is a 404.
 */
export function registerAttemptFrameRoutes(app: FastifyInstance, store: SupabaseStore): void {
  app.get<{ Params: { id: string } }>('/v1/attempts/:id/frames', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

    const summary = await store.getLatestPoseExtractionSummary(clip.id);
    if (!summary) return reply.code(404).send({ error: 'no extraction for this attempt yet' });
    // Never defaulted: a guessed side would mirror every joint the app circles.
    if (!summary.shooting_side) return reply.code(404).send({ error: 'attempt extraction has no side recorded' });

    const imageByPhase = await store.getImageLandmarksAtFrames(summary.id, summary.key_frames);
    const frames: AttemptFrames['frames'] = {};
    for (const [phase, image] of Object.entries(imageByPhase)) {
      // Skipped rather than defaulted, as on the reference route: a frame with
      // no detection has no body to frame, and the app falls back to showing
      // the whole still.
      if (!image) {
        app.log.warn(`attempt-frames: ${clip.id} phase "${phase}" has no image landmarks`);
        continue;
      }
      frames[phase] = image.map(([x, y]) => [x, y] as [number, number]);
    }
    const comparison = (req.query as { comparison?: string }).comparison === '1' ? {
      cleanStillUrls: await cleanStillUrls(store, clip.skill, summary.id, summary.key_frames),
      visibility: phaseVisibility(imageByPhase),
    } : {};
    return reply.send({ side: summary.shooting_side, frames, ...comparison } satisfies AttemptFrames);
  });
}
