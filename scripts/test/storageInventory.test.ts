import { describe, expect, it } from 'vitest';
import { presentServedStills } from '../pruneStorage';
import { deadObjects, parseLinkedQueryOutput, servedStillPaths, staleReferenceStills, type StorageInventory } from '../storageInventory';

// 65b1c2c5... is tennis-forehand's reviewed reference extraction
// (skill-registry/src/referencePresentation.ts): api/ serves it from a
// `-review-v1` folder with reviewed phases, not from its own id.
const REVIEWED = '65b1c2c5-e42d-44e7-b3a0-1c310e77c809';
const ATTEMPT = '11111111-1111-1111-1111-111111111111';
const BACKHAND = '6885511b-ce30-4b86-9526-0bec03a3497c';

function inventory(stills: string[], videos: StorageInventory['videos'] = []): StorageInventory {
  return {
    stills: stills.map((name) => ({ name, bytes: 100_000, frame: null })),
    videos,
    servedExtractions: [
      { id: REVIEWED, skill: 'tennis-forehand', role: 'reference', keyFrames: { ready: 8, backswingTop: 20, contact: 213, finish: 219 } },
      { id: ATTEMPT, skill: 'golf-iron-swing', role: 'attempt', keyFrames: { address: 3, top: 40 } },
      { id: BACKHAND, skill: 'tennis-backhand-one-handed', role: 'reference', keyFrames: { ready: 4, contact: 25 } },
    ],
  };
}

describe('servedStillPaths', () => {
  it('builds attempt paths from the extraction id and reviewed references from their render id', () => {
    const served = servedStillPaths(inventory([]).servedExtractions);
    expect(served).toContain(`golf-iron-swing/${ATTEMPT}/top.jpg`);
    expect(served).toContain(`tennis-forehand/${REVIEWED}-review-v1/contact.jpg`);
    expect(served).not.toContain(`tennis-forehand/${REVIEWED}/contact.jpg`);
  });
});

describe('deadObjects', () => {
  // The exact production mistake: a hand-written rule compared the folder
  // name to extraction ids, called the reviewed folder an orphan, and the
  // reviewed stills were deleted.
  it('never treats a reviewed render folder as dead', () => {
    const dead = deadObjects(inventory([`tennis-forehand/${REVIEWED}-review-v1/ready.jpg`]));
    expect(dead.stills).toEqual([]);
  });

  it('finds the render a review replaced, superseded extractions, old formats and deleted rows', () => {
    const dead = deadObjects(inventory([
      `tennis-forehand/${REVIEWED}/ready.jpg`,
      `golf-iron-swing/${ATTEMPT}/top.png`,
      'golf-iron-swing/22222222-2222-2222-2222-222222222222/top.jpg',
      `golf-iron-swing/${ATTEMPT}/finish.jpg`,
      `golf-iron-swing/${ATTEMPT}/address.jpg`,
    ]));
    expect(dead.stills.map((still) => still.name)).toEqual([
      `tennis-forehand/${REVIEWED}/ready.jpg`,
      `golf-iron-swing/${ATTEMPT}/top.png`,
      'golf-iron-swing/22222222-2222-2222-2222-222222222222/top.jpg',
      `golf-iron-swing/${ATTEMPT}/finish.jpg`,
    ]);
  });

  it('finds videos no clip row points at, and keeps the rest', () => {
    const dead = deadObjects(inventory([], [
      { name: 'golf-iron-swing/reference/a.mp4', bytes: 5_000_000, hasClipRow: true },
      { name: 'golf-iron-swing/attempt/devtool-live-1.mp4', bytes: 2_000_000, hasClipRow: false },
    ]));
    expect(dead.videos).toEqual([{ name: 'golf-iron-swing/attempt/devtool-live-1.mp4', bytes: 2_000_000 }]);
    expect(dead.bytes).toBe(2_000_000);
  });
});

describe('staleReferenceStills', () => {
  const withFrames = (entries: Array<[string, string | null]>) => ({
    ...inventory([]), stills: entries.map(([name, frame]) => ({ name, bytes: 1, frame })),
  });

  // The 2026-09-15 defect: re-analysis moved backhand contact 48 -> 25 and the
  // still kept showing frame 48.
  it('flags a reference still rendered from a frame that is no longer the key frame', () => {
    const stale = staleReferenceStills(withFrames([
      [`tennis-backhand-one-handed/${BACKHAND}/contact.jpg`, '48'],
      [`tennis-backhand-one-handed/${BACKHAND}/ready.jpg`, '4'],
    ]));
    expect(stale).toEqual([{ name: `tennis-backhand-one-handed/${BACKHAND}/contact.jpg`, renderedFrame: '48', keyFrame: 25 }]);
  });

  it('flags a reference still with no recorded frame, since nothing proves it is current', () => {
    expect(staleReferenceStills(withFrames([[`tennis-backhand-one-handed/${BACKHAND}/ready.jpg`, null]]))).toHaveLength(1);
  });

  it('checks reviewed references against their reviewed frames, and ignores attempts', () => {
    expect(staleReferenceStills(withFrames([
      [`tennis-forehand/${REVIEWED}-review-v1/contact.jpg`, '179'],
      [`golf-iron-swing/${ATTEMPT}/top.jpg`, null],
    ]))).toEqual([]);
  });
});

describe('presentServedStills', () => {
  it('is what a prune must preserve: served paths that actually exist', () => {
    const present = presentServedStills(inventory([`golf-iron-swing/${ATTEMPT}/top.jpg`, `golf-iron-swing/${ATTEMPT}/top.png`]));
    expect([...present]).toEqual([`golf-iron-swing/${ATTEMPT}/top.jpg`]);
  });
});

// The CLI answers with an error payload instead of rows when its
// per-invocation temp login role fails auth - which happens when another
// session runs the CLI at the same moment (the deploy's migration step
// already retries for this reason). Reading `.rows[0]` of that payload threw
// "Cannot read properties of undefined (reading '0')" at a caller who had no
// way to know the query never ran (hit on 2026-09-15, running
// verify-reference-stills during a deploy).
describe('parseLinkedQueryOutput', () => {
  // The CLI has two success shapes, and which one you get depends on where it
  // runs: piped (an agent, a script) it wraps the rows in an anti-injection
  // envelope, and in a terminal it prints the bare array. Only handling the
  // envelope made a healthy query read as "returned no rows" for a human
  // running the same command by hand (2026-09-16).
  it('returns the rows of a successful query, wrapped in the anti-injection envelope', () => {
    const rows = parseLinkedQueryOutput<{ ok: number }>('{"boundary":"x","rows":[{"ok":1}],"warning":"..."}');
    expect(rows).toEqual([{ ok: 1 }]);
  });

  it('returns the rows when the CLI prints them as a bare array', () => {
    const rows = parseLinkedQueryOutput<{ ok: number }>('[{"ok":1},{"ok":2}]');
    expect(rows).toEqual([{ ok: 1 }, { ok: 2 }]);
  });

  it('accepts an empty result in either shape', () => {
    expect(parseLinkedQueryOutput('[]')).toEqual([]);
    expect(parseLinkedQueryOutput('{"rows":[]}')).toEqual([]);
  });

  it('throws the CLI\'s own message when the query did not run', () => {
    const payload = '{"_tag":"Error","error":{"code":"LegacyDbQueryUnexpectedStatusError","message":"unexpected status 400"}}';
    expect(() => parseLinkedQueryOutput(payload)).toThrow(/LegacyDbQueryUnexpectedStatusError|unexpected status 400/);
  });

  it('names the transient cause when the CLI could not authenticate', () => {
    const payload = '{"_tag":"Error","error":{"message":"failed to initialise login role: permission denied"}}';
    expect(() => parseLinkedQueryOutput(payload)).toThrow(/another session|retry/i);
  });

  it('throws on output that is not JSON at all rather than returning undefined', () => {
    expect(() => parseLinkedQueryOutput('Initialising login role...\n<html>502</html>')).toThrow(/not JSON|502/);
  });
});

it('preserves clean companion images for attempts and reviewed references during pruning',()=>{
 const paths=[`golf-iron-swing/${ATTEMPT}/top.clean.jpg`,`tennis-forehand/${REVIEWED}-review-v1/contact.clean.jpg`];
 expect(deadObjects(inventory(paths)).stills).toEqual([]);
 expect([...presentServedStills(inventory(paths))]).toEqual(paths);
});
