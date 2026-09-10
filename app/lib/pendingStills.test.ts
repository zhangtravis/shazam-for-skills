import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Landmark } from 'pipeline';

// An in-memory stand-in for expo-file-system's sync Directory/File API. Real
// enough to exercise the directory layout - which is the thing that can be
// wrong - without a filesystem.
const tree = new Map<string, string>();
const dirs = new Set<string>();
// Records every Directory's constructor args, so tests can assert the root
// pending-stills directory is actually built from Paths.document (survives
// a restart) rather than Paths.cache (OS-reclaimable) - the whole point of
// this module. Mirrors the regression guard in overlayRender.test.ts, which
// asserts the opposite direction (cache, not document). Variable name must
// start with "mock" - vitest hoists vi.mock() above this file's imports and
// only allows referencing "mock"-prefixed bindings from inside the factory.
const mockDirectoryCalls: unknown[][] = [];

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(...parts: Array<{ uri: string } | string>) {
      mockDirectoryCalls.push(parts);
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/').replace(/\/+/g, '/');
    }
    get name() { return this.uri.split('/').filter(Boolean).pop() ?? ''; }
    get exists() { return dirs.has(this.uri); }
    create() { dirs.add(this.uri); }
    delete() {
      dirs.delete(this.uri);
      for (const key of [...tree.keys()]) if (key.startsWith(this.uri)) tree.delete(key);
      for (const key of [...dirs]) if (key.startsWith(this.uri)) dirs.delete(key);
    }
    list() { return [...dirs].filter((d) => d !== this.uri && d.startsWith(this.uri)).map((d) => new Directory(d)); }
  }
  class File {
    uri: string;
    constructor(dir: { uri: string } | string, name?: string) {
      this.uri = name ? `${typeof dir === 'string' ? dir : dir.uri}/${name}`.replace(/\/+/g, '/') : String(dir);
    }
    get name() { return this.uri.split('/').pop() ?? ''; }
    get exists() { return tree.has(this.uri); }
    write(content: string) { tree.set(this.uri, content); }
    textSync() {
      const value = tree.get(this.uri);
      if (value === undefined) throw new Error(`no such file ${this.uri}`);
      return value;
    }
    moveSync(dest: { uri: string }) {
      // A real move of a source that does not exist throws. Mirroring that
      // (instead of silently falling back to placeholder content) is what
      // makes the "never throws out of save" test below actually exercise
      // savePendingStills's try/catch, rather than passing vacuously.
      if (!tree.has(this.uri)) throw new Error(`no such file ${this.uri}`);
      tree.set(dest.uri, tree.get(this.uri)!);
      tree.delete(this.uri);
    }
  }
  return { Directory, File, Paths: { document: { uri: 'file:///doc' } } };
});

import { Paths } from 'expo-file-system';
import { clearPendingStills, listPendingAttemptIds, readPendingStills, resolvePass1Inputs, savePendingStills } from './pendingStills';

const LANDMARKS: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);

/** Seeds fresh source JPEGs at a unique temp path. Needed whenever a test
 * saves more than one attempt: moveSync (correctly, now) deletes the source
 * on a successful move, so two attempts can't share one source path. */
function seedSource(id: string) {
  tree.set(`file:///tmp/${id}/0.jpg`, `jpeg-a-${id}`);
  tree.set(`file:///tmp/${id}/1200.jpg`, `jpeg-b-${id}`);
}

function inputs(id = 'uuid') {
  return {
    skill: 'basketball-free-throw',
    extractionId: 'extraction-1',
    side: 'right' as const,
    createdAt: 1_757_000_000_000,
    phases: {
      setup: { stillPath: `file:///tmp/${id}/0.jpg`, landmarks: LANDMARKS },
      release: { stillPath: `file:///tmp/${id}/1200.jpg`, landmarks: LANDMARKS },
    },
  };
}

describe('pendingStills', () => {
  beforeEach(() => {
    tree.clear();
    dirs.clear();
    mockDirectoryCalls.length = 0;
    seedSource('uuid');
  });

  it('round-trips inputs, with the stills moved under the attempt id', () => {
    savePendingStills('attempt-1', inputs());
    const read = readPendingStills('attempt-1');

    expect(read?.extractionId).toBe('extraction-1');
    expect(read?.side).toBe('right');
    expect(read?.phases.setup.landmarks).toHaveLength(33);
    expect(read?.phases.setup.stillPath).toContain('/pending-stills/attempt-1/setup.jpg');
    // moved, not copied - nothing should be left at the temp path
    expect(tree.has('file:///tmp/uuid/0.jpg')).toBe(false);

    // Regression guard: the root directory must be built from Paths.document
    // (never auto-cleared), not Paths.cache (OS-reclaimable) - swapping them
    // is exactly the mistake this module exists to avoid.
    expect(mockDirectoryCalls[0][0]).toBe(Paths.document);
  });

  it('returns null for an attempt it never saved, rather than throwing', () => {
    expect(readPendingStills('nope')).toBeNull();
  });

  it('returns null, not throwing, when the saved inputs.json is unparseable', () => {
    savePendingStills('attempt-1', inputs());
    const read = readPendingStills('attempt-1');
    // Derive inputs.json's actual key from a still's real path rather than
    // hardcoding the mock's uri-joining scheme (which collapses "file:///"
    // to "file:/") - corrupt the file in place, the "written by us, then
    // damaged" case readPendingStills's catch block exists to handle.
    const inputsJsonPath = read!.phases.setup.stillPath.replace(/setup\.jpg$/, 'inputs.json');
    tree.set(inputsJsonPath, '{not valid json');

    expect(readPendingStills('attempt-1')).toBeNull();
  });

  it('clears everything for one attempt and leaves others alone', () => {
    savePendingStills('attempt-1', inputs()); // uses beforeEach's 'uuid' source
    seedSource('uuid-2');
    savePendingStills('attempt-2', inputs('uuid-2'));
    const untouched = readPendingStills('attempt-2');

    clearPendingStills('attempt-1');

    expect(readPendingStills('attempt-1')).toBeNull();
    // Deep-equal against what attempt-2 actually had, not just "still
    // non-null" - so a clear that clips or corrupts a sibling attempt would
    // be caught, not just one that deletes it outright.
    expect(readPendingStills('attempt-2')).toEqual(untouched);
  });

  it('clearing an attempt that was never saved is a no-op, not an error', () => {
    expect(() => clearPendingStills('nope')).not.toThrow();
  });

  it('lists exactly the attempts still awaiting a callout', () => {
    savePendingStills('attempt-1', inputs()); // uses beforeEach's 'uuid' source
    seedSource('uuid-2');
    savePendingStills('attempt-2', inputs('uuid-2'));
    clearPendingStills('attempt-1');

    expect(listPendingAttemptIds()).toEqual(['attempt-2']);
  });

  it('never throws out of save - a storage hiccup must not fail the attempt', () => {
    // 'file:///gone.jpg' was never seeded, so the mock's moveSync throws for
    // it exactly as a real move of a missing source file would.
    expect(() => savePendingStills('attempt-3', { ...inputs(), phases: { setup: { stillPath: 'file:///gone.jpg', landmarks: LANDMARKS } } })).not.toThrow();
  });

  // C2 regression guards: savePendingStills used to swallow failure and return
  // void. index.tsx renders pass 1 from its return value, so a caller that got
  // back nothing when something actually failed would render zero stills with
  // no error surfaced - the exact bug this contract change exists to prevent.
  it('returns what it actually persisted on success, keyed the same as the input', () => {
    const result = savePendingStills('attempt-1', inputs());
    expect(Object.keys(result ?? {}).sort()).toEqual(['release', 'setup']);
    expect(result?.setup.stillPath).toContain('/pending-stills/attempt-1/setup.jpg');
  });

  it('returns only the phases that moved when one phase fails, not losing the others', () => {
    const result = savePendingStills('attempt-1', {
      ...inputs(),
      phases: {
        setup: { stillPath: 'file:///tmp/uuid/0.jpg', landmarks: LANDMARKS }, // seeded, moves fine
        release: { stillPath: 'file:///gone.jpg', landmarks: LANDMARKS }, // never seeded, throws
      },
    });
    expect(Object.keys(result ?? {})).toEqual(['setup']);
    // The successful phase is still readable back from disk.
    expect(readPendingStills('attempt-1')?.phases.setup).toBeDefined();
    expect(readPendingStills('attempt-1')?.phases.release).toBeUndefined();
  });

  it('returns null, not an empty object, when every phase fails to move', () => {
    const result = savePendingStills('attempt-3', {
      ...inputs(),
      phases: { setup: { stillPath: 'file:///gone.jpg', landmarks: LANDMARKS } },
    });
    expect(result).toBeNull();
  });
});

describe('resolvePass1Inputs', () => {
  const FALLBACK = {
    setup: { stillPath: 'file:///tmp/setup.jpg', landmarks: LANDMARKS },
    release: { stillPath: 'file:///tmp/release.jpg', landmarks: LANDMARKS },
  };

  it('uses what was actually saved when the save fully succeeded', () => {
    const saved = {
      setup: { stillPath: 'file:///doc/setup.jpg', landmarks: LANDMARKS },
      release: { stillPath: 'file:///doc/release.jpg', landmarks: LANDMARKS },
    };
    const result = resolvePass1Inputs(['setup', 'release'] as never, saved, FALLBACK as never);
    expect(result.setup.stillPath).toBe('file:///doc/setup.jpg');
    expect(result.release.stillPath).toBe('file:///doc/release.jpg');
  });

  // This is C2's actual fix: when the save returns null (nothing persisted),
  // pass 1 must still render from the in-memory pre-move paths - not from
  // nothing, which is what silently dropped pass 1 to zero stills before.
  it('falls back to the in-memory path for every phase when the save returned null entirely', () => {
    const result = resolvePass1Inputs(['setup', 'release'] as never, null, FALLBACK as never);
    expect(result.setup.stillPath).toBe('file:///tmp/setup.jpg');
    expect(result.release.stillPath).toBe('file:///tmp/release.jpg');
  });

  it('falls back only for the phase the save could not move, using the saved path for the rest', () => {
    const saved = { setup: { stillPath: 'file:///doc/setup.jpg', landmarks: LANDMARKS } };
    const result = resolvePass1Inputs(['setup', 'release'] as never, saved, FALLBACK as never);
    expect(result.setup.stillPath).toBe('file:///doc/setup.jpg');
    expect(result.release.stillPath).toBe('file:///tmp/release.jpg');
  });
});
