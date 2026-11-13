import { describe, expect, it } from 'vitest';
import { errorMessageFrom, requestErrorMessage, MissingUploadedVideoError, missingUploadedVideoMessage } from './processingError';

describe('errorMessageFrom', () => {
  it('prefers the specific message from a ValidityResult (invalid status)', () => {
    const validityResult = { valid: false, failure: 'insufficient_wrist_travel', message: 'Get your full body in frame and re-record.', detectionRate: 1, wristTravelBodyFractions: 0.1 };
    expect(errorMessageFrom(validityResult, 'invalid')).toBe('Get your full body in frame and re-record.');
  });

  it('trusts a plain string too, but only for invalid status', () => {
    expect(errorMessageFrom('Get your full body in frame and re-record.', 'invalid')).toBe('Get your full body in frame and re-record.');
  });

  it('never surfaces a raw exception for error status, even with a .message - the caller must use its own generic copy', () => {
    expect(errorMessageFrom(new Error('Command failed: ffprobe -v quiet ...'), 'error')).toBeNull();
    expect(errorMessageFrom('Command failed: ffprobe -v quiet ...', 'error')).toBeNull();
  });

  it('returns null for any other status too (pending/processing/analyzing/complete/null) - there is nothing user-facing to show yet', () => {
    expect(errorMessageFrom('anything', 'pending')).toBeNull();
    expect(errorMessageFrom('anything', 'processing')).toBeNull();
    expect(errorMessageFrom('anything', null)).toBeNull();
  });

  it('falls back to null for null/undefined error so the caller can use its own generic copy', () => {
    expect(errorMessageFrom(null, 'invalid')).toBeNull();
    expect(errorMessageFrom(undefined, 'invalid')).toBeNull();
  });

  it('falls back to null for an empty string rather than rendering nothing', () => {
    expect(errorMessageFrom('', 'invalid')).toBeNull();
  });

  it('falls back to null for an object with no message field', () => {
    expect(errorMessageFrom({ foo: 'bar' }, 'invalid')).toBeNull();
  });
});

describe('requestErrorMessage', () => {
  it('names the sign-in rate limit, which is shared across installs', () => {
    const message = requestErrorMessage(new Error('POST /v1/auth/anonymous -> 429: {"error":"rate limit"}'), 'fallback');
    expect(message).toBe('Too many sign-ins right now. Wait a minute and try again.');
  });

  it('names the hourly attempt quota separately', () => {
    expect(requestErrorMessage(new Error('POST /v1/attempts -> 429: limit'), 'fallback')).toBe("You've hit the hourly attempt limit. Try again a bit later.");
  });

  it('falls back for anything else, including a dropped connection', () => {
    expect(requestErrorMessage(new Error('Network request failed'), 'fallback')).toBe('fallback');
    expect(requestErrorMessage(new Error('POST /v1/attempts -> 500: boom'), 'fallback')).toBe('fallback');
  });
});

describe('missing uploaded video recovery', () => {
  it('returns safe actionable copy for the typed failure', () => {
    expect(missingUploadedVideoMessage(new MissingUploadedVideoError())).toBe('The uploaded local video is missing. Record or choose the clip again.');
  });

  it('recognizes the name across transpiled Error subclasses without leaking raw details', () => {
    const error = Object.assign(new Error('private local path'), { name: 'MissingUploadedVideo' });
    expect(missingUploadedVideoMessage(error)).toBe(new MissingUploadedVideoError().message);
  });

  it.each([null, undefined, 'missing', new Error('offline')])('leaves unrelated errors to their existing handler', (error) => {
    expect(missingUploadedVideoMessage(error)).toBeNull();
  });
});
