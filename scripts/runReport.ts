// Honest exit codes for the loop-over-a-work-list scripts in this directory.
//
// The shape these scripts share: iterate a list of items, `continue` past any
// item that cannot be handled (video not on disk, download failed), then print
// a closing line. The trap is that `continue` keeps the loop healthy while
// losing the fact that no work happened - so a run where every item was
// skipped printed "Done." and exited 0, which is indistinguishable from a
// fully successful run to any caller, and to a handoff note written from the
// last line of output.
//
// These helpers make the tally - not the absence of a thrown error - decide
// both the closing line and the exit code.

export interface RunTally {
  /** Items that produced their intended side effect. */
  completed: number;
  /** Items the loop gave up on. Each is expected to have been warned about individually. */
  skipped: number;
}

/**
 * A run that accomplished nothing must not look like a run that succeeded.
 *
 * A *partial* run stays 0 on purpose: having only one skill's clips present
 * locally is a legitimate working state, and failing the whole run for it would
 * make the non-zero exit too noisy to mean anything. The skip count in
 * `formatRunSummary` is what keeps a partial run visible.
 *
 * An empty work list is 0 too - nothing to do is not a failure. (Both current
 * callers handle an empty list before reaching here: renderExtractionStills
 * throws, downloadReferenceClips returns early.)
 */
export function runExitCode(tally: RunTally): 0 | 1 {
  return tally.completed === 0 && tally.skipped > 0 ? 1 : 0;
}

/**
 * One line carrying both numbers, e.g. `Rendered 11 extraction(s), skipped 0.`
 * When the tally is a total failure the line says so in words as well, because
 * the exit code is invisible in scrollback and in a pasted log.
 *
 * `verb` is past tense ("Rendered", "Downloaded") and is reused lowercased in
 * the failure clause.
 */
export function formatRunSummary(tally: RunTally, labels: { verb: string; noun: string }): string {
  const line = `${labels.verb} ${tally.completed} ${labels.noun}(s), skipped ${tally.skipped}.`;
  if (runExitCode(tally) === 0) return line;
  return `${line} FAILED - nothing was ${labels.verb.toLowerCase()}.`;
}
