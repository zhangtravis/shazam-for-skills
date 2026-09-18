import { describe, expect, it } from 'vitest';
import { formatAttemptDate } from './attemptDate';

const now = new Date(2026, 8, 17, 23, 30);

describe('formatAttemptDate', () => {
  it('says today and yesterday in words, with no seconds', () => {
    expect(formatAttemptDate(new Date(2026, 8, 17, 23, 19, 11), now)).toMatch(/^Today at 11:19\sPM$/);
    expect(formatAttemptDate(new Date(2026, 8, 16, 9, 2), now)).toMatch(/^Yesterday at 9:02\sAM$/);
  });
  it('drops the year for dates this year and keeps it for older ones', () => {
    expect(formatAttemptDate(new Date(2026, 8, 15, 9, 28), now)).toMatch(/^Sep 15 at 9:28\sAM$/);
    expect(formatAttemptDate(new Date(2025, 11, 31, 18, 0), now)).toMatch(/^Dec 31, 2025 at 6:00\sPM$/);
  });
  it('handles yesterday across a month boundary', () => {
    expect(formatAttemptDate(new Date(2026, 8, 30, 8, 0), new Date(2026, 9, 1, 8, 0))).toMatch(/^Yesterday/);
  });
});
