// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AttemptReview from './AttemptReview';
import type { AttemptView, SkillContent } from '../lib/api';
const { getSkillContent } = vi.hoisted(() => ({ getSkillContent: vi.fn() }));
vi.mock('../lib/api', () => ({ getSkillContent }));
vi.mock('./AttemptComparisonCard', () => ({ default: ({ attempt, skillContent }: { attempt: AttemptView; skillContent: SkillContent }) => <div>{attempt.skill === skillContent.id ? 'Matching review' : 'Wrong review'}</div> }));
const attempt = { attemptId: 'golf-attempt', skill: 'golf-iron-swing' } as AttemptView;
const golf = { id: attempt.skill } as SkillContent;
beforeEach(() => { vi.clearAllMocks(); getSkillContent.mockResolvedValue(golf); });
afterEach(cleanup);
it('loads the opened attempt’s own content when the selected skill differs', async () => {
  render(<AttemptReview attempt={attempt} initialContent={{ id: 'basketball-free-throw' } as SkillContent} />);
  expect(screen.getByText('Loading attempt review…')).toBeTruthy();
  expect(await screen.findByText('Matching review')).toBeTruthy();
  expect(getSkillContent).toHaveBeenCalledWith('golf-iron-swing');
  expect(screen.queryByText('Wrong review')).toBeNull();
});
it('reuses matching content without an extra request', () => {
  render(<AttemptReview attempt={attempt} initialContent={golf} />);
  expect(screen.getByText('Matching review')).toBeTruthy();
  expect(getSkillContent).not.toHaveBeenCalled();
});
it('surfaces a load failure and retries the same attempt', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  getSkillContent.mockRejectedValueOnce(new Error('offline'));
  render(<AttemptReview attempt={attempt} initialContent={null} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry review' }));
  expect(await screen.findByText('Matching review')).toBeTruthy();
  expect(getSkillContent).toHaveBeenCalledTimes(2);
  log.mockRestore();
});
