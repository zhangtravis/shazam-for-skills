// Deletes Storage objects no request can reach. DRY RUN BY DEFAULT.
//
//   npm run prune-storage --workspace scripts            # list what would go
//   npm run prune-storage --workspace scripts -- --apply # delete it
//
// "Unreachable" comes from scripts/storageInventory.ts, which derives it from
// the same path functions api/ signs with. After deleting, the inventory is
// read again and the run fails loudly if any still api/ serves went missing.
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RENDERED_FRAMES_BUCKET, SupabaseStore, VIDEO_CLIPS_BUCKET } from 'supabase-client';
import { deadObjects, loadStorageInventory, servedStillPaths, type StorageInventory } from './storageInventory';

/** Served stills that exist in storage. A prune must never shrink this set. */
export function presentServedStills(inventory: StorageInventory): Set<string> {
  const served = servedStillPaths(inventory.servedExtractions);
  return new Set(inventory.stills.map((still) => still.name).filter((name) => served.has(name)));
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const before = loadStorageInventory();
  const dead = deadObjects(before);

  for (const { name, bytes } of [...dead.stills, ...dead.videos]) console.log(`  ${(bytes / 1024).toFixed(0).padStart(7)} KB  ${name}`);
  console.log(`${dead.stills.length} unreachable still(s), ${dead.videos.length} orphan video(s), ${(dead.bytes / 1024 / 1024).toFixed(1)} MB`);
  if (!apply || dead.bytes === 0) {
    if (!apply && dead.bytes > 0) console.log('Dry run. Re-run with --apply to delete.');
    return;
  }

  const store = new SupabaseStore('service');
  const servedBefore = presentServedStills(before);
  const removed = await store.deleteObjects(RENDERED_FRAMES_BUCKET, dead.stills.map((still) => still.name))
    + await store.deleteObjects(VIDEO_CLIPS_BUCKET, dead.videos.map((video) => video.name));

  const after = loadStorageInventory();
  const lost = [...servedBefore].filter((name) => !presentServedStills(after).has(name));
  if (lost.length > 0) throw new Error(`prune removed stills api/ serves: ${lost.join(', ')}`);
  console.log(`Removed ${removed} object(s); every served still is still present (${servedBefore.size}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
