// The review report of one `track-references` run - what a person reads
// before anything is written, and what `--apply` re-checks before it writes -
// plus the cost preview shown before any GPU call. Pure: no I/O.
import type { Phases } from 'pipeline';
import { changedMetrics, changedPhases } from './referenceDrift';
import { CALL_TRACK_WAIT_SECONDS } from './trackReferencesProcess';

/** Modal's Nvidia A10 price per GPU second (tracker/README.md cost note,
 * modal.com/pricing read 2026-11-12). Re-check the page before relying on it. */
export const A10_USD_PER_SECOND = 0.000306;
/** The two live A10 calls so far (tracker/README.md, README.md): 51.0 GPU s
 * for forehand-a8749840ad's 2.6 s, and 65.3 GPU s for the 1.7 s IMG_1039.MOV -
 * so per-call overhead (download, model load, upload) dominates, not length.
 * The estimate adds BOTH terms, each of which alone accounts for a whole
 * measured job: deliberately pessimistic, because it gates real spend. */
export const MEASURED_GPU_SECONDS_PER_CALL = 65.3;
export const MEASURED_GPU_SECONDS_PER_CLIP_SECOND = 51.0 / 2.6;
/** docs/DEPLOYMENT.md § Modal budget: gross usage per billing cycle. */
export const MODAL_MONTHLY_CAP_USD = 30;

export const RUN_REPORT_FORMAT = 1;

/** Exactly what the review shows and what `--apply` must reproduce. */
export interface ClipResult {
  phases: Record<string, number>;
  side: string;
  lateralityConfident: boolean;
  lateralityMargin: unknown;
  metrics: Record<string, unknown>;
  fps: number;
  canonicalYawDegrees: number;
}
/** The clip's current row, which the review compares against. */
export interface StoredSummary {
  extractionId: string;
  extractionSource: string | null;
  trackerVersion: string | null;
  phases: Record<string, number> | null;
  side: string | null;
  metrics: unknown;
}
export interface ClipChanges { phases: string[]; side: string | null; metrics: string[] }
export interface TrackedClip {
  clipId: string; label: string; status: 'ok';
  /** The tracker's own upload: the object a row will reference, never re-written. */
  tracksPath: string; trackerVersion: string; gpuSeconds: number; wallSeconds: number; clipSeconds: number;
  result: ClipResult; previous: StoredSummary | null; changes: ClipChanges;
}
export interface FailedClip { clipId: string; label: string; status: 'failed'; error: string; gpuSeconds?: number }
export type ClipEntry = TrackedClip | FailedClip;
export interface RunReport {
  format: typeof RUN_REPORT_FORMAT; skill: string; runId: string; createdAt: string;
  /** Null while the run is going, or if it died: then only the listed clips are reviewable. */
  finishedAt: string | null;
  interrupted: boolean;
  clips: ClipEntry[];
}

export interface SpendEstimate { clips: number; videoSeconds: number; unknownClips: number; estimatedGpuSeconds: number; estimatedUsd: number; worstCaseUsd: number }

/** `undefined` = a clip of unknown length, counted at the worst case. */
export function estimateSpend(clipSeconds: Array<number | undefined>): SpendEstimate {
  const known = clipSeconds.filter((seconds): seconds is number => seconds !== undefined);
  const knownSeconds = known.reduce((sum, seconds) => sum + seconds, 0);
  const unknownClips = clipSeconds.length - known.length;
  const estimatedGpuSeconds = known.length * MEASURED_GPU_SECONDS_PER_CALL + knownSeconds * MEASURED_GPU_SECONDS_PER_CLIP_SECOND
    + unknownClips * CALL_TRACK_WAIT_SECONDS;
  return {
    clips: clipSeconds.length, videoSeconds: Math.round(knownSeconds * 10) / 10, unknownClips, estimatedGpuSeconds,
    estimatedUsd: estimatedGpuSeconds * A10_USD_PER_SECOND,
    worstCaseUsd: clipSeconds.length * CALL_TRACK_WAIT_SECONDS * A10_USD_PER_SECOND,
  };
}

export function formatSpendPreview(skillId: string, estimate: SpendEstimate, billing: { meteredUsd: number } | { error: string }, lengthError?: string): string[] {
  const video = lengthError
    ? `unknown - could not read clip lengths (${lengthError}); every clip counted at the worst case`
    : `${estimate.videoSeconds.toFixed(1)} s of video${estimate.unknownClips ? ` (+${estimate.unknownClips} clip(s) with no stored extraction to measure, counted at the worst case)` : ''}`;
  const lines = [
    `Spend preview for ${skillId} - every tracker call bills A10 GPU time at $${A10_USD_PER_SECOND}/s (tracker/README.md):`,
    `  clips:      ${estimate.clips} clip(s), each tracked once`,
    `  video:      ${video}`,
    `  estimate:   ~$${estimate.estimatedUsd.toFixed(2)} (${Math.round(estimate.estimatedGpuSeconds)} GPU s; pessimistic: ${MEASURED_GPU_SECONDS_PER_CALL} GPU s per call`
      + ` + ${MEASURED_GPU_SECONDS_PER_CLIP_SECOND.toFixed(1)} GPU s per video second, from the two live A10 runs)`,
    `  worst case: $${estimate.worstCaseUsd.toFixed(2)} (every call running to call_track.py's ${CALL_TRACK_WAIT_SECONDS} s cancel bound)`,
  ];
  if ('error' in billing) {
    lines.push(`  Modal:      could not read Modal billing (${billing.error}). Check it before confirming:`
      + ' uv run --project tracker modal billing summary (or the Modal dashboard).');
    return lines;
  }
  lines.push(`  Modal:      $${billing.meteredUsd.toFixed(2)} metered this billing cycle of the US$${MODAL_MONTHLY_CAP_USD} cap`);
  if (billing.meteredUsd + estimate.worstCaseUsd > MODAL_MONTHLY_CAP_USD) {
    lines.push(`  WARNING: this cycle's usage plus this run's worst case exceeds the US$${MODAL_MONTHLY_CAP_USD} cap (docs/DEPLOYMENT.md § Modal budget).`
      + ' Modal stops work at the cap; never raise it without Travis.');
  }
  return lines;
}

/** The reviewed result of one analysis, as plain JSON - the same values the
 * report stores, so a re-analysis compares like with like (a NaN becomes
 * null on both sides). */
export function resultOf(analysis: { phases: Phases; side: string; lateralityConfident: boolean; lateralityMargin: unknown; metrics: object; fps: number; canonicalYawDegrees: number }): ClipResult {
  const { phases, side, lateralityConfident, lateralityMargin, metrics, fps, canonicalYawDegrees } = analysis;
  return JSON.parse(JSON.stringify({ phases, side, lateralityConfident, lateralityMargin, metrics, fps, canonicalYawDegrees })) as ClipResult;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Key order cannot make two equal metrics look different. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => isRecord(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b))) : inner) ?? 'undefined';
}

/** Every way `recomputed` differs from what the person reviewed, in phases,
 * side, fps, canonical yaw or metrics. Empty means `--apply` writes exactly what was reviewed. */
export function resultDifferences(reviewed: ClipResult, recomputed: ClipResult): string[] {
  const phases = changedPhases(recomputed.phases as unknown as Phases, reviewed.phases as unknown as Phases).map((change) => `phase ${change}`);
  const side = reviewed.side === recomputed.side ? [] : [`side ${reviewed.side}->${recomputed.side}`];
  const names = [...new Set([...Object.keys(reviewed.metrics), ...Object.keys(recomputed.metrics)])].sort();
  const metrics = names
    .filter((name) => stableJson(reviewed.metrics[name]) !== stableJson(recomputed.metrics[name]))
    .map((name) => `metric ${changedMetrics({ [name]: recomputed.metrics[name] }, { [name]: reviewed.metrics[name] })[0] ?? `${name} changed`}`);
  // Apply writes fps and canonicalYawDegrees to the row, so a drift in either is a drift in what was reviewed.
  // Exact equality, like the rest: both sides are the same deterministic analysis of the same stored tracks.
  const fps = reviewed.fps === recomputed.fps ? [] : [`fps ${reviewed.fps}->${recomputed.fps}`];
  const yaw = reviewed.canonicalYawDegrees === recomputed.canonicalYawDegrees ? [] : [`canonicalYawDegrees ${reviewed.canonicalYawDegrees}->${recomputed.canonicalYawDegrees}`];
  return [...phases, ...side, ...fps, ...yaw, ...metrics];
}

export function compareWithPrevious(result: ClipResult, previous: StoredSummary | null): ClipChanges {
  return {
    phases: changedPhases(result.phases as unknown as Phases, (previous?.phases ?? null) as Phases | null),
    side: previous?.side === result.side ? null : `${previous?.side ?? 'none'}->${result.side}`,
    metrics: changedMetrics(result.metrics, previous?.metrics),
  };
}

function lateralityText(confident: boolean, margin: unknown): string {
  const basis = isRecord(margin) ? margin.basis : undefined;
  const detail = basis === 'both_limbs' && typeof (margin as { marginRatio?: unknown }).marginRatio === 'number'
    ? `both limbs, margin ${((margin as { marginRatio: number }).marginRatio).toFixed(2)}`
    : basis === 'single_limb' ? 'single limb' : basis === 'no_evidence' ? 'no evidence' : JSON.stringify(margin);
  return `laterality ${confident ? 'confident' : 'NOT confident'} (${detail})`;
}

function storedText(entry: TrackedClip): string {
  if (!entry.previous) return 'no stored extraction - every phase and metric is new';
  const { phases, side, metrics } = entry.changes;
  return `${entry.previous.extractionSource ?? 'unknown-source'} row ${entry.previous.extractionId.slice(0, 8)}: `
    + [phases.length ? `phases ${phases.join(', ')}` : 'phases unchanged', side ? `side ${side}` : 'side unchanged',
      metrics.length ? `metrics ${metrics.join(', ')}` : 'metrics unchanged'].join(' | ');
}

/** One clip of the review: phases, side, laterality confidence and every
 * change against the stored row - what a person needs to approve a write. */
export function formatClipEntry(entry: ClipEntry): string[] {
  if (entry.status === 'failed') return [`${entry.label}: FAILED - ${entry.error}`];
  const { result } = entry;
  return [
    `${entry.label}: OK - tracker ${entry.trackerVersion}, ${entry.gpuSeconds.toFixed(1)} GPU s, ${entry.clipSeconds.toFixed(1)} s of video`,
    `    phases     ${Object.entries(result.phases).map(([phase, frame]) => `${phase} ${frame}`).join(', ')}`,
    `    side       ${result.side}, ${lateralityText(result.lateralityConfident, result.lateralityMargin)}`,
    `    vs stored  ${storedText(entry)}`,
  ];
}

function clipProblem(clip: unknown): string | null {
  if (!isRecord(clip) || typeof clip.clipId !== 'string' || typeof clip.label !== 'string') return 'no clip id or label';
  if (clip.status === 'failed') return typeof clip.error === 'string' ? null : 'failed without a reason';
  if (clip.status !== 'ok') return `unknown status ${String(clip.status)}`;
  if (typeof clip.tracksPath !== 'string' || typeof clip.trackerVersion !== 'string' || clip.trackerVersion === ''
    || typeof clip.gpuSeconds !== 'number' || !Number.isFinite(clip.gpuSeconds)) return 'no tracks path, tracker version or GPU seconds';
  const result = clip.result;
  if (!isRecord(result) || !isRecord(result.phases) || typeof result.side !== 'string' || !isRecord(result.metrics)) return 'no reviewed result';
  return null;
}

/** A stored report, refused unless it is exactly the run being applied. */
export function parseRunReport(raw: unknown, expected: { skill: string; runId: string }): RunReport {
  const fail = (why: string): never => { throw new Error(`run report ${expected.runId}: ${why}`); };
  if (!isRecord(raw)) return fail('is not a JSON object');
  if (raw.format !== RUN_REPORT_FORMAT) fail(`has format ${String(raw.format)}, expected ${RUN_REPORT_FORMAT}`);
  if (raw.skill !== expected.skill) fail(`is for skill ${String(raw.skill)}, not ${expected.skill}`);
  if (raw.runId !== expected.runId) fail(`is for run ${String(raw.runId)}`);
  if (!Array.isArray(raw.clips)) fail('has no clip list');
  (raw.clips as unknown[]).forEach((clip, index) => {
    const problem = clipProblem(clip);
    if (problem) fail(`clip ${index}: ${problem}`);
  });
  return raw as unknown as RunReport;
}
