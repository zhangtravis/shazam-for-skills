/**
 * Live RLS isolation test for the four core tables.
 *
 * This cannot be a unit test: the thing under test IS Postgres's row
 * filter, so it needs real Postgres and a real JWT. It therefore lives in
 * scripts/ rather than pipeline/, which CLAUDE.md requires stay free of
 * network and Node-only imports.
 *
 * It authenticates with SUPABASE_PUBLISHABLE_KEY on purpose. SUPABASE_SECRET_KEY
 * has BYPASSRLS, so a test written on it would pass against arbitrarily
 * broken policies.
 *
 * Fixtures use a throwaway skill id because upsertReferenceBand conflicts
 * on the `skill` unique constraint - a real skill id would overwrite a
 * genuine reference band.
 *
 * See docs/superpowers/specs/2026-07-29-rls-policies-design.md.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SupabaseStore, videoClipPath } from 'supabase-client';
import type {
  ContractMetrics,
  DiffResult,
  CoachOutput,
  FrameLandmarks,
  MetricDiff,
  Phase,
  Phases,
  ToleranceBand,
  ToleranceProfile,
} from 'pipeline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireEnv } from './env';

const runId = Date.now().toString(36);
const SKILL = `rls-test-${runId}`;
const PASSWORD = `pw-${runId}-Aa1!`;

// ---------------------------------------------------------------- fixtures

const phases: Phases = { setup: 0, dip: 1, release: 2, followThrough: 3 };

const metrics: ContractMetrics = {
  elbowAngle: { phase: 'setup', value: 90 },
  stanceWidthRatio: { phase: 'setup', value: 1.1 },
  kneeBend: { phase: 'dip', value: 120 },
  elbowFlare: { phase: 'release', value: 10 },
  releaseElbowExtension: { phase: 'release', value: 170 },
  followThroughHold: { phase: 'followThrough', value: 0.4 },
};

const toleranceBand = (phase: Phase, mean: number): ToleranceBand => ({
  phase,
  mean,
  range: [mean - 5, mean + 5],
  nClips: 2,
});

const profile: ToleranceProfile = {
  elbowAngle: toleranceBand('setup', 90),
  stanceWidthRatio: toleranceBand('setup', 1.1),
  kneeBend: toleranceBand('dip', 120),
  elbowFlare: toleranceBand('release', 10),
  releaseElbowExtension: toleranceBand('release', 170),
  followThroughHold: toleranceBand('followThrough', 0.4),
};

const metricDiff = (phase: Phase, value: number): MetricDiff => ({
  phase,
  userValue: value,
  referenceMean: value,
  referenceRange: [value - 5, value + 5],
  deltaFromMean: 0,
  inBand: true,
});

const diffs: DiffResult = {
  elbowAngle: metricDiff('setup', 90),
  stanceWidthRatio: metricDiff('setup', 1.1),
  kneeBend: metricDiff('dip', 120),
  elbowFlare: metricDiff('release', 10),
  releaseElbowExtension: metricDiff('release', 170),
  followThroughHold: metricDiff('followThrough', 0.4),
};

const coachOutput: CoachOutput = {
  source: 'fallback',
  perPhaseFeedback: { release: { feedback: 'stub', priorityJoint: null } },
  overallFeedback: 'stub',
  drillNames: [],
  progressNote: null,
};

// One undetected frame is enough - nothing here asserts on landmark content.
const landmarks: FrameLandmarks[] = [
  { frameIdx: 0, timestampMs: 0, detected: false },
];

// ---------------------------------------------------------------- state

interface Seeded {
  userId: string;
  email: string;
  clipId: string;
  extractionId: string;
  evaluationId: string;
  client: SupabaseClient;
}

let url: string;
let anonKey: string;
let admin: SupabaseClient;
let store: SupabaseStore;
let referenceClipId: string;
let referenceBandId: string;
let a: Seeded;
let b: Seeded;

// Populated the instant an auth user is successfully created - independent
// of `a`/`b`, which are only assigned once seedUser fully returns. If
// seeding throws partway through (createVideoClip, createPoseExtraction,
// createAttemptEvaluation, or signInWithPassword all can), the user id is
// already recorded here, so afterAll can still find and delete it instead
// of stranding it in the shared project.
const createdUserIds: string[] = [];

async function seedUser(label: 'a' | 'b'): Promise<Seeded> {
  const email = `rls-test+${runId}-${label}@example.com`;

  // Auth admin API, not a table operation - SupabaseStore has no auth
  // surface, so this uses a raw admin client deliberately.
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
  });
  if (createError) throw new Error(`createUser(${label}): ${createError.message}`);
  const userId = created.user.id;
  createdUserIds.push(userId);

  // Seeded with the service key so user_id is populated even though issue
  // #4 (auth) has not landed and nothing populates it in production yet.
  const clip = await store.createVideoClip({
    skill: SKILL,
    role: 'attempt',
    storagePath: videoClipPath(SKILL, 'attempt', `${label}.mp4`),
    userId,
  });
  const extraction = await store.createPoseExtraction({
    clipId: clip.id,
    fps: 30,
    canonicalYawDegrees: 0,
    shootingSide: 'right',
    keyFrames: phases,
    features: metrics,
    landmarks,
  });
  const evaluation = await store.createAttemptEvaluation({
    poseExtractionId: extraction.id,
    referenceBandId,
    diffs,
    coachOutput,
    feedbackText: 'stub',
  });

  const client = createClient(url, anonKey);
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (signInError) {
    throw new Error(
      `signInWithPassword(${label}): ${signInError.message}. ` +
        'If this says the provider is disabled, enable email auth in the ' +
        'Supabase dashboard (see the spec\'s "Steps that need a human").',
    );
  }

  return {
    userId,
    email,
    clipId: clip.id,
    extractionId: extraction.id,
    evaluationId: evaluation.id,
    client,
  };
}

beforeAll(async () => {
  url = requireEnv('SUPABASE_URL');
  anonKey = requireEnv('SUPABASE_PUBLISHABLE_KEY');
  admin = createClient(url, requireEnv('SUPABASE_SECRET_KEY'));
  store = new SupabaseStore('service');

  // Shared reference data must exist before any evaluation:
  // attempt_evaluations.reference_band_id is `not null references
  // reference_bands(id)`.
  const referenceClip = await store.createVideoClip({
    skill: SKILL,
    role: 'reference',
    label: `rls-test-reference-${runId}`,
    storagePath: videoClipPath(SKILL, 'reference', 'reference.mp4'),
  });
  referenceClipId = referenceClip.id;
  const band = await store.upsertReferenceBand({
    skill: SKILL,
    metrics: profile,
    sourceExtractionIds: [],
  });
  referenceBandId = band.id;

  a = await seedUser('a');
  b = await seedUser('b');
}, 60_000);

// Idempotent cleanup pass promised by the design spec ("Mitigated by a
// rls-test+<runid>@ email prefix and an idempotent cleanup pass that
// deletes anything matching the prefix"). Unlike the current-run cleanup
// in afterAll below - which only knows about SKILL and createdUserIds - this
// sweeps by prefix, so it also reclaims orphans left behind by a PREVIOUS
// run that crashed, timed out in beforeAll (60s), or was killed before its
// own afterAll fired. Those rows and auth users would otherwise be
// stranded in the shared project forever.
//
// Deliberately only called from afterAll, never at the start of a run: a
// sweep at the start cannot tell "stale leftover from a dead run" apart
// from "a second copy of this test currently running against the same
// shared project", and deleting the latter's in-flight fixtures out from
// under it would be worse than leaving stale rows around.
//
// Every step is independently wrapped so one failure cannot skip the
// rest, same rationale as the current-run cleanup below. Ordering matters:
// video_clips first (cascades to pose_extractions and attempt_evaluations),
// then reference_bands (no cascade), then auth users - do not reverse
// this.
//
// The `like('skill', 'rls-test-%')` / email-prefix `rls-test+` filters are
// the entire safety mechanism here. This project is shared with a second
// developer, so a broadened filter would silently delete real work.
async function sweepStaleTestData(): Promise<void> {
  try {
    await admin.from('video_clips').delete().like('skill', 'rls-test-%');
  } catch (err) {
    console.error('afterAll: failed to sweep stale video_clips', err);
  }
  try {
    await admin.from('reference_bands').delete().like('skill', 'rls-test-%');
  } catch (err) {
    console.error('afterAll: failed to sweep stale reference_bands', err);
  }
  try {
    // listUsers is paginated (confirmed via @supabase/auth-js's Pagination
    // type: nextPage/lastPage/total). Walk every page rather than assuming
    // stale users all fit on the first one; nextPage is null on the last
    // page.
    let page = 1;
    for (;;) {
      const { data, error } = await admin.auth.admin.listUsers({
        page,
        perPage: 200,
      });
      if (error) {
        console.error('afterAll: failed to list auth users for sweep', error);
        break;
      }
      const stale = data.users.filter((u) =>
        (u.email ?? '').startsWith('rls-test+'),
      );
      for (const user of stale) {
        try {
          await admin.auth.admin.deleteUser(user.id);
        } catch (err) {
          console.error(
            `afterAll: failed to sweep stale auth user ${user.id}`,
            err,
          );
        }
      }
      if (!data.nextPage) break;
      page = data.nextPage;
    }
  } catch (err) {
    console.error('afterAll: failed to sweep stale auth users', err);
  }
}

afterAll(async () => {
  // Teardown uses a raw service client: SupabaseStore has no delete
  // methods because the application never deletes these rows.
  // video_clips -> pose_extractions -> attempt_evaluations are ON DELETE
  // CASCADE, so removing the clips clears the whole chain. reference_bands
  // is referenced WITHOUT cascade, so it must go after.
  //
  // Every step is wrapped so one failure (e.g. a partially-seeded run that
  // never created a clip) cannot skip the rest of cleanup - a half-run
  // teardown is still better than a stranded auth user in the shared
  // project, and errors are logged loudly rather than swallowed.
  try {
    await admin.from('video_clips').delete().eq('skill', SKILL);
  } catch (err) {
    console.error('afterAll: failed to delete video_clips', err);
  }
  try {
    await admin.from('reference_bands').delete().eq('skill', SKILL);
  } catch (err) {
    console.error('afterAll: failed to delete reference_bands', err);
  }
  // Iterate createdUserIds, not [a, b]: a or b may never have been assigned
  // if seedUser threw after createUser succeeded but before returning, and
  // createdUserIds is the one place that id was recorded regardless.
  for (const userId of createdUserIds) {
    try {
      await admin.auth.admin.deleteUser(userId);
    } catch (err) {
      console.error(`afterAll: failed to delete auth user ${userId}`, err);
    }
  }

  // Reclaim orphans from any prior crashed/killed run, in addition to this
  // run's own rows above (which the prefix sweep also matches - deleting
  // already-deleted rows is a harmless no-op).
  await sweepStaleTestData();
}, 60_000);

// ---------------------------------------------------------------- assertions

describe('RLS isolation on the four core tables', () => {
  it('1: user A reads their own clip and not user B\'s', async () => {
    const { data, error } = await a.client
      .from('video_clips')
      .select('id')
      .eq('role', 'attempt')
      .eq('skill', SKILL);
    expect(error).toBeNull();
    const ids = (data ?? []).map((row) => row.id);
    expect(ids).toContain(a.clipId);
    expect(ids).not.toContain(b.clipId);
  });

  it('2: user B reads their own clip and not user A\'s', async () => {
    const { data, error } = await b.client
      .from('video_clips')
      .select('id')
      .eq('role', 'attempt')
      .eq('skill', SKILL);
    expect(error).toBeNull();
    const ids = (data ?? []).map((row) => row.id);
    expect(ids).toContain(b.clipId);
    expect(ids).not.toContain(a.clipId);
  });

  it('3: both users read the shared reference clip and band', async () => {
    for (const user of [a, b]) {
      const { data: clips } = await user.client
        .from('video_clips')
        .select('id')
        .eq('id', referenceClipId);
      expect((clips ?? []).map((row) => row.id)).toContain(referenceClipId);

      const { data: bands } = await user.client
        .from('reference_bands')
        .select('id')
        .eq('id', referenceBandId);
      expect((bands ?? []).map((row) => row.id)).toContain(referenceBandId);
    }
  });

  it('4: user A cannot read user B\'s extraction or evaluation', async () => {
    const { data: extractions } = await a.client
      .from('pose_extractions')
      .select('id')
      .eq('id', b.extractionId);
    expect(extractions ?? []).toHaveLength(0);

    const { data: evaluations } = await a.client
      .from('attempt_evaluations')
      .select('id')
      .eq('id', b.evaluationId);
    expect(evaluations ?? []).toHaveLength(0);

    // Control: A's own rows ARE visible, so a blanket denial does not pass.
    const { data: ownExtraction } = await a.client
      .from('pose_extractions')
      .select('id')
      .eq('id', a.extractionId);
    expect(ownExtraction ?? []).toHaveLength(1);
  });

  it('5: user A cannot write - INSERT errors, UPDATE and DELETE affect nothing', async () => {
    // No INSERT policy exists, so Postgres raises 42501.
    const { error: insertError } = await a.client.from('video_clips').insert({
      skill: SKILL,
      role: 'attempt',
      storage_path: videoClipPath(SKILL, 'attempt', 'forged.mp4'),
      user_id: a.userId,
    });
    expect(insertError).not.toBeNull();

    // No UPDATE or DELETE policy exists, so these match zero rows and
    // return success - there is nothing to catch. Assert on rows affected.
    const { data: updated } = await a.client
      .from('video_clips')
      .update({ storage_path: 'tampered' })
      .eq('id', a.clipId)
      .select();
    expect(updated ?? []).toHaveLength(0);

    const { data: deleted } = await a.client
      .from('video_clips')
      .delete()
      .eq('id', a.clipId)
      .select();
    expect(deleted ?? []).toHaveLength(0);

    // Confirm with the service key that the row really is untouched.
    const { data: actual } = await admin
      .from('video_clips')
      .select('storage_path')
      .eq('id', a.clipId)
      .single();
    expect(actual?.storage_path).toBe(
      videoClipPath(SKILL, 'attempt', 'a.mp4'),
    );
  });

  it('6: an anon client with no JWT reads zero rows from all four tables', async () => {
    const anon = createClient(url, anonKey);
    for (const table of [
      'video_clips',
      'pose_extractions',
      'reference_bands',
      'attempt_evaluations',
    ]) {
      const { count, error } = await anon
        .from(table)
        .select('*', { count: 'exact', head: true });
      expect(error, `${table} should not error`).toBeNull();
      expect(count ?? 0, `${table} should be empty for anon`).toBe(0);
    }
  });
});
