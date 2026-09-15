import { describe, expect, it } from 'vitest';
import { referencePresentation } from '../src/referencePresentation';
const id = '65b1c2c5-e42d-44e7-b3a0-1c310e77c809';
describe('reviewed reference presentation', () => {
  it('keeps all forehand phases inside the same continuous shot', () => {
    const result = referencePresentation(id, { ready: 8, backswingTop: 20, contact: 213, finish: 219 });
    expect(result.phases).toEqual({ ready: 20, backswingTop: 50, contact: 179, finish: 219 });
    expect(result.renderId).not.toBe(id);
  });
  it('does not apply reviewed indices to a different or re-extracted clip', () => {
    expect(referencePresentation('another-extraction', { ready: 8 })).toEqual({ renderId: 'another-extraction', phases: { ready: 8 } });
  });
  it('returns independent phase maps so callers cannot corrupt the review', () => {
    referencePresentation(id, {}).phases.ready = 0;
    expect(referencePresentation(id, {}).phases.ready).toBe(20);
  });
});
