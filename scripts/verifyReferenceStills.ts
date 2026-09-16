import { referencePresentation } from 'skill-registry';
// Checks that every skill's primary reference clip has a signable skeleton
// still for each of its key-frame phases, at the path the API reads today.
// READ-ONLY: it signs URLs and writes nothing.
//
//   npm run verify-reference-stills --workspace scripts
//
// Why this exists. The results card's REFERENCE panel shows "Not detected"
// whenever `api/src/media.ts` cannot sign
// `rendered-frames/<skill>/<extractionId>/<phase>.<ext>` for the primary
// reference clip's latest extraction. Nothing else notices: the API returns
// 200 with a null URL by design, and hostedAcceptance.ts only checks the
// athlete's own stills. On 2026-09-12 basketball and golf both lost every
// reference still because `renderedFramePath` moved from `.png` to `.jpg`
// while the objects in storage stayed `.png`. Tennis looked fine only because
// it was ingested after the change. Recovery is `npm run render-frames <skill>`.
//
// Run it after anything that touches `renderedFramePath`, re-extracts a
// reference clip, or changes which clip is primary.
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { displayReferenceClip, loadSkill, listSkillIds } from 'skill-registry';
import { SupabaseStore, RENDERED_FRAMES_BUCKET, renderedFramePath, type SkillId } from 'supabase-client';
import { loadStorageInventory, staleReferenceStills } from './storageInventory';

/** Signed URLs are thrown away immediately; any positive TTL works. */
const THROWAWAY_SIGNED_URL_TTL_SECONDS = 60;

export interface ReferenceStillsVerdict {
  ok: boolean;
  /** Storage paths the API would try to sign and could not. */
  missing: string[];
  /** Stills that exist but were rendered from a different frame than the
   * current key frame (see storageInventory.ts's staleReferenceStills). */
  stale: string[];
}

export function referenceStillsVerdict(
  skill: SkillId,
  extractionId: string,
  phases: Record<string, number>,
  signed: Map<string, string | null>,
  stalePaths: Set<string> = new Set(),
): ReferenceStillsVerdict {
  const expected = Object.keys(phases).map((phase) => renderedFramePath(skill, extractionId, phase));
  const missing = expected.filter((p) => !signed.get(p));
  const stale = expected.filter((p) => signed.get(p) && stalePaths.has(p));
  // No key frames means the app has nothing to show either; never pass vacuously.
  return { ok: expected.length > 0 && missing.length === 0 && stale.length === 0, missing, stale };
}

async function main(): Promise<void> {
  const store = new SupabaseStore('service');
  const stalePaths = new Set(staleReferenceStills(loadStorageInventory()).map((still) => still.name));
  let failures = 0;

  for (const skill of listSkillIds()) {
    // The clip the app actually shows, which a skill may name explicitly
    // (displayReferenceLabel) - checking the oldest row instead would verify
    // stills nobody is served.
    const clip = await displayReferenceClip(store, skill, loadSkill(skill).displayReferenceLabel);
    if (!clip) {
      const declared = loadSkill(skill).displayReferenceLabel;
      if (declared !== undefined) {
        // Declared and missing is a content error, not unfinished content:
        // the API serves NO reference for this skill until it is fixed.
        console.log(`FAIL  ${skill}: displayReferenceLabel "${declared}" matches no reference clip`);
        failures++;
        continue;
      }
      // A skill with no reference clips yet is unfinished content, not
      // drifted storage - reported, not failed.
      console.log(`SKIP  ${skill}: no reference clip`);
      continue;
    }
    const extraction = await store.getLatestPoseExtractionSummary(clip.id);
    if (!extraction) {
      console.log(`FAIL  ${skill}: primary reference clip ${clip.label ?? clip.id} has no extraction`);
      failures++;
      continue;
    }
    const { phases, renderId } = referencePresentation(extraction.id, extraction.key_frames);
    const paths = Object.keys(phases).map((phase) => renderedFramePath(skill, renderId, phase));
    const signed = await store.createSignedUrls(RENDERED_FRAMES_BUCKET, paths, THROWAWAY_SIGNED_URL_TTL_SECONDS);
    const verdict = referenceStillsVerdict(skill, renderId, phases, signed, stalePaths);

    if (verdict.ok) {
      console.log(`OK    ${skill}: ${paths.length}/${paths.length} stills (${clip.label}, extraction ${extraction.id})`);
    } else {
      failures++;
      const detail = paths.length === 0 ? 'extraction has no key frames'
        : [verdict.missing.length > 0 && `missing ${verdict.missing.join(', ')}`, verdict.stale.length > 0 && `not rendered from the current key frame: ${verdict.stale.join(', ')}`].filter(Boolean).join('; ');
      console.log(`FAIL  ${skill}: ${detail} - recover with "npm run render-frames ${skill}"`);
    }
  }

  process.exitCode = failures > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
