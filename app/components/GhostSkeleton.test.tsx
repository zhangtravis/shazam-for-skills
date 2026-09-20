// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { POSE_CONNECTIONS } from 'pipeline';
import GhostSkeleton, { MARKER_SIZE } from './GhostSkeleton';

afterEach(cleanup);
const pts = Array.from({ length: 33 }, (_, i) => [0.3 + i / 100, 0.3 + i / 100] as [number, number]);
const rect = { x: 0, y: 0, width: 300, height: 400 };
// rect.width is 300, so a screen-pixel distance converts to normalized x as px / 300.
const pxToNormX = (px: number) => px / rect.width;

it('draws one bar per pose connection plus the focus marker pair and arrow', () => {
  render(<GhostSkeleton athlete={pts} ghost={pts.map(([x, y]) => [x + 0.05, y] as [number, number])} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getAllByTestId('ghost-bone')).toHaveLength(POSE_CONNECTIONS.length);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.getByTestId('focus-target')).toBeTruthy();
  expect(screen.getByTestId('focus-arrow')).toBeTruthy();
});

it('draws no focus marker on a clean phase', () => {
  render(<GhostSkeleton athlete={pts} ghost={pts} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint={null} side="right" severityColor="#B53D37" />);
  expect(screen.queryByTestId('focus-you')).toBeNull();
});

it('warns and skips focus marker when athlete landmark is missing', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const athleteWithoutLandmark = [...pts];
  athleteWithoutLandmark[14] = undefined as any;
  render(<GhostSkeleton athlete={athleteWithoutLandmark} ghost={pts} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(warnSpy).toHaveBeenCalledWith('[GhostSkeleton] athlete landmark missing for joint "elbow" index 14');
  expect(screen.queryByTestId('focus-you')).toBeNull();
  warnSpy.mockRestore();
});

it('renders only the athlete dot when markers are coincident', () => {
  // side="right" resolves focusJoint "elbow" to JOINT_TO_LANDMARKS.elbow[1] = index 14, not 13.
  const athletePts = [...pts];
  athletePts[14] = [0.5, 0.5];
  const ghostPts = [...pts];
  // A couple of screen pixels apart, well under MARKER_SIZE - the real bug shape (D2), not exact equality.
  ghostPts[14] = [0.5 + pxToNormX(2), 0.5];
  render(<GhostSkeleton athlete={athletePts} ghost={ghostPts} rect={rect} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.queryByTestId('focus-target')).toBeNull();
  expect(screen.queryByTestId('focus-arrow')).toBeNull();
});

it('pins the >= MARKER_SIZE coincidence threshold: just under stays one dot, comfortably over shows all three', () => {
  const athletePts = [...pts];
  athletePts[14] = [0.5, 0.5];

  const justUnder = [...pts];
  justUnder[14] = [0.5 + pxToNormX(MARKER_SIZE - 1), 0.5];
  render(<GhostSkeleton athlete={athletePts} ghost={justUnder} rect={rect} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.queryByTestId('focus-target')).toBeNull();
  expect(screen.queryByTestId('focus-arrow')).toBeNull();
  cleanup();

  const comfortablyOver = [...pts];
  comfortablyOver[14] = [0.5 + pxToNormX(MARKER_SIZE + 10), 0.5];
  render(<GhostSkeleton athlete={athletePts} ghost={comfortablyOver} rect={rect} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.getByTestId('focus-target')).toBeTruthy();
  expect(screen.getByTestId('focus-arrow')).toBeTruthy();
});

it('renders all three markers when the gap is real', () => {
  render(<GhostSkeleton athlete={pts} ghost={pts.map(([x, y]) => [x + 0.1, y] as [number, number])} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.getByTestId('focus-target')).toBeTruthy();
  expect(screen.getByTestId('focus-arrow')).toBeTruthy();
});
