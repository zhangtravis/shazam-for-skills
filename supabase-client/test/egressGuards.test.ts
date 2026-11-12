/**
 * Source-level guards on what the store reads back from `pose_extractions`.
 *
 * `landmarks` is 0.3-3 MB per row, and every accidental full-row read of it -
 * `select('*')`, a bare `.select()` after an insert or update, an RPC that
 * returns the table row - was billed as egress. Before 2026-09-14 that
 * happened ~4,000 times without anything noticing, because the JSON a caller
 * got back looked right. These checks read the query builder chains
 * themselves, so a new leak fails here instead of on the invoice.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { POSE_EXTRACTION_SUMMARY_COLUMNS } from '../src/SupabaseStore';

const source = readFileSync(new URL('../src/SupabaseStore.ts', import.meta.url), 'utf8');

/** Each statement that starts a query on `table`, up to its terminating `;`. */
function chainsOn(table: string): string[] {
  const marker = `from('${table}')`;
  const chains: string[] = [];
  for (let at = source.indexOf(marker); at !== -1; at = source.indexOf(marker, at + marker.length)) {
    chains.push(source.slice(at, source.indexOf(';', at)));
  }
  return chains;
}

/** Every projection a pose_extractions query may use, and why it is safe. */
const ALLOWED_PROJECTIONS = new Set([
  'POSE_EXTRACTION_SUMMARY_COLUMNS', // everything except landmarks
  "'id, landmarks'", // withLandmarks: the one deliberate landmarks read, behind the cache
  'select', // getImageLandmarksAtFrames: server-side JSON-path slices of single frames
  "'id, lastTimestampMs:landmarks->-1->timestampMs'", // getExtractionLastTimestampsMs: one number per row, sliced server-side
  "'id, clip_id, key_frames'", // deleteAllDataForUser
  "'id'", // a write confirming which row it touched
]);

describe('pose_extractions egress guards', () => {
  const chains = chainsOn('pose_extractions');

  it('finds the queries it is guarding', () => {
    expect(chains.length).toBeGreaterThanOrEqual(8);
  });

  it('every query projects explicitly - no select(*), no bare select() returning the row', () => {
    for (const chain of chains) {
      const projections = [...chain.matchAll(/\.select\(([^)]*)\)/g)].map((match) => match[1]!.trim());
      // A write with no select at all returns nothing, which is fine.
      if (projections.length === 0) {
        expect(chain, 'a pose_extractions read with no projection').toMatch(/\.(insert|update|delete)\(/);
        continue;
      }
      for (const projection of projections) {
        expect(ALLOWED_PROJECTIONS, `pose_extractions query selects ${projection || '(everything)'}:\n${chain}`).toContain(projection);
      }
    }
  });

  it('landmarks are read in exactly one place, where the cache sits', () => {
    // The whole column, that is: `landmarks->...` is a JSON-path slice the
    // server cuts down before sending (a timestamp, one frame's points).
    const readsLandmarks = chains.filter((chain) => /select\('[^']*\blandmarks\b(?!->)/.test(chain));
    expect(readsLandmarks).toHaveLength(1);
    // Chunked, never "every id at once": a landmarks response is megabytes
    // per row and 14 at once timed out the statement (2026-09-17).
    expect(readsLandmarks[0]).toContain("in('id', chunk)");
  });

  it('the submit RPC, which returns the whole row, is projected', () => {
    const rpc = source.slice(source.indexOf(".rpc('submit_extraction_and_enqueue'"));
    expect(rpc.slice(0, rpc.indexOf(';'))).toContain('.select(POSE_EXTRACTION_SUMMARY_COLUMNS)');
  });
});

/**
 * The phone seeks each still at `phase_seek_ms`, which `api/` computes from
 * every frame's timestamp at submit time and stores beside the phases. That is
 * what lets `GET /v1/attempts/:id/phase-frames` answer from the summary
 * projection plus single-frame image slices: recomputing a seek time on read
 * would need every frame's timestamp, i.e. the whole landmarks column.
 */
describe('phase-frames egress guard', () => {
  it('the summary projection carries the stored seek times and never landmarks', () => {
    const columns = POSE_EXTRACTION_SUMMARY_COLUMNS.split(',').map((column) => column.trim());
    expect(columns).toContain('phase_seek_ms');
    expect(columns).not.toContain('landmarks');
  });

  it('the route reads the summary and key-frame slices, never a landmarks row', () => {
    const routes = readFileSync(new URL('../../api/src/routes/attemptTracking.ts', import.meta.url), 'utf8');
    const route = routes.split("'/v1/attempts/:id/phase-frames'")[1];
    expect(route, 'phase-frames route not found in api/src/routes/attemptTracking.ts').toBeDefined();
    expect(route).toContain('getLatestPoseExtractionSummary(');
    expect(route).toContain('summary.phase_seek_ms');
    expect(route).toContain('getImageLandmarksAtFrames(');
    // The store methods that return `landmarks` (see withLandmarks).
    expect(route).not.toMatch(/getLatestPoseExtraction\(|getPoseExtractionById\(|getLatestPoseExtractionsForSkill\(/);
    expect(route).not.toContain('.landmarks');
  });
});
