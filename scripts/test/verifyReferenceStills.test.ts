import { describe, expect, it } from 'vitest';

import { referenceStillsVerdict } from '../verifyReferenceStills.js';

const EXTRACTION = 'c0ffb60f-9976-4af5-b4bf-0a6c5da2470d';
const PHASES = { setup: 65, dip: 94, release: 116, followThrough: 123 };

function signedFor(paths: string[]): Map<string, string> {
  return new Map(paths.map((p) => [p, `https://signed.example/${p}`]));
}

describe('referenceStillsVerdict', () => {
  it('passes when every key-frame phase has a signable still', () => {
    const paths = Object.keys(PHASES).map((phase) => `basketball-free-throw/${EXTRACTION}/${phase}.jpg`);
    const verdict = referenceStillsVerdict('basketball-free-throw', EXTRACTION, PHASES, signedFor(paths));
    expect(verdict).toEqual({ ok: true, missing: [], stale: [] });
  });

  // 2026-09-15: re-analysis moved tennis backhand's key frames; its stills
  // still showed the old frames, and existence alone looked fine.
  it('fails a still that exists but was rendered from a different frame', () => {
    const paths = Object.keys(PHASES).map((phase) => `basketball-free-throw/${EXTRACTION}/${phase}.jpg`);
    const verdict = referenceStillsVerdict('basketball-free-throw', EXTRACTION, PHASES, signedFor(paths), new Set([paths[1]!]));
    expect(verdict).toEqual({ ok: false, missing: [], stale: [paths[1]] });
  });

  it('reports every phase whose still is missing at the current path convention', () => {
    // The 2026-09-12 regression: stills existed as .png, readers moved to .jpg.
    const verdict = referenceStillsVerdict('basketball-free-throw', EXTRACTION, PHASES, new Map());
    expect(verdict.ok).toBe(false);
    expect(verdict.missing).toEqual([
      `basketball-free-throw/${EXTRACTION}/setup.jpg`,
      `basketball-free-throw/${EXTRACTION}/dip.jpg`,
      `basketball-free-throw/${EXTRACTION}/release.jpg`,
      `basketball-free-throw/${EXTRACTION}/followThrough.jpg`,
    ]);
  });

  it('flags a partial set, not just a fully missing one', () => {
    const verdict = referenceStillsVerdict(
      'basketball-free-throw',
      EXTRACTION,
      PHASES,
      signedFor([`basketball-free-throw/${EXTRACTION}/setup.jpg`]),
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.missing).toHaveLength(3);
  });

  it('fails an extraction with no key frames rather than calling it verified', () => {
    // Zero phases would otherwise pass vacuously while the app renders no stills at all.
    const verdict = referenceStillsVerdict('basketball-free-throw', EXTRACTION, {}, new Map());
    expect(verdict).toEqual({ ok: false, missing: [], stale: [] });
  });
});
