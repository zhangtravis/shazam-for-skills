// ClipTracks: the contract for what the GPU tracking server returns for one
// video - video metadata, per-frame body landmarks (the existing
// FrameLandmarks shape) and per-frame object observations (ball, racket...).
// Hand-written validator on purpose: pipeline/ stays dependency-free and pure.
// The Python tracker validates against the same fixture
// (test/fixtures/tracks-contract-v1.json), so keys here are camelCase JSON keys.
import type { FrameLandmarks } from './types';

export const TRACKS_FORMAT_VERSION = 1;

/** MediaPipe Pose emits exactly this many landmarks per detected body. */
const POSE_LANDMARK_COUNT = 33;

export interface VideoMeta {
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  durationMs: number;
}

/** Normalized image coords. box = [x, y, w, h]; center = [cx, cy]. */
export interface ObjectObservation {
  box: [number, number, number, number];
  center: [number, number];
  confidence: number;
}

/** Index = frameIdx, length = video.frameCount; null = not seen that frame. */
export type ObjectTrack = (ObjectObservation | null)[];

/** Keyed by the skill's tracking.objects[].name. */
export type ObjectTracks = Record<string, ObjectTrack>;

export interface ClipTracks {
  formatVersion: 1;
  trackerVersion: string;
  video: VideoMeta;
  body: FrameLandmarks[];
  objects: ObjectTracks;
}

export class TracksFormatError extends Error {
  constructor(
    public readonly path: string,
    message: string,
  ) {
    super(path ? `${path}: ${message}` : message);
    this.name = 'TracksFormatError';
  }
}

type Obj = Record<string, unknown>;

function asObject(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new TracksFormatError(path, 'expected an object');
  }
  return v as Obj;
}

function asFinite(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new TracksFormatError(path, 'expected a finite number');
  }
  return v;
}

function asUnit(v: unknown, path: string): number {
  const n = asFinite(v, path);
  if (n < 0 || n > 1) throw new TracksFormatError(path, `expected a value in [0,1], got ${n}`);
  return n;
}

function asPositiveInt(v: unknown, path: string): number {
  const n = asFinite(v, path);
  if (!Number.isInteger(n) || n <= 0) throw new TracksFormatError(path, `expected a positive integer, got ${n}`);
  return n;
}

function asNumberArray(v: unknown, path: string, length: number): number[] {
  if (!Array.isArray(v) || v.length !== length) {
    throw new TracksFormatError(path, `expected an array of ${length} numbers`);
  }
  return v.map((n, i) => asFinite(n, `${path}[${i}]`));
}

function parseVideo(raw: unknown): VideoMeta {
  const o = asObject(raw, 'video');
  const fps = asFinite(o.fps, 'video.fps');
  if (fps <= 0) throw new TracksFormatError('video.fps', `expected fps > 0, got ${fps}`);
  const durationMs = asFinite(o.durationMs, 'video.durationMs');
  if (durationMs < 0) throw new TracksFormatError('video.durationMs', 'expected >= 0');
  return {
    width: asPositiveInt(o.width, 'video.width'),
    height: asPositiveInt(o.height, 'video.height'),
    fps,
    frameCount: asPositiveInt(o.frameCount, 'video.frameCount'),
    durationMs,
  };
}

function parseLandmarkList(v: unknown, path: string, width: number): number[][] {
  if (!Array.isArray(v) || v.length !== POSE_LANDMARK_COUNT) {
    throw new TracksFormatError(path, `expected ${POSE_LANDMARK_COUNT} landmarks`);
  }
  return v.map((lm, i) => asNumberArray(lm, `${path}[${i}]`, width));
}

function parseBodyFrame(raw: unknown, idx: number): FrameLandmarks {
  const path = `body[${idx}]`;
  const o = asObject(raw, path);
  // Contiguity matters: a gap would silently reassign every later frame.
  if (o.frameIdx !== idx) {
    throw new TracksFormatError(`${path}.frameIdx`, `expected ${idx} (contiguous from 0), got ${String(o.frameIdx)}`);
  }
  const timestampMs = asFinite(o.timestampMs, `${path}.timestampMs`);
  if (typeof o.detected !== 'boolean') throw new TracksFormatError(`${path}.detected`, 'expected a boolean');
  if (!o.detected) {
    // Extractor contract: an undetected frame carries NO image/world keys.
    for (const key of ['image', 'world']) {
      if (key in o) throw new TracksFormatError(`${path}.${key}`, 'must be absent when detected is false');
    }
    return { frameIdx: idx, timestampMs, detected: false };
  }
  return {
    frameIdx: idx,
    timestampMs,
    detected: true,
    image: parseLandmarkList(o.image, `${path}.image`, 4) as FrameLandmarks['image'],
    world: parseLandmarkList(o.world, `${path}.world`, 3) as FrameLandmarks['world'],
  };
}

function parseObservation(raw: unknown, path: string): ObjectObservation | null {
  if (raw === null) return null;
  const o = asObject(raw, path);
  const box = asNumberArray(o.box, `${path}.box`, 4);
  box.forEach((n) => asUnit(n, `${path}.box`));
  // The whole rectangle must lie inside the image, not just its corner.
  if (box[0] + box[2] > 1 || box[1] + box[3] > 1) {
    throw new TracksFormatError(`${path}.box`, 'box extends outside the image [0,1]');
  }
  const center = asNumberArray(o.center, `${path}.center`, 2);
  center.forEach((n) => asUnit(n, `${path}.center`));
  return {
    box: box as ObjectObservation['box'],
    center: center as ObjectObservation['center'],
    confidence: asUnit(o.confidence, `${path}.confidence`),
  };
}

function parseObjects(raw: unknown, frameCount: number): ObjectTracks {
  const o = asObject(raw, 'objects');
  const out: ObjectTracks = {};
  for (const [name, track] of Object.entries(o)) {
    const path = `objects.${name}`;
    if (!Array.isArray(track) || track.length !== frameCount) {
      throw new TracksFormatError(path, `expected an array of length ${frameCount} (video.frameCount)`);
    }
    out[name] = track.map((obs, i) => parseObservation(obs, `${path}[${i}]`));
  }
  return out;
}

export function parseClipTracks(raw: unknown): ClipTracks {
  const o = asObject(raw, '');
  if (o.formatVersion !== TRACKS_FORMAT_VERSION) {
    throw new TracksFormatError('formatVersion', `expected ${TRACKS_FORMAT_VERSION}, got ${String(o.formatVersion)}`);
  }
  if (typeof o.trackerVersion !== 'string' || o.trackerVersion === '') {
    throw new TracksFormatError('trackerVersion', 'expected a non-empty string');
  }
  const video = parseVideo(o.video);
  if (!Array.isArray(o.body) || o.body.length !== video.frameCount) {
    throw new TracksFormatError('body', `expected an array of length ${video.frameCount} (video.frameCount)`);
  }
  return {
    formatVersion: TRACKS_FORMAT_VERSION,
    trackerVersion: o.trackerVersion,
    video,
    body: o.body.map((f, i) => parseBodyFrame(f, i)),
    objects: parseObjects(o.objects, video.frameCount),
  };
}
