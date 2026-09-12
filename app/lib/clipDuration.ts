/** The longest attempt this app will process, enforced on BOTH ways a clip
 * gets in - see `tooLongMessage` for why the library path needs its own
 * check rather than trusting the picker.
 *
 * This is not a UI preference, it is what bounds the landmark payload:
 * on-device extraction produces ~5 KB of JSON per frame, and every frame
 * goes to `POST /v1/attempts/:id/submit-extraction` in one body (ADR 0015).
 * 20s at 60fps is ~6 MB, which is what api/src/routes/attempts.ts's
 * SUBMIT_EXTRACTION_BODY_LIMIT_BYTES is sized against. Raising this without
 * raising that one puts the 413 back. */
export const MAX_ATTEMPT_DURATION_SECONDS = 20;

/**
 * The user-facing rejection for a clip that is too long to process, or null
 * if it is fine.
 *
 * expo-image-picker's `videoMaxDuration` does NOT trim a library pick on
 * iOS - it only bounds recording inside the picker, so a minutes-long clip
 * from Photos comes back at full length with the option silently ignored.
 * That is how a golf swing reached the extractor as ~1,800 frames and the
 * upload failed server-side. Checking the returned asset's real duration is
 * the only enforcement that actually holds.
 *
 * `durationMs` is null/undefined when the picker reports no duration
 * metadata; that passes rather than blocks - an unknown-length clip is
 * still bounded by the server's own body limit, and refusing a clip on
 * missing metadata would reject valid recordings for no reason.
 */
export function tooLongMessage(durationMs: number | null | undefined): string | null {
  if (durationMs == null) return null;
  // Rounded to whole seconds first: a clip recorded right at the cap comes
  // back as e.g. 20,041ms, which is the cap, not a violation of it.
  const seconds = Math.round(durationMs / 1000);
  if (seconds <= MAX_ATTEMPT_DURATION_SECONDS) return null;
  return `That clip is ${seconds}s. Trim it to ${MAX_ATTEMPT_DURATION_SECONDS}s or less - just your attempt.`;
}
