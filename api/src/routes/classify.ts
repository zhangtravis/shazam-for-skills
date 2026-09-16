import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import { classifyClip, MAX_CLASSIFY_IMAGES, type ClipMovement } from 'coach';

/** Base64 of a ~50KB JPEG is ~70KB of text; 200KB each leaves room for a
 * bigger frame without letting a client post a video here. Five of those
 * still fit inside the server-wide 1MiB body limit. */
const MAX_IMAGE_CHARS = 200_000;

/** Tennis groundstrokes the classifier deliberately does not choose between -
 * see coach/src/classify.ts for the measurement behind that. The athlete is
 * asked instead, which is one tap and always right. */
const TENNIS_SKILLS = ['tennis-forehand', 'tennis-backhand-one-handed'];

export interface ClipClassificationResponse {
  /** The skill to analyse as, when exactly one is implied and it has data in
   * this deployment. Null means "ask" - `choices` says what to ask about. */
  skill: string | null;
  /** Skills to offer the athlete. Empty when `skill` is set. */
  choices: string[];
  movement: ClipMovement;
  confidence: 'high' | 'medium' | 'low';
}

/**
 * What movement is in these frames - the app's answer to "which skill is
 * this clip?", so nobody has to choose a sport before recording and no clip
 * is silently measured as the wrong one (a golf swing scored as a free
 * throw, 2026-09-15).
 *
 * The answer is narrowed to skills this deployment actually has reference
 * data for (`store.listSkills()`, the same source as `GET /v1/skills`):
 * naming a skill with no band would fail later, at `getReferenceBand`, with
 * a 404 the athlete cannot act on.
 */
export function registerClassifyRoutes(app: FastifyInstance, store: SupabaseStore): void {
  app.post<{ Body: { images?: unknown } }>('/v1/clip-classification', async (req, reply) => {
    const images = req.body?.images;
    if (!Array.isArray(images) || images.length === 0 || images.length > MAX_CLASSIFY_IMAGES) {
      return reply.code(400).send({ error: `images must be 1-${MAX_CLASSIFY_IMAGES} base64 JPEG frames` });
    }
    if (!images.every((image) => typeof image === 'string' && image.length > 0 && image.length <= MAX_IMAGE_CHARS)) {
      return reply.code(400).send({ error: `each frame must be base64 JPEG of at most ${MAX_IMAGE_CHARS} characters` });
    }

    const available = await store.listSkills();
    let classification;
    try {
      classification = await classifyClip({ images: images as string[], apiKey: process.env.ANTHROPIC_API_KEY });
    } catch (err) {
      // Never guess on failure: the app falls back to asking, which costs a
      // tap and cannot be wrong.
      req.log?.error({ err }, 'clip classification failed');
      return reply.code(503).send({ error: 'classification unavailable' });
    }

    const implied = classification.movement === 'tennis'
      ? TENNIS_SKILLS.filter((skill) => available.includes(skill))
      : available.filter((skill) => skill === classification.movement);
    const body: ClipClassificationResponse = {
      skill: implied.length === 1 ? implied[0]! : null,
      choices: implied.length === 1 ? [] : (implied.length > 1 ? implied : available),
      movement: classification.movement,
      confidence: classification.confidence,
    };
    return reply.send(body);
  });
}
