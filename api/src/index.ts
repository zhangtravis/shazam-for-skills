import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { buildServer } from './server.js';
import { trackerConfigFromEnv } from './trackerClient.js';

// Reuses scripts/.env rather than requiring a second copy of the same
// SUPABASE_URL/SUPABASE_SECRET_KEY - one place to rotate credentials, same
// pattern devtools/review already uses.
const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const PORT = Number(process.env.API_PORT) || 8787;
// 0.0.0.0 rather than the loopback-only default - a phone on the same LAN
// needs to reach this, not just this laptop (see app/'s own README for the
// LAN-IP setup this mirrors from v1).
const HOST = process.env.API_HOST || '0.0.0.0';

// Server tracking is hosted-only (routes/attemptTracking.ts); the local
// server still authenticates its callback route before refusing it.
const app = buildServer(undefined, undefined, { trackerConfig: trackerConfigFromEnv(process.env) });

app
  .listen({ port: PORT, host: HOST })
  .then(() => app.log.info(`api listening on http://${HOST}:${PORT}`))
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
