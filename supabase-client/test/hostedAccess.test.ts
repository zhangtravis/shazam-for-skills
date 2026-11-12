import { describe, it, expect, vi } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';
const owner = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
function fixture(data: unknown = null) {
  const builder: any = {};
  for (const name of ['select','eq','or','is','in','order','limit','insert','update']) builder[name] = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(async () => ({ data, error: null }));
  builder.single = builder.maybeSingle;
  builder.then = (resolve: any) => Promise.resolve({ data, error: null }).then(resolve);
  const rpc = vi.fn(async () => ({ data, error: null }));
  const getUser = vi.fn(async () => ({ data: { user: { id: owner } }, error: null as any }));
  const store = new SupabaseStore('service', { url: 'https://example.supabase.co', serviceKey: 'test', userId: owner });
  (store as any).client = { from: () => builder, rpc, auth: { getUser } };
  return { store, builder, rpc, getUser };
}
describe('hosted ownership and atomic operations', () => {
  it('restricts guessed clip ids to references or this owner', async () => {
    const f = fixture(); await f.store.getVideoClipById('guessed');
    expect(f.builder.or).toHaveBeenCalledWith(`role.eq.reference,user_id.eq.${owner}`);
  });
  it('uses the configured owner for attempt creation', async () => {
    const f = fixture(); await f.store.createVideoClip({ skill: 'golf-iron-swing', role: 'attempt', storagePath: 'path', userId: 'other' });
    expect(f.builder.insert).toHaveBeenCalledWith(expect.objectContaining({ user_id: owner }));
  });
  it('filters coaching history by the owner including explicit null legacy ownership', async () => {
    const f = fixture(); await f.store.getLatestAttemptEvaluationForSkill('golf-iron-swing');
    expect(f.builder.eq).toHaveBeenCalledWith('pose_extractions.video_clips.user_id', owner);
    await f.store.getLatestAttemptEvaluationForSkill('golf-iron-swing', null);
    expect(f.builder.is).toHaveBeenCalledWith('pose_extractions.video_clips.user_id', null);
  });
  it('validates identity remotely and distinguishes invalid credentials from outages', async () => {
    const f = fixture(); expect(await f.store.verifyAccessToken('token')).toBe(owner);
    f.getUser.mockResolvedValue({ data: { user: null } as any, error: { status: 401, message: 'invalid' } });
    expect(await f.store.verifyAccessToken('bad')).toBeNull();
    f.getUser.mockResolvedValue({ data: { user: null } as any, error: { status: 503, message: 'outage' } });
    await expect(f.store.verifyAccessToken('token')).rejects.toThrow('outage');
  });
  it('uses persisted quota decisions and surfaces database errors', async () => {
    const f = fixture(true); expect(await f.store.consumeApiQuota(owner, 'attempt')).toBe(true);
    expect(f.rpc).toHaveBeenCalledWith('consume_api_quota', { owner_id: owner, quota_action: 'attempt' });
    f.rpc.mockResolvedValue({ data: false, error: null });
    expect(await f.store.consumeApiQuota(owner, 'submit')).toBe(false);
  });
  it('rejects PostgREST filter injection through user ids', () => {
    expect(() => new SupabaseStore('service', { url: 'https://example.supabase.co', serviceKey: 'test', userId: 'x,role.eq.attempt' })).toThrow('Invalid userId');
  });
});

describe('auth session lifecycle', () => {
  it('returns anonymous credentials and surfaces signup failures', async () => {
    const f = fixture();
    const session = { access_token: 'access', refresh_token: 'refresh', expires_at: 123 };
    const signInAnonymously = vi.fn().mockResolvedValue({ data: { session }, error: null });
    (f.store as any).authClient = () => ({ auth: { signInAnonymously } });
    expect(await f.store.createAnonymousSession()).toEqual(session);
    signInAnonymously.mockResolvedValue({ data: {}, error: { status: 429, message: 'rate limited' } });
    await expect(f.store.createAnonymousSession()).rejects.toMatchObject({ statusCode: 429 });
  });
  it('rotates refresh credentials and treats invalid refresh as unauthorized', async () => {
    const f = fixture(); const session = { access_token: 'new', refresh_token: 'rotated', expires_at: 456 };
    const refreshSession = vi.fn().mockResolvedValue({ data: { session }, error: null });
    (f.store as any).authClient = () => ({ auth: { refreshSession } });
    expect(await f.store.refreshSession('old')).toEqual(session);
    expect(refreshSession).toHaveBeenCalledWith({ refresh_token: 'old' });
    refreshSession.mockResolvedValue({ data: {}, error: { status: 400, message: 'invalid refresh' } });
    await expect(f.store.refreshSession('bad')).rejects.toMatchObject({ statusCode: 401 });
  });
});

it('only changes submission failures while the attempt is still mutable', async () => {
 const f = fixture([{id:'clip'}]); expect(await f.store.updateSubmissionFailure('clip', 'invalid', {reason:'bad'})).toBe(true);
 expect(f.builder.eq).toHaveBeenCalledWith('user_id', owner);
 expect(f.builder.in).toHaveBeenCalledWith('processing_status', ['pending','processing','tracking','invalid','error']);
 const completed = fixture([]); expect(await completed.store.updateSubmissionFailure('clip','error','late')).toBe(false);
});

it('scopes history before pagination and uses the atomic completion operation', async () => {
  const f = fixture([]);
  await f.store.listAttemptEvaluationsForSkill('golf-iron-swing');
  expect(f.builder.eq).toHaveBeenCalledWith('pose_extractions.video_clips.user_id', owner);
  const payload = { poseExtractionId: 'extraction', referenceBandId: 'band', diffs: {}, coachOutput: {}, feedbackText: 'feedback' } as any;
  await f.store.completeAttemptEvaluation(payload);
  expect(f.rpc).toHaveBeenCalledWith('complete_attempt_evaluation', { payload });
});
