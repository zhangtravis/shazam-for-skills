// The single source of truth for what a skeleton overlay looks like.
//
// This module decides WHAT to draw and emits a renderer-agnostic plan; it
// never draws anything itself, which is what lets it live in pipeline/ (pure
// coordinate math, no filesystem, no canvas, no Node-only imports) and be
// consumed by two rasterizers that share no code:
//
//   scripts/renderAnnotatedFrame.ts   node-canvas, on a Mac, reference clips
//   app/modules/pose-extractor/ios/OverlayRenderer.swift
//                                     CoreGraphics, on the phone, attempts
//
// Those two images sit side by side in AttemptComparisonCard. Keeping the
// geometry here is what makes them incapable of drifting - a rasterizer that
// invented its own connection list, visibility rule or draw order would
// reintroduce exactly the divergence this split exists to prevent (issue #44).
import {
  LEFT_ELBOW, RIGHT_ELBOW, LEFT_KNEE, RIGHT_KNEE, LEFT_WRIST, RIGHT_WRIST,
  LEFT_ANKLE, RIGHT_ANKLE, LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP,
} from './landmarks';
import type { Landmark, Side } from './types';

/** Point coordinates in a plan are NORMALIZED (0-1) - each rasterizer
 * multiplies by its own image's dimensions. Widths and radii are ABSOLUTE
 * PIXELS, so both rasterizers stroke the same thickness at the same
 * resolution. See the spec's coordinate contract for why absolute wins over
 * height-relative here. */
export const OVERLAY_STYLE = {
  telestrator: '#FFD447',
  telestratorDim: 'rgba(255, 212, 71, 0.5)',
  chalk: '#F2F4F6',
  chalkDim: 'rgba(242, 244, 246, 0.5)',
  flag: '#FF6B4A',
  // A 'minor' callout - out of band, but inside one band width of the mean.
  // Same ring, lower alarm: an athlete who sees the same red on a 2-degree
  // miss and a 20-degree one learns to read neither.
  flagMinor: '#FFB020',
  lineWidth: 3,
  dash: [4, 3],
  jointRadius: 4,
  calloutRadius: 28,
  // MediaPipe `visibility` scores "unoccluded in the image", not "did the
  // model track this joint". On a side-view clip the far arm sits below this
  // bar for the whole clip (measured: left elbow averages 0.16 on
  // free-throw-right, never once clears 0.5) while the model still emits
  // stable, anatomically plausible coordinates for it. Below the bar means
  // DIMMED AND DASHED, never dropped - dropping is the "whole far arm
  // vanishes" bug (SESSION-NOTES 2026-08-03/04).
  confidentVisibility: 0.5,
  /**
   * Longest edge, in pixels, a rendered still is drawn at.
   *
   * The widths above are ABSOLUTE pixels, so without a cap the same plan
   * draws 3px lines over a 720p reference frame and over a 4K phone frame -
   * the same geometry at a quarter of the relative thickness. Capping both
   * rasterizers at one size is what makes those pixel widths mean the same
   * thing, and it is also the biggest remaining Storage cost: a phase still
   * measured ~356 KB at full phone resolution against ~100 KB here, times
   * four phases, written twice per attempt.
   *
   * 1280 is above the ~1050px a results card uses at 3x on the widest phone,
   * so nothing on screen is upscaled. Both rasterizers must agree:
   * OverlayRenderer.swift reads it from StillRenderSize.swift, which cannot
   * import this file.
   */
  maxRenderEdge: 1280,
} as const;

/** Dims one of `OVERLAY_STYLE`'s `#RRGGBB` callout colors to the same alpha
 * the skeleton itself uses for a low-confidence joint - a confident-looking
 * circle on a coordinate MediaPipe itself was barely sure of (visibility
 * 0.16 on a real, zoomed-out attempt - not hypothetical) reads as "the app
 * is wrong" rather than "this joint was hard to see", which is the true
 * state. Both rasterizers already parse `rgba(r, g, b, a)` for the
 * skeleton's own dimmed strokes/dots, so this needs no new drawing code on
 * either side. */
function dimCalloutColor(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, 0.5)`;
}

export const POSE_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
];

/** The full six-joint set `coach`'s `Joint` type declares, not just the four
 * basketball's own metrics touch - a future skill's priority joint (hip
 * rotation in a golf swing, say) must already be placeable here.
 *
 * Keyed by `string`, NOT by coach's `Joint`: `coach` depends on `pipeline`,
 * so importing that type here would invert the dependency. Call sites keep
 * the narrow type; this module validates at runtime instead. */
export const JOINT_TO_LANDMARKS: Readonly<Record<string, readonly [number, number]>> = {
  elbow: [LEFT_ELBOW, RIGHT_ELBOW],
  knee: [LEFT_KNEE, RIGHT_KNEE],
  wrist: [LEFT_WRIST, RIGHT_WRIST],
  ankle: [LEFT_ANKLE, RIGHT_ANKLE],
  shoulder: [LEFT_SHOULDER, RIGHT_SHOULDER],
  hip: [LEFT_HIP, RIGHT_HIP],
};

export interface OverlayStroke {
  from: [number, number];
  to: [number, number];
  color: string;
  width: number;
  /** Empty for a solid line. A rasterizer must reset its dash state from
   * this on every stroke rather than carrying the previous one forward. */
  dash: number[];
}

export interface OverlayDot {
  at: [number, number];
  radius: number;
  color: string;
}

export interface OverlayCircle {
  at: [number, number];
  radius: number;
  color: string;
  width: number;
}

/** Draw order is the array order, and across arrays it is strokes, then
 * dots, then circles. A rasterizer iterates and draws; it makes no ordering
 * decisions of its own, so draw order cannot drift between the two of them. */
export interface OverlayPlan {
  strokes: OverlayStroke[];
  dots: OverlayDot[];
  circles: OverlayCircle[];
}

export function buildOverlayPlan(
  imageLandmarks: Landmark[],
  side: Side,
  priorityJoint: string | null,
  calloutColor: string = OVERLAY_STYLE.flag,
): OverlayPlan {
  const confident = imageLandmarks.map(([, , , visibility]) => visibility >= OVERLAY_STYLE.confidentVisibility);

  const strokes: OverlayStroke[] = [];
  const dots: OverlayDot[] = [];

  // Low-confidence pass first so the confident skeleton draws OVER it
  // wherever the two overlap, rather than being dimmed by it.
  for (const confidentPass of [false, true]) {
    for (const [a, b] of POSE_CONNECTIONS) {
      // An edge is only confident when BOTH endpoints are - one uncertain
      // endpoint makes the whole segment uncertain.
      if ((confident[a] && confident[b]) !== confidentPass) continue;
      strokes.push({
        from: [imageLandmarks[a][0], imageLandmarks[a][1]],
        to: [imageLandmarks[b][0], imageLandmarks[b][1]],
        color: confidentPass ? OVERLAY_STYLE.telestrator : OVERLAY_STYLE.telestratorDim,
        width: OVERLAY_STYLE.lineWidth,
        dash: confidentPass ? [] : [...OVERLAY_STYLE.dash],
      });
    }
  }
  for (const confidentPass of [false, true]) {
    imageLandmarks.forEach(([x, y], i) => {
      if (confident[i] !== confidentPass) return;
      dots.push({
        at: [x, y],
        radius: OVERLAY_STYLE.jointRadius,
        color: confidentPass ? OVERLAY_STYLE.chalk : OVERLAY_STYLE.chalkDim,
      });
    });
  }

  const circles: OverlayCircle[] = [];
  if (priorityJoint) {
    const pair = JOINT_TO_LANDMARKS[priorityJoint];
    // Loud, not silent: a joint this module cannot place would otherwise
    // produce a still with no callout, indistinguishable from a phase the
    // coach chose not to flag.
    if (!pair) {
      throw new Error(
        `buildOverlayPlan: no landmark mapping for priority joint "${priorityJoint}" - add it to JOINT_TO_LANDMARKS`,
      );
    }
    const idx = side === 'right' ? pair[1] : pair[0];
    circles.push({
      at: [imageLandmarks[idx][0], imageLandmarks[idx][1]],
      radius: OVERLAY_STYLE.calloutRadius,
      // Dimmed exactly like the skeleton is: this landmark's own tracking
      // confidence, not the coach's confidence in flagging it.
      color: confident[idx] ? calloutColor : dimCalloutColor(calloutColor),
      width: OVERLAY_STYLE.lineWidth,
    });
  }

  return { strokes, dots, circles };
}
