import { describe, expect, it } from 'vitest';
import { errorMessageFrom } from './processingError';

describe('errorMessageFrom', () => {
  it('prefers the specific message from a ValidityResult (invalid status)', () => {
    const validityResult = { valid: false, failure: 'insufficient_wrist_travel', message: 'Get your full body in frame and re-record.', detectionRate: 1, wristTravelBodyFractions: 0.1 };
    expect(errorMessageFrom(validityResult)).toBe('Get your full body in frame and re-record.');
  });

  it('returns a plain string as-is (error status, a caught exception message)', () => {
    expect(errorMessageFrom('Claude API down')).toBe('Claude API down');
  });

  it('falls back to null for null/undefined so the caller can use its own generic copy', () => {
    expect(errorMessageFrom(null)).toBeNull();
    expect(errorMessageFrom(undefined)).toBeNull();
  });

  it('falls back to null for an empty string rather than rendering nothing', () => {
    expect(errorMessageFrom('')).toBeNull();
  });

  it('falls back to null for an object with no message field', () => {
    expect(errorMessageFrom({ foo: 'bar' })).toBeNull();
  });
});
