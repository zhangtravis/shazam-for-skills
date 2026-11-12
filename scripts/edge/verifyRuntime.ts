// Run with Deno against generated deployment artifacts; no live credentials.
// Stub only network boundaries, so Fastify's actual Deno compatibility and
// the bundled skill definitions are exercised together.
Deno.env.set('SUPABASE_URL', 'https://example.supabase.co');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'server-test-key');
Deno.env.set('SUPABASE_ANON_KEY', 'public-test-key');
Deno.env.set('COACH_WORKER_SECRET', 'test-worker-secret');
Deno.env.set('ANTHROPIC_API_KEY', 'test-provider-key');
Deno.env.set('TRACKER_CALLBACK_SECRET', 'test-callback-secret');
let handler: (request: Request) => Promise<Response>;
const pending: Promise<unknown>[] = [];
Object.defineProperty(Deno, 'serve', { value: (fn: typeof handler) => { handler = fn; } });
Object.assign(globalThis, { EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } });
// Every RPC the worker makes is recorded, not just answered: the bundle can
// call the wrong function name and still look healthy from the outside, which
// is exactly how the pgmq_public read bug reached production (the worker
// returned 202 on every wake-up and drained nothing).
const rpcCalls: string[] = [];
globalThis.fetch = async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes('/auth/v1/user')) return Response.json({ id: '00000000-0000-4000-8000-000000000001' });
  // The tracker callback's attempt lookup: no such attempt.
  if (url.includes('/rest/v1/video_clips?')) return Response.json([]);
  const rpc = url.match(/\/rest\/v1\/rpc\/([a-z_]+)/)?.[1];
  if (rpc) {
    rpcCalls.push(rpc);
    return Response.json([]);
  }
  throw new Error(`Unexpected network request in runtime verification: ${url}`);
};
await import('../../supabase/functions/api/dist/index.js');
for (const route of ['/health', '/v1/skills/golf-iron-swing/content', '/v1/skills/basketball-free-throw/content']) {
  const response = await handler!(new Request(`https://example.supabase.co/functions/v1/api${route}`, { headers: { authorization: 'Bearer test-token' } }));
  if (response.status !== 200) throw new Error(`${route}: ${response.status} ${await response.text()}`);
  const data = await response.json();
  if (route.endsWith('/content') && (!data.definition || !data.phaseOrder.length)) throw new Error('Bundled skill content missing');
  console.log(`PASS ${route}`);
}
// The tracker callback has no user session. Its constant-time secret check
// (Web Crypto) and the service-role server it reaches run here as deployed.
const trackerCallback = (secret: string) => handler!(new Request('https://example.supabase.co/functions/v1/api/v1/internal/tracker-callback', {
  method: 'POST', headers: { 'x-tracker-secret': secret, 'content-type': 'application/json' },
  body: JSON.stringify({ clipId: '00000000-0000-4000-8000-000000000002', status: 'ok', trackerVersion: 'v', gpuSeconds: 1 }),
}));
const wrongSecret = await trackerCallback('wrong-secret');
if (wrongSecret.status !== 401) throw new Error(`Tracker callback accepted a wrong secret: ${wrongSecret.status}`);
const unknownAttempt = await trackerCallback('test-callback-secret');
const unknownBody = await unknownAttempt.text();
// The route's own 404, not Fastify's "route not found".
if (unknownAttempt.status !== 404 || !unknownBody.includes('no such attempt')) throw new Error(`Tracker callback: ${unknownAttempt.status} ${unknownBody}`);
console.log('PASS tracker callback secret and service-role lookup');
// An encoded path character must never reach Fastify's decoded router past the
// raw-path quota meter (a submit%2Dvideo once reached the GPU route unmetered).
const encoded = await handler!(new Request('https://example.supabase.co/functions/v1/api/v1/attempts/x/submit%2Dvideo', {
  method: 'POST', headers: { authorization: 'Bearer test-token' },
}));
if (encoded.status !== 400) throw new Error(`Encoded path was not refused: ${encoded.status}`);
console.log('PASS encoded path refused before metering');
await import('../../supabase/functions/coach-worker/dist/index.js');
const denied = await handler!(new Request('https://example.supabase.co/coach-worker', { method: 'POST' }));
if (denied.status !== 401) throw new Error('Worker accepted unauthenticated call');
const accepted = await handler!(new Request('https://example.supabase.co/coach-worker', { method: 'POST', headers: { authorization: 'Bearer test-worker-secret' } }));
if (accepted.status !== 202) throw new Error('Worker rejected internal wake-up');
// The 202 above is returned BEFORE any work happens, so it proves only that
// the secret check passed. These are what prove the worker actually reached
// the queue: a rejected background task means the wake-up did nothing.
const settled = await Promise.allSettled(pending);
const rejected = settled.filter((entry) => entry.status === 'rejected');
if (rejected.length > 0) throw new Error(`Worker background task failed: ${(rejected[0] as PromiseRejectedResult).reason}`);
if (!rpcCalls.includes('queue_read')) throw new Error(`Worker never read the queue; RPCs called: ${rpcCalls.join(', ') || 'none'}`);
console.log('PASS private worker and empty-queue invocation');
