// Covers the one pure function in iosExtraction.ts. Everything else in that
// module shells out to xcodebuild/simctl and is exercised by actually running
// `npm run ingest-references-ios`, not by a unit test.
import { describe, it, expect } from 'vitest';
import { osVersionFromRuntimeId } from '../iosExtraction';

describe('osVersionFromRuntimeId', () => {
  // The destination string this feeds (`-destination platform=iOS Simulator,
  // OS=<version>,...`) is the difference between a build that runs and one
  // that xcodebuild refuses outright - see buildHarness's comment.
  it('reads the version out of a real runtime identifier', () => {
    expect(osVersionFromRuntimeId('com.apple.CoreSimulator.SimRuntime.iOS-17-2')).toBe('17.2');
    expect(osVersionFromRuntimeId('com.apple.CoreSimulator.SimRuntime.iOS-18-2')).toBe('18.2');
  });

  it('handles a multi-digit minor version', () => {
    // iOS-16-10 must be 16.10, not 16.1 - a greedy-enough digit match matters
    // because the wrong OS silently selects a different runtime.
    expect(osVersionFromRuntimeId('com.apple.CoreSimulator.SimRuntime.iOS-16-10')).toBe('16.10');
  });

  it('handles a multi-digit major version', () => {
    expect(osVersionFromRuntimeId('com.apple.CoreSimulator.SimRuntime.iOS-26-1')).toBe('26.1');
  });

  it('throws on a non-iOS runtime rather than guessing', () => {
    // ensureSimulator filters for iOS already; this is the second line of
    // defence, and it must be loud - a silently wrong OS reproduces exactly
    // the class of bug DEFAULT_FPS was.
    expect(() => osVersionFromRuntimeId('com.apple.CoreSimulator.SimRuntime.watchOS-10-2')).toThrow(/could not read an iOS version/);
  });

  it('throws on a malformed identifier', () => {
    expect(() => osVersionFromRuntimeId('nonsense')).toThrow(/could not read an iOS version/);
    expect(() => osVersionFromRuntimeId('com.apple.CoreSimulator.SimRuntime.iOS')).toThrow(/could not read an iOS version/);
  });
});
