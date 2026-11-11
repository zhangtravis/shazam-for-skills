/**
 * Live RLS isolation test for the four core tables and the two storage
 * buckets.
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
 * See docs/superpowers/specs/2026-07-29-rls-policies-design.md and
 * docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  RENDERED_FRAMES_BUCKET,
  SupabaseStore,
  TRACKS_BUCKET,
  VIDEO_CLIPS_BUCKET,
  renderedFramePath,
  tracksPath,
  videoClipPath,
} from 'supabase-client';
import type {
  ContractMetrics,
  DiffResult,
  FrameLandmarks,
  MetricDiff,
  Phase,
  Phases,
  ToleranceBand,
  ToleranceProfile,
} from 'pipeline';
import type { CoachOutput } from 'coach';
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
  confidence: 'ok',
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
  perPhaseFeedback: { release: { severity: 'good', headline: 'stub', observation: 'stub', whyItMatters: null, correction: null, priorityJoint: null } },
  overallFeedback: 'stub',
  drillNames: [],
  drillRationale: null,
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
  /** Path of this user's uploaded attempt object, within VIDEO_CLIPS_BUCKET. */
  attemptPath: string;
  client: SupabaseClient;
}

let url: string;
let anonKey: string;
let admin: SupabaseClient;
let store: SupabaseStore;
let referenceClipId: string;
let referenceBandId: string;
let referenceObjectPath: string;
let frameObjectPath: string;
let tracksObjectPath: string;
let a: Seeded;
let b: Seeded;

// Populated the instant an auth user is successfully created - independent
// of `a`/`b`, which are only assigned once seedUser fully returns. If
// seeding throws partway through (createVideoClip, createPoseExtraction,
// createAttemptEvaluation, or signInWithPassword all can), the user id is
// already recorded here, so afterAll can still find and delete it instead
// of stranding it in the shared project.
const createdUserIds: string[] = [];

// Every object this run uploads, recorded the instant the upload succeeds.
// Same rationale as createdUserIds: if seeding throws partway through, the
// object is already recorded here and afterAll can still remove it instead
// of stranding it in the shared project's buckets.
const createdObjects: Array<{ bucket: string; path: string }> = [];

async function uploadFixture(
  bucket: string,
  path: string,
  contents: string,
  contentType: string,
): Promise<void> {
  await store.uploadObject(bucket, path, Buffer.from(contents), contentType);
  createdObjects.push({ bucket, path });
}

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

  const attemptPath = videoClipPath(SKILL, 'attempt', `${label}.mp4`);

  // Seeded with the service key so user_id is populated even though issue
  // #4 (auth) has not landed and nothing populates it in production yet.
  const clip = await store.createVideoClip({
    skill: SKILL,
    role: 'attempt',
    storagePath: attemptPath,
    userId,
  });

  // Distinguishable contents so test 12 can prove B's bytes survived an
  // overwrite attempt. An error code alone would not prove that.
  await uploadFixture(VIDEO_CLIPS_BUCKET, attemptPath, `attempt-${label}`, 'video/mp4');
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
    attemptPath,
    client,
  };
}

beforeAll(async () => {
  url = requireEnv('SUPABASE_URL');
  anonKey = requireEnv('SUPABASE_PUBLISHABLE_KEY');
  admin = createClient(url, requireEnv('SUPABASE_SECRET_KEY'));
  store = new SupabaseStore('service');

  // Idempotent - these buckets already exist in the shared project, but a
  // fresh project would otherwise fail with "Bucket not found".
  await store.ensureBucket(VIDEO_CLIPS_BUCKET);
  await store.ensureBucket(RENDERED_FRAMES_BUCKET);
  await store.ensureBucket(TRACKS_BUCKET);

  // Shared reference data must exist before any evaluation:
  // attempt_evaluations.reference_band_id is `not null references
  // reference_bands(id)`.
  referenceObjectPath = videoClipPath(SKILL, 'reference', 'reference.mp4');
  const referenceClip = await store.createVideoClip({
    skill: SKILL,
    role: 'reference',
    label: `rls-test-reference-${runId}`,
    storagePath: referenceObjectPath,
  });
  referenceClipId = referenceClip.id;
  await uploadFixture(VIDEO_CLIPS_BUCKET, referenceObjectPath, 'reference', 'video/mp4');
  const band = await store.upsertReferenceBand({
    skill: SKILL,
    metrics: profile,
    sourceExtractionIds: [],
  });
  referenceBandId = band.id;

  a = await seedUser('a');
  b = await seedUser('b');

  // rendered-frames paths embed a pose_extractions id, so this can only be
  // built once user A's extraction exists. It is A's, which is what makes
  // test 10 meaningful: B must not be able to reach it.
  frameObjectPath = renderedFramePath(SKILL, a.extractionId, 'release');
  await uploadFixture(RENDERED_FRAMES_BUCKET, frameObjectPath, 'frame-a', 'image/png');
  // Tracks are keyed by skill and clip id; A's attempt clip is what B must not reach.
  tracksObjectPath = tracksPath(SKILL, a.clipId);
  await uploadFixture(TRACKS_BUCKET, tracksObjectPath, 'tracks-a', 'application/gzip');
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
// Recursively collects every object path under `prefix`. storage.list()
// returns one level at a time, and a folder placeholder is distinguished
// from a real object by having a null `id` - same walk as
// SupabaseStore.deleteBucketEntirely, but scoped to a prefix instead of a
// whole bucket, because these buckets hold real data.
async function listObjectsUnder(bucket: string, prefix: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    const { data, error } = await admin.storage.from(bucket).list(current, { limit: 1000 });
    if (error) throw new Error(`list ${bucket}/${current || '/'}: ${error.message}`);
    for (const entry of data ?? []) {
      const fullPath = current ? `${current}/${entry.name}` : entry.name;
      if (entry.id === null) await walk(fullPath);
      else found.push(fullPath);
    }
  };
  await walk(prefix);
  return found;
}

// Storage counterpart to the table sweep below. Both buckets are keyed by
// skill at the top level, so a `rls-test-` folder prefix is the same safety
// anchor the `like('skill', 'rls-test-%')` filters use. Do not broaden it.
async function sweepStaleStorage(): Promise<void> {
  for (const bucket of [VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET, TRACKS_BUCKET]) {
    try {
      const { data: folders, error } = await admin.storage.from(bucket).list('', { limit: 1000 });
      if (error) {
        console.error(`afterAll: failed to list ${bucket} for sweep`, error);
        continue;
      }
      const stale = (folders ?? []).filter((entry) => entry.name.startsWith('rls-test-'));
      for (const folder of stale) {
        const paths = await listObjectsUnder(bucket, folder.name);
        if (paths.length === 0) continue;
        const { error: removeError } = await admin.storage.from(bucket).remove(paths);
        if (removeError) {
          console.error(`afterAll: failed to sweep ${bucket}/${folder.name}`, removeError);
        }
      }
    } catch (err) {
      console.error(`afterAll: failed to sweep stale objects in ${bucket}`, err);
    }
  }
}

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
  // Objects first: removing the video_clips rows below does not touch
  // storage, and a deleted row makes the object unreachable by path lookup
  // for anything but the service key.
  for (const bucket of [VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET, TRACKS_BUCKET]) {
    const paths = createdObjects.filter((o) => o.bucket === bucket).map((o) => o.path);
    if (paths.length === 0) continue;
    try {
      await admin.storage.from(bucket).remove(paths);
    } catch (err) {
      console.error(`afterAll: failed to remove objects from ${bucket}`, err);
    }
  }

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
  await sweepStaleStorage();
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

describe('storage object isolation', () => {
  it('7: user A can sign and download their own attempt object', async () => {
    const { data: signed, error: signError } = await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .createSignedUrl(a.attemptPath, 60);
    expect(signError).toBeNull();
    expect(signed?.signedUrl).toBeTruthy();

    const { data: blob, error: downloadError } = await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .download(a.attemptPath);
    expect(downloadError).toBeNull();
    expect(await blob!.text()).toBe('attempt-a');
  });

  it('8: user B cannot sign or download user A\'s attempt object', async () => {
    // Both endpoints, because they are different Storage routes: the
    // acceptance criterion names signing, while SupabaseStore.downloadObject
    // uses download.
    const { data: signed, error: signError } = await b.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .createSignedUrl(a.attemptPath, 60);
    expect(signError, 'B must not be able to sign A\'s attempt clip').not.toBeNull();
    expect(signed).toBeNull();

    const { error: downloadError } = await b.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .download(a.attemptPath);
    expect(downloadError, 'B must not be able to download A\'s attempt clip').not.toBeNull();
  });

  it('9: both users can sign the shared reference object', async () => {
    for (const user of [a, b]) {
      const { data, error } = await user.client.storage
        .from(VIDEO_CLIPS_BUCKET)
        .createSignedUrl(referenceObjectPath, 60);
      expect(error, 'reference clips stay readable by any signed-in user').toBeNull();
      expect(data?.signedUrl).toBeTruthy();
    }
  });

  it('10: a rendered frame follows its extraction\'s visibility', async () => {
    const { data: own, error: ownError } = await a.client.storage
      .from(RENDERED_FRAMES_BUCKET)
      .createSignedUrl(frameObjectPath, 60);
    expect(ownError, 'A owns the extraction this frame belongs to').toBeNull();
    expect(own?.signedUrl).toBeTruthy();

    const { error: otherError } = await b.client.storage
      .from(RENDERED_FRAMES_BUCKET)
      .createSignedUrl(frameObjectPath, 60);
    expect(otherError, 'B must not reach a frame from A\'s extraction').not.toBeNull();
  });

  it('11: user A cannot upload a new object into video-clips', async () => {
    const { error } = await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .upload(videoClipPath(SKILL, 'attempt', 'forged.mp4'), Buffer.from('forged'), {
        contentType: 'video/mp4',
      });
    expect(error, 'no client INSERT policy exists on storage.objects').not.toBeNull();
  });

  it('12: user A cannot overwrite user B\'s attempt object', async () => {
    await a.client.storage
      .from(VIDEO_CLIPS_BUCKET)
      .upload(b.attemptPath, Buffer.from('tampered'), {
        contentType: 'video/mp4',
        upsert: true,
      });

    // Assert on the bytes, not on the returned error. A write that is
    // rejected and a write that is silently dropped both leave B's file
    // intact, and it is the file being intact that issue #3 cares about.
    const { data, error } = await admin.storage
      .from(VIDEO_CLIPS_BUCKET)
      .download(b.attemptPath);
    expect(error).toBeNull();
    expect(await data!.text()).toBe('attempt-b');
  });
});

describe('tracks bucket isolation', () => {
  it('13: a user cannot read another user\'s tracks object, or their own (service role only)', async () => {
    for (const user of [a, b]) {
      const { error: signError } = await user.client.storage.from(TRACKS_BUCKET).createSignedUrl(tracksObjectPath, 60);
      expect(signError, 'the tracks bucket has no client policies').not.toBeNull();
      const { error: downloadError } = await user.client.storage.from(TRACKS_BUCKET).download(tracksObjectPath);
      expect(downloadError).not.toBeNull();
    }
    const { data, error } = await admin.storage.from(TRACKS_BUCKET).download(tracksObjectPath);
    expect(error).toBeNull();
    expect(await data!.text()).toBe('tracks-a');
  });
});
