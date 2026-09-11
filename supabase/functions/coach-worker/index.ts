import { SupabaseStore, QueueStore } from 'supabase-client';
import { runOneEvaluateJob, EVALUATE_DEADLINE_MS } from '../../../workers/src/evaluateJob.ts';
import { requiredEnv, storeConfig } from '../_shared/environment.ts';

const workerSecret = requiredEnv('COACH_WORKER_SECRET');
const apiKey = requiredEnv('ANTHROPIC_API_KEY');

Deno.serve(request => {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  if (request.headers.get('authorization') !== `Bearer ${workerSecret}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // Acknowledge promptly, but queue visibility—not this HTTP response—owns
  // recovery. Never trust a client-supplied extraction id or coaching payload.
  const signal = AbortSignal.timeout(EVALUATE_DEADLINE_MS);
  const backend = storeConfig(signal);
  EdgeRuntime.waitUntil(runOneEvaluateJob(
    new SupabaseStore('service', backend), new QueueStore(backend),
    { apiKey, model: Deno.env.get('COACH_MODEL') || undefined, signal },
  ).then(result => console.log('Coaching job', result))
    .catch(error => console.error('Coaching invocation failed; job remains recoverable', error)));
  return Response.json({ accepted: true }, { status: 202 });
});
