// Shared reader for the one JSON shape every extractor in this repo produces
// (extract_poses.py's own output shape, mirrored exactly by
// app/modules/pose-extractor/ios/ExtractionOutput.swift - see that file's
// doc comment). Used by both scripts/pythonExtraction.ts and
// scripts/iosExtraction.ts so the two production entrypoints can't drift on
// how they read it.
import { quantizeLandmarks, type FrameLandmarks, type MultiPoseFrame } from 'pipeline';

export interface ParsedExtractionOutput {
  frames: FrameLandmarks[];
  /** The same frames with every detected person still attached, for footage
   * with more than one body in it. Identical to `frames` unless the extractor
   * was asked for more than one pose. Pick the athlete out of these with
   * pipeline's `selectMovingTrack`/`framesForTrack`. */
  multiPoseFrames: MultiPoseFrame[];
  width: number;
  height: number;
  fps: number;
  frameCount: number;
}

interface RawExtractionOutput {
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  results: Array<{
    frameIdx: number;
    timestampMs: number;
    detected?: boolean;
    image?: number[][];
    world?: number[][];
    poses?: Array<{ image: number[][]; world: number[][] }>;
  }>;
}

export function parseExtractionOutputJson(json: string): ParsedExtractionOutput {
  const raw = JSON.parse(json) as RawExtractionOutput;

  // `detected: !!r.detected` rather than passing it through: an undetected
  // frame carries NO landmark keys at all in this shape (not nulls, not
  // empty lists), so `detected` is the only field guaranteed present.
  const frames: FrameLandmarks[] = raw.results.map((r) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image as FrameLandmarks['image'],
    world: r.world as FrameLandmarks['world'],
  }));

  // `frames` is quantized at the read, like the app does after on-device
  // extraction, so a reference clip is analyzed on exactly the landmarks that
  // get stored. `multiPoseFrames` stays raw: the athlete is picked out of it
  // first (iosExtraction's selectAthleteFrames) and quantized after, so the
  // choice is made on the extractor's own numbers.
  const multiPoseFrames: MultiPoseFrame[] = raw.results.map((r) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image as FrameLandmarks['image'],
    world: r.world as FrameLandmarks['world'],
    poses: r.poses as MultiPoseFrame['poses'],
  }));

  return { frames: quantizeLandmarks(frames), multiPoseFrames, width: raw.width, height: raw.height, fps: raw.fps, frameCount: raw.frameCount };
}
