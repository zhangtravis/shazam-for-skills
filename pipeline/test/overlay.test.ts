import { describe, expect, it } from 'vitest';
import realClipRight from './fixtures/real-clip-free-throw-right.json';
import { buildOverlayPlan, OVERLAY_STYLE, POSE_CONNECTIONS } from '../src/overlay';
import { LEFT_ELBOW, RIGHT_ELBOW } from '../src/landmarks';
import type { FrameLandmarks, Landmark } from '../src/types';

const FRAMES = realClipRight as unknown as FrameLandmarks[];

/** A real detected frame from the free-throw-right clip. The far (left) arm
 * on this clip averages 0.16 visibility and never once clears 0.5 - the
 * exact case renderAnnotatedFrame.ts's own comment documents, and the
 * reason this test uses a real clip rather than a synthetic pose. */
function firstDetectedImageFrame(): Landmark[] {
  const frame = FRAMES.find((f) => f.detected && f.image);
  if (!frame?.image) throw new Error('fixture has no detected image frame');
  return frame.image;
}

describe('buildOverlayPlan', () => {
  it('dims a low-confidence joint instead of dropping it - the far arm must still be drawn', () => {
    const landmarks = firstDetectedImageFrame();
    expect(landmarks[LEFT_ELBOW][3]).toBeLessThan(OVERLAY_STYLE.confidentVisibility);

    const plan = buildOverlayPlan(landmarks, 'right', null);

    const dimDots = plan.dots.filter((d) => d.color === OVERLAY_STYLE.chalkDim);
    const allDots = plan.dots.length;
    expect(allDots).toBe(landmarks.length);
    expect(dimDots.length).toBeGreaterThan(0);
    expect(plan.strokes.length).toBe(POSE_CONNECTIONS.length);
  });

  it('treats an edge as unconfident when either endpoint is', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);
    landmarks[POSE_CONNECTIONS[0][1]] = [0.5, 0.5, 0, 0.1];

    const plan = buildOverlayPlan(landmarks, 'right', null);
    const edge = plan.strokes.find(
      (s) => s.dash.length > 0 && s.color === OVERLAY_STYLE.telestratorDim,
    );
    expect(edge).toBeDefined();
  });

  it('emits dim shapes before confident ones, and all strokes before all dots', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);
    landmarks[0] = [0.1, 0.1, 0, 0.1];

    const plan = buildOverlayPlan(landmarks, 'right', null);
    const firstConfidentStroke = plan.strokes.findIndex((s) => s.dash.length === 0);
    const lastDimStroke = plan.strokes.map((s) => s.dash.length > 0).lastIndexOf(true);
    expect(lastDimStroke).toBeLessThan(firstConfidentStroke);

    const firstConfidentDot = plan.dots.findIndex((d) => d.color === OVERLAY_STYLE.chalk);
    const lastDimDot = plan.dots.map((d) => d.color === OVERLAY_STYLE.chalkDim).lastIndexOf(true);
    expect(lastDimDot).toBeLessThan(firstConfidentDot);
  });

  it('emits no circle without a priority joint', () => {
    const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', null);
    expect(plan.circles).toEqual([]);
  });

  it('circles the side-appropriate landmark for the priority joint', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
    landmarks[LEFT_ELBOW] = [0.2, 0.3, 0, 1];
    landmarks[RIGHT_ELBOW] = [0.7, 0.8, 0, 1];

    expect(buildOverlayPlan(landmarks, 'right', 'elbow').circles[0]).toEqual({
      at: [0.7, 0.8],
      radius: OVERLAY_STYLE.calloutRadius,
      color: OVERLAY_STYLE.flag,
      width: OVERLAY_STYLE.lineWidth,
    });
    expect(buildOverlayPlan(landmarks, 'left', 'elbow').circles[0].at).toEqual([0.2, 0.3]);
  });

  it('throws on a joint it cannot place, rather than silently drawing nothing', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
    expect(() => buildOverlayPlan(landmarks, 'right', 'eyebrow')).toThrow(/eyebrow/);
  });

  it('draws the callout in the supplied colour', () => {
    const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', 'elbow', '#FFB020');
    expect(plan.circles[0].color).toBe('#FFB020');
  });

  it('defaults the callout to flag red when no colour is supplied', () => {
    const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', 'elbow');
    expect(plan.circles[0].color).toBe(OVERLAY_STYLE.flag);
  });

  it('still throws on a joint it cannot place, colour or not', () => {
    expect(() => buildOverlayPlan(firstDetectedImageFrame(), 'right', 'earlobe', '#FFB020'))
      .toThrow(/JOINT_TO_LANDMARKS/);
  });

  it('dims the callout when its own landmark is low-confidence, not just the skeleton', () => {
    // Real bug, not hypothetical: a live attempt circled the shooting side's
    // ankle at visibility 0.157 (a zoomed-out clip) - a confident-looking
    // circle on a coordinate MediaPipe itself was barely sure of reads as
    // "the app placed this wrong" rather than "this joint was hard to see".
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
    landmarks[RIGHT_ELBOW] = [0.7, 0.8, 0, 0.157];

    const plan = buildOverlayPlan(landmarks, 'right', 'elbow');
    expect(plan.circles[0].color).toBe('rgba(255, 107, 74, 0.5)');
  });

  it('keeps the confident callout colour when its landmark clears the bar', () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
    landmarks[RIGHT_ELBOW] = [0.7, 0.8, 0, OVERLAY_STYLE.confidentVisibility];

    const plan = buildOverlayPlan(landmarks, 'right', 'elbow');
    expect(plan.circles[0].color).toBe(OVERLAY_STYLE.flag);
  });

  it('keeps every coordinate normalized - a rasterizer scales by its own image size', () => {
    const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', 'elbow');
    for (const stroke of plan.strokes) {
      for (const [x, y] of [stroke.from, stroke.to]) {
        expect(x).toBeGreaterThanOrEqual(-1);
        expect(x).toBeLessThanOrEqual(2);
        expect(y).toBeGreaterThanOrEqual(-1);
        expect(y).toBeLessThanOrEqual(2);
      }
    }
  });
});
