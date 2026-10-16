import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import type { SkillDefinition } from 'pipeline';
import { loadSkill, listSkillIds } from 'skill-registry';
import { registerReferenceFrameRoutes } from './referenceFrames.js';

/** Exactly `analyzeAttempt`'s fourth parameter, nothing wider. The app runs
 * that function on-device (ADR 0015) and, having no skill to hand it, was
 * passing `undefined` - which falls back to pipeline's
 * PROTECTED_TEST_DEFAULT_* arrays, i.e. basketball. That is what made the app
 * incapable of submitting a golf attempt as golf.
 *
 * `validity` is part of the contract, not an optional extra: analyzeAttempt
 * reads it three ways - absent skill means the legacy `wristYImage` default,
 * a declared `armRaiseSignal` means use that signal, and a skill that omits
 * it means SKIP the arm-raise gate entirely. Golf needs that third case (it
 * has no release phase), so dropping this field would hand golf basketball's
 * gate rather than no gate. */
type AnalysisDefinition = Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>;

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
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio'; directions?: { above: { label: string }; below: { label: string } } }>;
  /** What the app MEASURES with, as opposed to `metrics` above, which is what
   * it LABELS rows with. Deliberately a separate key holding the full
   * `MetricDecl`: one `metrics` field meaning two different shapes depending
   * on the reader is the hand-synced-duplicate trap that made a newly
   * ingested skill render nothing (see `phaseOrder`'s note above).
   *
   * Note `definition.phases` is RESOLUTION order (basketball detects
   * `release` first and finds the rest relative to it) while `phaseOrder` is
   * DISPLAY order. Serving one where the other belongs changes how phases are
   * detected, silently. */
  definition: AnalysisDefinition;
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
            // Only the side LABELS reach the app - the per-side mechanism copy
            // is the coach's to ground in, not something the row displays.
            metrics: entry.metrics.map((m) => ({
              name: m.name, label: m.label, unit: m.unit,
              ...(m.directions ? { directions: { above: { label: m.directions.above.label }, below: { label: m.directions.below.label } } } : {}),
            })),
            definition: {
              frameSignals: entry.frameSignals,
              phases: entry.phases,
              // `directions` stripped: analysis never reads it, and an
              // installed app whose pipeline predates the key refuses a
              // definition carrying a key it does not know
              // (findUnsupportedSkillFeatures) - it would ask every tennis
              // player to update the app over coaching copy.
              metrics: entry.metrics.map(({ directions: _directions, ...analysis }) => analysis),
              validity: entry.validity,
            } };
}

export function registerSkillRoutes(app: FastifyInstance, store: SupabaseStore): void {
  /** Backs the app's skill dropdown - every distinct skill with at least
   * one video_clips row, same source devtools/review's picker already
   * uses (SupabaseStore.listSkills). No hardcoded skill list anywhere. */
  /**
   * Skills this deployment can actually serve: the ones with reference data
   * in the database AND a skill file in this build.
   *
   * The database side alone is not enough. `video_clips` rows outlive the
   * content file - a skill withdrawn from a release (volleyball-spike,
   * 2026-10-15) leaves its clips, band and extractions in place on purpose,
   * so the work is there when it comes back. Listing it anyway offered the
   * app a sport whose `/content` then 404s, which it meets mid-flow with no
   * way to recover.
   */
  app.get('/v1/skills', async (_req, reply) => {
    const inThisBuild = new Set(listSkillIds());
    return reply.send((await store.listSkills()).filter((id) => inThisBuild.has(id)));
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

  registerReferenceFrameRoutes(app, store);
}
