import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { SupabaseStore, QueueStore } from 'supabase-client';
import { processEvaluateJob } from './evaluateJob';
import { runQueueLoop } from './queueLoop';
export { processEvaluateJob, derivePriorFlaws } from './evaluateJob';

async function main() {
  dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', '.env') });
  const store = new SupabaseStore('service');
  const queue = new QueueStore();
  // Local compatibility: hosted functions use the transactional bounded runner.
  // This launcher remains usable before the hosting migrations are applied.
  await runQueueLoop(queue, 'evaluate_jobs', 120, job => processEvaluateJob(store, job as import('./evaluateJob').EvaluateJob, {
    stub: process.env.COACH_STUB === '1', apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.COACH_MODEL,
  }));
}
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error(error); process.exit(1); });
}
