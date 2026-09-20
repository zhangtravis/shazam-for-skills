// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { POSE_CONNECTIONS } from 'pipeline';
import GhostSkeleton from './GhostSkeleton';

afterEach(cleanup);
const pts = Array.from({ length: 33 }, (_, i) => [0.3 + i / 100, 0.3 + i / 100] as [number, number]);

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
  const hipPts = [...pts];
  // Elbow at index 13; place both athlete and ghost at nearly the same location
  hipPts[13] = [0.5, 0.5];
  const ghostPts = [...pts];
  ghostPts[13] = [0.5, 0.50001]; // < MARKER_SIZE distance
  render(<GhostSkeleton athlete={hipPts} ghost={ghostPts} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.queryByTestId('focus-target')).toBeNull();
  expect(screen.queryByTestId('focus-arrow')).toBeNull();
});

it('renders all three markers when the gap is real', () => {
  render(<GhostSkeleton athlete={pts} ghost={pts.map(([x, y]) => [x + 0.1, y] as [number, number])} rect={{ x: 0, y: 0, width: 300, height: 400 }} focusJoint="elbow" side="right" severityColor="#B53D37" />);
  expect(screen.getByTestId('focus-you')).toBeTruthy();
  expect(screen.getByTestId('focus-target')).toBeTruthy();
  expect(screen.getByTestId('focus-arrow')).toBeTruthy();
});
