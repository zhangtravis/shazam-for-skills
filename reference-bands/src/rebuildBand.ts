import { buildToleranceProfile, classifyCameraView, resolveLaterality, lateralitySegmentFor, type ContractMetrics, type LateralityConfig, type MetricToleranceProfile } from 'pipeline';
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
  /** The skill's declared `referenceView` (content/skills/<id>.json). Optional:
   * older callers or a skill that hasn't set one can omit it, and the
   * cross-clip mixed-view check below still runs.
   *
   * When present, `mixedViewWarning` ALSO fires if the contributing clips'
   * majority classification disagrees with this declaration - even when
   * every clip agrees WITH EACH OTHER. Without this, a skill whose clips are
   * all misclassified the SAME way (e.g. every golf clip's whole-clip
   * average reads coronal because of #40) produces `byView.size === 1` and
   * no warning at all, which is the exact silent-wrong-band risk the spec
   * named - agreement among clips is not the same thing as agreement with
   * the truth. Still ADVISORY ONLY: never throws, the band is still
   * written. */
  referenceView?: 'coronal' | 'sagittal';
  /**
   * Admit clips whose laterality pick is NOT confident. Off by default, and
   * it should stay off for anything a user sees.
   *
   * The exclusion this overrides exists because an unconfident pick may be
   * measuring the wrong limb entirely, and for basketball that means
   * `elbowAngle` and `stanceWidthRatio` read off the guide hand instead of
   * the shooting hand - a plausible number that is measuring the wrong arm.
   *
   * It exists because the abstention is not always evidence of bad footage.
   * `dominant_limb` picks the limb with greater wrist EXCURSION, and a free
   * throw is a near-symmetric two-handed motion until the guide hand comes
   * off, so a small margin is an ordinary reading for good footage rather
   * than a symptom in itself. What the margin CANNOT do is tell that case
   * apart from genuinely mistracked footage; only a human looking at the
   * clip can.
   *
   * Do not reach for a camera-view explanation here without checking the
   * data first. An earlier draft of this comment argued the near-tie was
   * expected because basketball is filmed coronally, citing the skill's
   * declared `referenceView`. That declaration says `coronal` and is
   * believed to be WRONG - `docs/GENERATING-REFERENCE-CLIPS.md` prescribes
   * "fixed side profile" and rejects front-on footage, and every stored
   * basketball reference extraction classifies sagittal, which is why every
   * rebuild prints a mixed-view warning. The cause of the low margin on
   * these particular clips is not established.
   *
   * So this is deliberately an explicit, per-run opt-in that a human has to
   * type, never a default and never inferred. `admittedAmbiguousLaterality`
   * records exactly which clips it let in, so a band built this way can
   * always be traced back. Prefer fixing the root cause (issue #9: a
   * laterality model that suits a coronal view, or a per-clip manual side
   * override) over reaching for this.
   */
  allowAmbiguousLaterality?: boolean;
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
  /** Clip labels that WOULD have been excluded for ambiguous laterality but
   * were admitted anyway because the caller passed
   * `allowAmbiguousLaterality`. Empty, not absent, when the option is off or
   * nothing was ambiguous. A non-empty value here means this band's numbers
   * may be measured on the wrong limb for these clips - it is the audit
   * trail for a deliberate, human-authorised compromise, and anything
   * reporting a band should surface it. */
  admittedAmbiguousLaterality: string[];
  /** Clip labels excluded because their stored analysis holds no metrics:
   * `analyzeReferenceClip` measured nothing on them (no complete motion, or
   * filmed from an angle the skill rejects). Counting them would make a
   * band look better sourced than it is. Empty, not absent. */
  excludedForNoMetrics: string[];
  /** Non-null when contributing clips straddle `classifyCameraView`
   * classifications (`pipeline/src/cameraAngle.ts`), OR (when
   * `options.referenceView` is given) when the clips' majority
   * classification disagrees with the skill's own declaration - see that
   * option's doc comment for why the second case matters on its own.
   * ADVISORY ONLY - never blocks, and the band is written regardless (see
   * `rebuildReferenceBand`'s doc comment on why exclusion is worse than a
   * below-floor band). It also comes from `computeCameraOrientation`'s
   * whole-clip average, which is unreliable for any skill that rotates a
   * lot during the motion itself (see #40) - treat this as "worth a human
   * glance", not as ground truth. */
  mixedViewWarning: string | null;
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
  const admittedAmbiguousLaterality: string[] = [];
  for (const e of sourceFiltered) {
    // Trimmed to `longestLateralitySegment` first - see that function's doc
    // comment (pipeline's validity.ts) and ondevice-parity-findings.md's
    // "Case 1": a hallucinated tail on the raw landmarks can otherwise
    // inflate the excursion signal enough to flip which limb looks dominant.
    const { confident } = resolveLaterality(lateralitySegmentFor(e.landmarks, options.laterality), options.laterality);
    if (confident) {
      contributing.push(e);
    } else if (options.allowAmbiguousLaterality) {
      // Still recorded as admitted-ambiguous, never silently promoted to a
      // normal contributor: the band is weaker than its nClips suggests and
      // the caller has to be able to say so.
      contributing.push(e);
      admittedAmbiguousLaterality.push(e.clip.label ?? e.clip.id);
    } else {
      excludedForAmbiguousLaterality.push(e.clip.label ?? e.clip.id);
    }
  }

  // After re-analysis a reference clip keeps only the metrics measured at
  // moments it actually contains (analyzeReferenceClip) - one with none left
  // contributes nothing and must not count toward the band's clip total.
  const excludedForNoMetrics: string[] = [];
  for (let i = contributing.length - 1; i >= 0; i--) {
    const e = contributing[i]!;
    if (Object.keys((e.features as ContractMetrics | null) ?? {}).length > 0) continue;
    excludedForNoMetrics.unshift(e.clip.label ?? e.clip.id);
    contributing.splice(i, 1);
  }

  if (contributing.length === 0) {
    const qualifier = options.source ? ` with source='${options.source}'` : '';
    const ambiguousNote = (excludedForAmbiguousLaterality.length > 0
      ? ` ${excludedForAmbiguousLaterality.length} matched but had an ambiguous laterality pick: ${excludedForAmbiguousLaterality.join(', ')}.`
      : '') + (excludedForNoMetrics.length > 0
      ? ` ${excludedForNoMetrics.length} matched but have no measurable metrics: ${excludedForNoMetrics.join(', ')}.`
      : '');
    throw new Error(
      `rebuildReferenceBand: no pose extractions for skill "${skill}"${qualifier}. ` +
        `Ingest at least one reference clip first (npm run ingest-references ${skill}). ` +
        `${extractions.length} reference extraction(s) exist in total.${ambiguousNote}`,
    );
  }

  // Uses canonical_yaw_degrees, already stored per extraction and read by
  // nothing until now (#40). A warning rather than a filter: with the band
  // floor at 5 clips, silently dropping half the set would produce a
  // below-floor band with no explanation, which is worse than a pooled band
  // that says so.
  //
  // A NULL canonical_yaw_degrees is its own 'unknown' bucket, never folded
  // into classifyCameraView (which would turn a MISSING measurement into a
  // confident, and likely wrong, "coronal" - classifyCameraView(0) reads
  // coronal). Unknown clips are excluded from both the cross-clip agreement
  // check and the declared-view comparison below - abstaining is honest;
  // guessing coronal is not.
  const byView = new Map<string, string[]>();
  const unknownLabels: string[] = [];
  for (const e of contributing) {
    const label = e.clip.label ?? e.clip.id;
    if (e.canonical_yaw_degrees == null) {
      unknownLabels.push(label);
      continue;
    }
    const view = classifyCameraView(e.canonical_yaw_degrees);
    const list = byView.get(view) ?? [];
    list.push(label);
    byView.set(view, list);
  }

  const mixedAcrossClips = byView.size > 1;
  // The largest bucket among KNOWN classifications - undefined only when
  // every contributing clip's yaw was null, in which case there is nothing
  // to compare the declaration against (silence, not a guessed agreement).
  const majorityView = [...byView.entries()].sort((a, b) => b[1].length - a[1].length)[0]?.[0];
  // Fires even when every clip agrees WITH EACH OTHER (byView.size === 1) -
  // see RebuildOptions.referenceView's doc comment for why that case is not
  // safe to skip: a skill whose clips are all misclassified the SAME way
  // would otherwise ship a wrong-plane band with no warning at all.
  const declaredViewDisagrees =
    options.referenceView !== undefined && majorityView !== undefined && majorityView !== options.referenceView;

  const mixedViewWarning =
    mixedAcrossClips || declaredViewDisagrees
      ? `Band pooled across ${byView.size} camera classification(s): ` +
        [...byView.entries()].map(([v, labels]) => `${v} (${labels.join(', ')})`).join('; ') +
        (unknownLabels.length > 0 ? `; unknown (${unknownLabels.join(', ')})` : '') +
        '. View-sensitive metrics will read camera angle as form variation, so this band\'s tolerances are wider ' +
        'than the form actually justifies.' +
        (declaredViewDisagrees
          ? ` The skill declares referenceView="${options.referenceView}", but the contributing clips' majority ` +
            `classification is "${majorityView}".`
          : '') +
        ' ADVISORY ONLY: canonical_yaw_degrees is a whole-clip average that is ' +
        'unreliable for any skill with significant rotation during the motion (#40) - confirm by eye before ' +
        'acting on this.'
      : null;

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
    admittedAmbiguousLaterality,
    excludedForNoMetrics,
    labels: contributing.map((e) => e.clip.label ?? e.clip.id),
    mixedViewWarning,
  };
}
