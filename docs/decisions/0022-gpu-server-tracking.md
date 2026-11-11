# 0022. Track the full video on a GPU server, for attempts and references alike

**Date:** 2026-11-11
**Status:** Accepted. Supersedes [0015](0015-on-device-ios-extraction.md) and
[0018](0018-on-device-overlay-rendering.md), and ends the "video never leaves the phone" follow-up
recorded on [0014](0014-attempt-videos-live-on-device-not-in-the-cloud.md), whose original
upload-then-delete decision applies again.
**Deciders:** Travis (0014 and 0015 were Richard's; he had not been consulted when this was accepted)

## Context

Coaching is limited by what the phone tracks: 33 body landmarks from MediaPipe at a few key frames.
The ball and the racket are not tracked, so tennis contact is inferred from wrist height and was
4-6 frames early on real clips; arm rotation is invisible, which withdrew volleyball from v1; a
clip filmed from behind is refused because the body hides the racket arm. The redesign in
[`docs/superpowers/specs/2026-11-11-whole-video-coaching-design.md`](../superpowers/specs/2026-11-11-whole-video-coaching-design.md)
needs every frame tracked with several models (whole body, ball, implement), which is far beyond
what is comfortable to run, update and keep identical on a phone.

## Decision

The phone uploads the full clip. A GPU worker runs each skill's trackers over every frame and
returns tracks. Reference clips go through the same worker, so references and attempts are always
measured by one instrument. The uploaded video is deleted once tracking and stills are done. The
Python tracker never touches Supabase; TypeScript hands it a signed URL and stores its output.

## Consequences

- **Good:** any model a GPU can run; one instrument for references and attempts without the iOS
  Simulator harness; models change with a server deploy, not an app release; Android needs no
  separate extractor.
- **Cost:** GPU time per attempt, upload time and bandwidth, a new third-party processor named in
  `docs/PRIVACY.md`, and a privacy promise ("the video never leaves your phone") that is withdrawn.
- **Work:** every reference is re-tracked and every band rebuilt; `mac-reference-harness/` and
  `scripts/ingestReferencesIOS.ts` retire; stills and marks are no longer burned in on the phone.
- **Risk:** offline instant rejection of a bad clip (the phone ran `analyzeAttempt` before upload)
  goes away; a bad clip is now found after upload.

## Alternatives considered

- **Keep tracking on the phone (ADR 0015).** Proven parity and private, but limited to models small
  enough for a phone, every model change needs an app build, and Android has no extractor.
- **Body pose on the phone, ball and racket on the server.** Brings back two instruments for the
  same clip, the failure ADR 0012 measured. Rejected.
