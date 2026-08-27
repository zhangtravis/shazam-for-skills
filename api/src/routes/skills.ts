import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import { loadSkill, listSkillIds } from 'skill-registry';

interface SkillContent {
  id: string;
  name: string;
  instructions: string[];
  drillCatalog: Array<{ name: string; why: string; how: string; fixes: string[] }>;
  /** ADR 0015: the app now runs `analyzeAttempt` on-device, which needs the
   * skill's laterality config locally - previously this was server-only
   * (mocapWorker.ts read it straight from content/skills.json). */
  laterality: import('pipeline').LateralityConfig;
  /** The app renders phases in this order and labels metrics from this
   * table. Previously both were hardcoded basketball literals in
   * app/lib/metricInfo.ts, a hand-synced duplicate of coach's own table -
   * so a newly ingested skill rendered nothing. */
  phaseOrder: string[];
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio' }>;
}

/** loadSkill (skill-registry) reads fresh per call, not cached - see its own
 * doc comment - so editing content/skills/*.json doesn't need a server
 * restart during content iteration, same as this route's old behaviour.
 *
 * Checks `listSkillIds()` first rather than catching loadSkill's throw: an
 * unknown id and an invalid-but-present skill file are different problems -
 * the former is this route's 404, the latter is a real bug in a skill file
 * and should surface as a loud 500, not be swallowed into "no such skill". */
function loadSkillContent(skill: string): SkillContent | null {
  if (!listSkillIds().includes(skill)) return null;
  const entry = loadSkill(skill);
  return { id: entry.id, name: entry.name, instructions: entry.instructions,
            drillCatalog: entry.drillCatalog as SkillContent['drillCatalog'],
            laterality: entry.laterality as SkillContent['laterality'],
            phaseOrder: entry.phaseOrder,
            metrics: entry.metrics.map((m) => ({ name: m.name, label: m.label, unit: m.unit })) };
}

export function registerSkillRoutes(app: FastifyInstance, store: SupabaseStore): void {
  /** Backs the app's skill dropdown - every distinct skill with at least
   * one video_clips row, same source devtools/review's picker already
   * uses (SupabaseStore.listSkills). No hardcoded skill list anywhere. */
  app.get('/v1/skills', async (_req, reply) => {
    return reply.send(await store.listSkills());
  });

  /** Instructions + full drill catalog (name/why/how) for one skill -
   * content that lives only in content/skills/*.json, never persisted to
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
