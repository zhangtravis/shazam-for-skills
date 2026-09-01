import { describe, expect, it } from 'vitest';
import { MAX_ATTEMPT_DURATION_SECONDS, tooLongMessage } from './clipDuration';

describe('tooLongMessage', () => {
  it('passes a clip inside the cap', () => {
    expect(tooLongMessage(5_000)).toBeNull();
    expect(tooLongMessage(MAX_ATTEMPT_DURATION_SECONDS * 1000)).toBeNull();
  });

  // The regression this exists for: iOS ignores expo-image-picker's
  // videoMaxDuration on a library pick, so a full-length Photos clip arrives
  // unbounded and only fails later, server-side, as a 413.
  it('rejects a library-length clip, naming its real length so the message is actionable', () => {
    const message = tooLongMessage(97_000);
    expect(message).toContain('97s');
    expect(message).toContain(`${MAX_ATTEMPT_DURATION_SECONDS}s`);
  });

  it('does not reject a clip recorded right at the cap for sub-second overshoot', () => {
    // expo-camera stops a maxDuration recording a few frames late.
    expect(tooLongMessage(MAX_ATTEMPT_DURATION_SECONDS * 1000 + 41)).toBeNull();
    expect(tooLongMessage(MAX_ATTEMPT_DURATION_SECONDS * 1000 + 499)).toBeNull();
  });

  it('rejects once the overshoot rounds past a whole second', () => {
    expect(tooLongMessage(MAX_ATTEMPT_DURATION_SECONDS * 1000 + 500)).not.toBeNull();
  });

  it('passes when the picker reports no duration at all - unknown is not a reason to refuse', () => {
    expect(tooLongMessage(null)).toBeNull();
    expect(tooLongMessage(undefined)).toBeNull();
  });
});
