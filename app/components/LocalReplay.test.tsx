// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import LocalReplay from './LocalReplay';
const mocks = vi.hoisted(() => ({ read: vi.fn(), status: null as null | ((event: {status: string; error?: string}) => void) }));
vi.mock('../lib/replayStore', () => ({ readReplay: mocks.read }));
vi.mock('expo-video', () => ({
  useVideoPlayer: () => ({ addListener: (_name: string, callback: typeof mocks.status) => { mocks.status = callback; return { remove() {} }; } }),
  VideoView: () => <div>Local video</div>,
}));
afterEach(cleanup);
it('omits replay when this device has no clip', () => {
  mocks.read.mockReturnValue(null);
  render(<LocalReplay attemptId="absent" />);
  expect(screen.queryByRole('button')).toBeNull();
});
it('opens and closes the local clip without changing the comparison', () => {
  mocks.read.mockReturnValue({ videoUri: 'file:///clip.mov' });
  render(<LocalReplay attemptId="available" />);
  fireEvent.click(screen.getByText('Replay clip'));
  expect(screen.getByText('Local video')).toBeTruthy();
  fireEvent.click(screen.getByText('Close replay'));
  expect(screen.queryByText('Local video')).toBeNull();
});
it('surfaces playback failures', async () => {
  const { act } = await import('@testing-library/react');
  mocks.read.mockReturnValue({ videoUri: 'file:///broken.mov' });
  render(<LocalReplay attemptId="broken" />);
  fireEvent.click(screen.getByText('Replay clip'));
  act(() => mocks.status?.({ status: 'error', error: 'missing' }));
  expect(screen.getByText(/Replay unavailable/)).toBeTruthy();
});
