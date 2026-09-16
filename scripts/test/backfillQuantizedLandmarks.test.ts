import { describe, expect, it } from 'vitest';
import { quantizeLandmarks, type FrameLandmarks } from 'pipeline';
import { verdictFor } from '../backfillQuantizedLandmarks';

const noisy: FrameLandmarks[] = [
  { frameIdx: 0, timestampMs: 0, detected: true, image: [[0.4761158525943756, 0.3124930262565613, -0.24232466518878937, 0.9994003772735596]], world: [[0.123456789, -0.987654321, 0.5]] },
];
const stable = () => ({ side: 'right', phases: { setup: 1, release: 4 } });

describe('verdictFor', () => {
  it('writes a row whose analysis is unchanged by rounding', () => {
    expect(verdictFor(noisy, stable)).toEqual({ verdict: 'write' });
  });

  it('skips a row that is already rounded, so the backfill is re-runnable', () => {
    expect(verdictFor(quantizeLandmarks(noisy), stable)).toEqual({ verdict: 'already-quantized' });
  });

  // Rounding is only safe while it changes nothing that was measured.
  it('refuses a row whose phases move', () => {
    let call = 0;
    const verdict = verdictFor(noisy, () => (call++ === 0 ? { side: 'right', phases: { setup: 1 } } : { side: 'right', phases: { setup: 2 } }));
    expect(verdict).toEqual({ verdict: 'refused', reason: 'phases {"setup":1} -> {"setup":2}' });
  });

  it('refuses a row whose side flips', () => {
    let call = 0;
    const verdict = verdictFor(noisy, () => (call++ === 0 ? { side: 'right', phases: {} } : { side: 'left', phases: {} }));
    expect(verdict).toEqual({ verdict: 'refused', reason: 'side right -> left' });
  });
});
