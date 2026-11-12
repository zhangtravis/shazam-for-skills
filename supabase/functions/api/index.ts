import { SupabaseStore, QueueStore } from 'supabase-client';
import { buildServer } from '../../../api/src/server.ts';
import { createEdgeHandler } from '../../../api/src/edgeHandler.ts';
import { trackerConfigFromEnv } from '../../../api/src/trackerClient.ts';
import { requiredEnv, storeConfig } from '../_shared/environment.ts';

const REQUEST_TIMEOUT_MS = 60_000;
const backend = storeConfig();
const workerSecret = requiredEnv('COACH_WORKER_SECRET');
// Optional on purpose: unset tracker settings make only the tracking routes
// answer 503 with their names, instead of failing every route at startup.
const trackerConfig = trackerConfigFromEnv(Deno.env.toObject());
const handler = createEdgeHandler({
  trackerCallbackSecret: trackerConfig.callbackSecret,
  // No user session: reads with the service role, writes as the attempt's
  // owner, both bounded by one request deadline.
  createCallbackServer: () => {
    const abortSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const service = new SupabaseStore('service', { ...backend, abortSignal });
    return buildServer(service, new QueueStore(backend), {
      hosted: true, trackerConfig, callbackStore: service,
      createOwnerStore: userId => new SupabaseStore('service', { ...backend, userId, abortSignal }),
    });
  },
  auth: new SupabaseStore('service', backend),
  createServer: userId => buildServer(
    new SupabaseStore('service', { ...backend, userId, abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    new QueueStore(backend), { hosted: true, trackerConfig },
  ),
  allowedOrigins: (Deno.env.get('API_ALLOWED_ORIGINS') ?? '').split(',').map(value => value.trim()).filter(Boolean),
  waitUntil: task => EdgeRuntime.waitUntil(task),
  wakeWorker: async () => {
    const response = await fetch(`${backend.url}/functions/v1/coach-worker`, {
      method: 'POST', headers: { authorization: `Bearer ${workerSecret}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Worker wake-up returned ${response.status}`);
  },
});
Deno.serve(handler);
