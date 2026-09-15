import { describe, it, expect } from 'vitest';
import { detectSwing, type SwingSamples } from '../src/swing';

/** A synthetic swing, sampled `stretch`x more densely for slow motion:
 * still address, a slow backswing, a pause at the top, a fast downswing,
 * a follow-through that rises into a held finish. Hand height is
 * up-positive; x moves with the hands; torso length is constant. */
function swing(stretch: number, { startAtTop = false } = {}): { samples: SwingSamples; truth: Record<string, number> } {
  const keys: [number, number, number][] = [
    // [real-time frame, height, x]
    [0, 0.45, 0.5], [20, 0.45, 0.5], [44, 0.75, 0.3], [50, 0.76, 0.3],
    [58, 0.44, 0.52], [70, 0.70, 0.65], [72, 0.70, 0.65], [100, 0.70, 0.65],
  ];
  const height: number[] = [];
  const x: number[] = [];
  const total = 100 * stretch;
  for (let f = 0; f <= total; f++) {
    const t = f / stretch;
    let k = 0;
    while (k + 1 < keys.length - 1 && keys[k + 1]![0] <= t) k++;
    const [t0, h0, x0] = keys[k]!;
    const [t1, h1, x1] = keys[k + 1]!;
    const u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    // deterministic jitter, the same amplitude at every frame rate
    const jitter = 0.002 * Math.sin(f * 1.7);
    height.push(h0 + (h1 - h0) * u + jitter);
    x.push(x0 + (x1 - x0) * u + jitter);
  }
  const truth = { address: 20 * stretch, top: 50 * stretch, impact: 58 * stretch, finish: 70 * stretch };
  const offset = startAtTop ? 46 * stretch : 0;
  return {
    samples: { height: height.slice(offset), x: x.slice(offset), scale: height.slice(offset).map(() => 0.3) },
    truth: Object.fromEntries(Object.entries(truth).map(([k, v]) => [k, v - offset])),
  };
}

describe('detectSwing', () => {
  it('finds address, top, impact and finish on a real-time swing', () => {
    const { samples, truth } = swing(1);
    const e = detectSwing(samples);
    expect(Math.abs(e.address - truth.address!)).toBeLessThanOrEqual(3);
    expect(Math.abs(e.top - truth.top!)).toBeLessThanOrEqual(3);
    expect(Math.abs(e.impact - truth.impact!)).toBeLessThanOrEqual(2);
    expect(Math.abs(e.finish - truth.finish!)).toBeLessThanOrEqual(4);
    expect(e.addressFound).toBe(true);
  });

  it('finds the same events on the same swing in 8x slow motion - no frame-count constants', () => {
    const { samples, truth } = swing(8);
    const e = detectSwing(samples);
    expect(Math.abs(e.address - truth.address!)).toBeLessThanOrEqual(3 * 8);
    expect(Math.abs(e.top - truth.top!)).toBeLessThanOrEqual(3 * 8);
    expect(Math.abs(e.impact - truth.impact!)).toBeLessThanOrEqual(2 * 8);
    expect(Math.abs(e.finish - truth.finish!)).toBeLessThanOrEqual(4 * 8);
  });

  it('reports no address when the recording starts at the top of the backswing', () => {
    const { samples } = swing(1, { startAtTop: true });
    const e = detectSwing(samples);
    expect(e.addressFound).toBe(false);
    expect(e.address).toBeGreaterThanOrEqual(e.top);
  });

  it('ignores an editing cut - a clip that opens on a previous finish, then cuts to the setup', () => {
    // The shape of a real user upload (attempt fe760770): 10 frames of the
    // hands held high after an earlier swing, then in ONE frame the hands are
    // back at address. That instant drop is far faster than any downswing,
    // and used to be taken as the downswing itself.
    const { samples, truth } = swing(4);
    const head = 10;
    const edited: SwingSamples = {
      height: [...Array(head).fill(0.8), ...samples.height],
      x: [...Array(head).fill(0.3), ...samples.x],
      scale: [...Array(head).fill(0.3), ...samples.scale],
    };
    const e = detectSwing(edited);
    expect(Math.abs(e.top - (truth.top! + head))).toBeLessThanOrEqual(3 * 4);
    expect(Math.abs(e.impact - (truth.impact! + head))).toBeLessThanOrEqual(2 * 4);
    expect(e.addressFound).toBe(true);
    expect(e.address).toBeGreaterThan(head);
  });

  it('ignores a slower gesture before the swing - the downswing is the fastest drop in the clip', () => {
    const { samples, truth } = swing(1);
    // prepend a 30-frame slow raise-and-lower of the hands (a practice motion)
    const pre = Array.from({ length: 30 }, (_, i) => 0.45 + 0.25 * Math.sin((Math.PI * i) / 29));
    const shifted: SwingSamples = {
      height: [...pre, ...samples.height],
      x: [...pre.map(() => 0.5), ...samples.x],
      scale: [...pre.map(() => 0.3), ...samples.scale],
    };
    const e = detectSwing(shifted);
    expect(Math.abs(e.top - (truth.top! + 30))).toBeLessThanOrEqual(3);
    expect(Math.abs(e.impact - (truth.impact! + 30))).toBeLessThanOrEqual(2);
    expect(e.address).toBeGreaterThan(30);
  });
});
