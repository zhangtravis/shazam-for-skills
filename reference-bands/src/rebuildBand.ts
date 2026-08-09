import { buildToleranceProfile, resolveLaterality, longestLateralitySegment, type ContractMetrics, type LateralityConfig, type MetricToleranceProfile } from 'pipeline';
import type { ClipSource, SkillId, SupabaseStore } from 'supabase-client';

export interface RebuildOptions {
  /** Only clips with this `video_clips.source` contribute. Omit to pool
   * every reference clip regardless of provenance.
   *
   * This is the control that keeps ADR 0011 honest: the 8 clips seeded from
   * scripts/downloads/ are the previous build's user-uploaded footage, which
   * that ADR says "cannot define correct form". They carry source=null, so
   * asking for 'synthetic' excludes them without deleting anything. */
  source?: ClipSource;
  /** Below this many clips the result is flagged, never blocked. Default 5. */
  minClips?: number;
  /** Per-metric band-width bounds, from content/skills.json's
   * `metricTolerances`. Required: this package composes pipeline, and
   * pipeline never reads config from disk. */
  tolerances: MetricToleranceProfile;
  /** The skill's declared laterality config, from content/skills.json's
   * `laterality` block. Required for the same reason `tolerances` is: this
   * function re-derives each contributing clip's laterality CONFIDENCE from
   * its own stored `landmarks` (see below) rather than trusting whatever the
   * ingest script computed at write time, and doing that needs the config
   * `resolveLaterality` was run with. */
  laterality: LateralityConfig;
}

export interface RebuildResult {
  skill: SkillId;
  nClips: number;
  bandId: string;
  /** nClips < minClips. The band is still written - callers decide what to
   * say about it. At nClips === 1 every band has min === max === mean and
   * flags essentially any attempt as wrong (see `aggregateToleranceBand`). */
  belowFloor: boolean;
  minClips: number;
  sourceExtractionIds: string[];
  /** Clip labels that contributed, in the order they were aggregated -
   * the provenance a human needs to go re-watch a suspect band. */
  labels: string[];
  /** Clip labels that matched `source` but were excluded because
   * `resolveLaterality` couldn't confidently tell which limb is dominant on
   * that clip (see `laterality.ts`'s `CONFIDENCE_MARGIN_RATIO`). An
   * unconfident pick may be measuring the wrong limb entirely - see GitHub
   * issue #9 and docs/PIPELINE.md §4.2 - so it must not silently widen or
   * corrupt the only band a skill has, the same reasoning `source` filtering
   * already applies to unvalidated provenance. Empty, not absent, when
   * nothing was excluded - callers can check `.length` without an
   * existence check. */
  excludedForAmbiguousLaterality: string[];
}

/**
 * Re-derives a skill's tolerance band from the pose_extractions currently in
 * the database, and upserts it.
 *
 * **Re-derivation, never accumulation.** The band is a pure function of the
 * stored extractions: nothing is folded into running state. That matters
 * because `aggregateToleranceBand` uses raw min/max, and min/max have no
 * inverse - a clip folded into a band incrementally could never be removed.
 * Re-deriving means deleting a bad clip's extraction row and re-running is a
 * complete fix, which is the only recovery mechanism ADR 0011 leaves in place
 * after dropping both validation gates.
 *
 * It also makes this function idempotent and stateless, so the same code runs
 * as a laptop CLI today and behind an HTTP route once extraction stops being
 * laptop-bound (#12/#13). Nothing here touches the filesystem, a browser, or
 * process.argv, and it returns `belowFloor` rather than printing a warning -
 * a CLI prints, a route puts it in a response body.
 *
 * **`source` is not the only filter.** A clip matching `options.source` can
 * still be excluded if its laterality pick isn't confident (see #9's
 * abstention mechanism and `excludedForAmbiguousLaterality` above) - an
 * unconfident pick may be measuring the wrong limb entirely, which is the
 * same "one clip corrupts the only band a skill has" risk `source`
 * filtering exists to guard against, just from a different cause. This is
 * the ONE place that check happens: every caller of this function gets it
 * for free, rather than each ingest script having to remember to check
 * `analyzeReferenceClip`'s `lateralityConfident` field itself.
 */
export async function rebuildReferenceBand(
  store: SupabaseStore,
  skill: SkillId,
  options: RebuildOptions,
): Promise<RebuildResult> {
  const minClips = options.minClips ?? 5;

  const extractions = await store.getLatestPoseExtractionsForSkill(skill, 'reference');
  const sourceFiltered = options.source
    ? extractions.filter((e) => e.clip.source === options.source)
    : extractions;

  // Re-derive confidence from each extraction's OWN stored landmarks, not
  // whatever the ingest script computed at write time - nothing here
  // persists lateralityConfident/marginRatio today (see #9), and this
  // function's whole design is "a pure function of stored extractions", so
  // this is where that has to be recomputed, once, for every caller.
  const contributing: typeof sourceFiltered = [];
  const excludedForAmbiguousLaterality: string[] = [];
  for (const e of sourceFiltered) {
    // Trimmed to `longestLateralitySegment` first - see that function's doc
    // comment (pipeline's validity.ts) and ondevice-parity-findings.md's
    // "Case 1": a hallucinated tail on the raw landmarks can otherwise
    // inflate the excursion signal enough to flip which limb looks dominant.
    const { confident } = resolveLaterality(longestLateralitySegment(e.landmarks), options.laterality);
    if (confident) contributing.push(e);
    else excludedForAmbiguousLaterality.push(e.clip.label ?? e.clip.id);
  }

  if (contributing.length === 0) {
    const qualifier = options.source ? ` with source='${options.source}'` : '';
    const ambiguousNote = excludedForAmbiguousLaterality.length > 0
      ? ` ${excludedForAmbiguousLaterality.length} matched but had an ambiguous laterality pick: ${excludedForAmbiguousLaterality.join(', ')}.`
      : '';
    throw new Error(
      `rebuildReferenceBand: no pose extractions for skill "${skill}"${qualifier}. ` +
        `Ingest at least one reference clip first (npm run ingest-references ${skill}). ` +
        `${extractions.length} reference extraction(s) exist in total.${ambiguousNote}`,
    );
  }

  const profile = buildToleranceProfile(
    contributing.map((e) => e.features as ContractMetrics),
    options.tolerances,
  );
  const sourceExtractionIds = contributing.map((e) => e.id);

  const band = await store.upsertReferenceBand({ skill, metrics: profile, sourceExtractionIds });

  return {
    skill,
    nClips: contributing.length,
    bandId: band.id,
    belowFloor: contributing.length < minClips,
    minClips,
    sourceExtractionIds,
    excludedForAmbiguousLaterality,
    labels: contributing.map((e) => e.clip.label ?? e.clip.id),
  };
}
