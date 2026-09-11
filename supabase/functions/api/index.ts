import { SupabaseStore, QueueStore } from 'supabase-client';
import { buildServer } from '../../../api/src/server.ts';
import { createEdgeHandler } from '../../../api/src/edgeHandler.ts';
import { requiredEnv, storeConfig } from '../_shared/environment.ts';

const backend = storeConfig();
const workerSecret = requiredEnv('COACH_WORKER_SECRET');
const handler = createEdgeHandler({
  auth: new SupabaseStore('service', backend),
  createServer: userId => buildServer(
    new SupabaseStore('service', { ...backend, userId, abortSignal: AbortSignal.timeout(60_000) }),
    new QueueStore(backend), { hosted: true },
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
