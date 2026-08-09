import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import type { LateralityConfig } from 'pipeline';

const HERE = path.dirname(fileURLToPath(import.meta.url));

interface SkillContent {
  id: string;
  name: string;
  instructions: string[];
  drillCatalog: Array<{ name: string; why: string; how: string; fixes: string[] }>;
  /** ADR 0015: the app now runs `analyzeAttempt` on-device, which needs the
   * skill's laterality config locally - previously this was server-only
   * (mocapWorker.ts read it straight from content/skills.json). */
  laterality: LateralityConfig;
}

/** content/skills.json is a single object today (one skill), not a list -
 * read fresh per request rather than cached at startup so editing the file
 * doesn't need a server restart during content iteration. Cheap: this file
 * is a few KB. */
function loadSkillContent(skill: string): SkillContent | null {
  const skillsPath = path.join(HERE, '..', '..', '..', 'content', 'skills.json');
  const entry = JSON.parse(fs.readFileSync(skillsPath, 'utf8')) as SkillContent;
  return entry.id === skill ? entry : null;
}

export function registerSkillRoutes(app: FastifyInstance, store: SupabaseStore): void {
  /** Backs the app's skill dropdown - every distinct skill with at least
   * one video_clips row, same source devtools/review's picker already
   * uses (SupabaseStore.listSkills). No hardcoded skill list anywhere. */
  app.get('/v1/skills', async (_req, reply) => {
    return reply.send(await store.listSkills());
  });

  /** Instructions + full drill catalog (name/why/how) for one skill -
   * content that lives only in content/skills.json, never persisted to
   * Supabase. coach_output only carries drillNames (see coach/src/types.ts);
   * the app resolves those back to full drill text via this endpoint,
   * mirroring what scripts/analyzeAttempt.ts's resolveDrills already does
   * server-side for its own local artifact. */
  app.get<{ Params: { id: string } }>('/v1/skills/:id/content', async (req, reply) => {
    const content = loadSkillContent(req.params.id);
    if (!content) return reply.code(404).send({ error: 'no such skill' });
    return reply.send(content);
  });
}
