import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';

/**
 * Delete-my-data (docs/PRIVACY.md). A POST, not a DELETE, so the hosted edge
 * function needs no change to its method allowlist (`edgeHandler.ts`'s
 * `ALLOWED_METHODS`).
 *
 * Hosted only, in practice: `store` here is always the per-request instance
 * `supabase/functions/api/index.ts` builds with the caller's verified
 * anonymous-auth id already bound - `edgeHandler.ts`'s `authorize()` runs
 * first and 401s before this route is ever reached, so by the time this
 * handler runs in production `store` always has an owner. See
 * `SupabaseStore.deleteAllDataForUser`'s own doc comment for why the method
 * takes no id argument. Locally there is no such caller (no auth boundary
 * exists at all - see server.ts's own comment), so this maps the resulting
 * "requires an owner" error to a clean 401 rather than a raw 500.
 */
export function registerAccountRoutes(app: FastifyInstance, store: SupabaseStore): void {
  app.post('/v1/me/delete-data', async (_req, reply) => {
    try {
      return reply.send(await store.deleteAllDataForUser());
    } catch (err) {
      if (err instanceof Error && err.message.includes('requires an owner')) {
        return reply.code(401).send({ error: 'Authentication required' });
      }
      throw err;
    }
  });
}
