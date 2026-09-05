import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import { stillUrlsFor, videoUrlFor } from '../media.js';

export function registerReferenceRoutes(app: FastifyInstance, store: SupabaseStore): void {
  app.get<{ Querystring: { skill?: string } }>('/v1/reference-clips', async (req, reply) => {
    const { skill } = req.query;
    if (!skill) return reply.code(400).send({ error: 'missing ?skill=' });

    const clips = await store.getVideoClips(skill, 'reference');
    const views = await Promise.all(
      clips.map(async (clip) => {
        const extraction = await store.getLatestPoseExtractionSummary(clip.id);
        const [videoUrl, stillUrls] = await Promise.all([
          videoUrlFor(store, clip.storage_path),
          extraction ? stillUrlsFor(store, skill, extraction.id, extraction.key_frames) : Promise.resolve(null),
        ]);
        return {
          clipId: clip.id,
          label: clip.label,
          createdAt: clip.created_at,
          extraction: extraction && {
            id: extraction.id,
            side: extraction.shooting_side,
            phases: extraction.key_frames,
            metrics: extraction.features,
          },
          videoUrl,
          stillUrls,
        };
      }),
    );
    return reply.send(views);
  });

  app.get<{ Querystring: { skill?: string } }>('/v1/reference-band', async (req, reply) => {
    const { skill } = req.query;
    if (!skill) return reply.code(400).send({ error: 'missing ?skill=' });
    const band = await store.getReferenceBand(skill);
    return reply.send(band);
  });
}
