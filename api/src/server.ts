import { registerAttemptTrackingRoutes, type TrackingOptions } from './routes/attemptTracking.js';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { SupabaseStore, QueueStore } from 'supabase-client';
import { registerAttemptRoutes } from './routes/attempts.js';
import { registerSkillRoutes } from './routes/skills.js';
import { registerReferenceRoutes } from './routes/referenceClips.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerClassifyRoutes } from './routes/classify.js';
import { registerAttemptFrameRoutes } from './routes/attemptFrames.js';

/**
 * App factory, separated from index.ts's listen() call so tests can build
 * an instance and use Fastify's own `inject()` - no real server/port needed
 * to exercise a route.
 *
 * No auth middleware anywhere in here - see
 * docs/decisions/0010-api-workers-interim-scope.md. CORS is wide open for
 * the same reason (this only ever runs on a developer's own machine today).
 */
export interface ServerOptions extends TrackingOptions {}

export function buildServer(store: SupabaseStore = new SupabaseStore('service'), queue: QueueStore = new QueueStore(), options: ServerOptions = {}): FastifyInstance {
  // Fastify's 1 MiB default body limit stays the server-wide rule. Two
  // routes legitimately need more and raise it for themselves - see
  // routes/attempts.ts's SUBMIT_EXTRACTION_BODY_LIMIT_BYTES and
  // routes/classify.ts's CLASSIFY_BODY_LIMIT_BYTES.
  const app = Fastify({ logger: !options.hosted && process.env.NODE_ENV !== 'test' });

  if (!options.hosted) app.register(cors, { origin: true });

  app.get('/health', async () => ({ ok: true }));

  registerAttemptRoutes(app, store, queue, options);
  registerAttemptTrackingRoutes(app, store, queue, options);
  registerSkillRoutes(app, store);
  registerReferenceRoutes(app, store);
  registerAccountRoutes(app, store);
  registerClassifyRoutes(app, store);
  registerAttemptFrameRoutes(app, store);

  return app;
}
