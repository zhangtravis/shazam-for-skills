import AVFoundation
import Foundation
import MediaPipeTasksVision
import UIKit

/// The canonical on-device extraction implementation - see
/// ExtractionOutput.swift's own doc comment for why this file's location
/// matters (mac-reference-harness/ sources it directly, not a copy).
/// Descended unchanged in substance from the pure-Swift and RN-bridge test
/// harnesses in docs/ondevice-parity/ (both already validated bit-identical
/// to each other and closely matching the Python server pipeline on 6/8 real
/// clips - see /ondevice-parity-findings.md) - the one addition here is the
/// `delegate` parameter, added to let this spot-check GPU vs CPU accuracy
/// before defaulting production to GPU (ADR 0015's decision #5), which the
/// experiment harnesses never needed since they deliberately forced CPU only.
public enum ExtractionDelegate: String {
    case cpu
    case gpu
}

enum PoseExtractionHarness {

    /// Same rounding rule as extract_poses.py's `frame_timestamp_ms`:
    /// `floor(x + 0.5)`, not a "round half to even"/banker's-rounding
    /// function - every extractor must agree on which physical instant a
    /// frame index names, or two extractors sample different moments of the
    /// same clip and "disagree" for a reason that has nothing to do with the
    /// model itself.
    ///
    /// Used only when a sample buffer carries no valid presentation time -
    /// see `extract`, which prefers the real one.
    static func frameTimestampMs(frameIdx: Int, fps: Double) -> Int {
        Int(floor(Double(frameIdx) / fps * 1000.0 + 0.5))
    }

    /// The frame's OWN presentation time, in milliseconds, or nil if the
    /// sample buffer doesn't carry one.
    ///
    /// This is what the app seeks to when it grabs that frame's still
    /// (`stillSeekMs`, pipeline), so it has to be the instant the video
    /// itself displays this frame - not `frameIdx / fps`, which is only the
    /// same thing when every frame is exactly 1/fps apart. A phone recording
    /// whose frame rate dips (low light, thermal throttling) drifts away from
    /// it frame by frame, and nothing downstream can recover the difference.
    static func presentationTimestampMs(of sampleBuffer: CMSampleBuffer) -> Double? {
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        guard pts.isValid && !pts.isIndefinite else { return nil }
        return CMTimeGetSeconds(pts) * 1000.0
    }

    /// The `UIImage.Orientation` that turns a track's raw decoded buffers
    /// upright, derived from the rotation angle its `preferredTransform`
    /// encodes. Rounded to whole degrees before matching: the transform is
    /// built from sin/cos, so an exact comparison against `.pi / 2` is a
    /// float-equality bet on values the framework never promised to be exact.
    ///
    /// An unrotated track (identity transform) yields `.up`, which is why
    /// consulting this unconditionally is safe for the reference-clip path too -
    /// `mac-reference-harness` shares this exact source file (via project.yml,
    /// not a copy) and ingests landscape YouTube footage, where this is a
    /// no-op.
    static func displayOrientation(of transform: CGAffineTransform) -> UIImage.Orientation {
        let degrees = Int(round(atan2(transform.b, transform.a) * 180 / .pi))
        switch ((degrees % 360) + 360) % 360 {
        case 90: return .right
        case 180: return .down
        case 270: return .left
        default: return .up
        }
    }

    /// Rotates decoded frames into upright, correctly-sized buffers before they
    /// reach MediaPipe.
    ///
    /// We do this ourselves rather than passing `orientation:` to `MPImage`,
    /// which looks like the obvious fix and is not. Measured on a real
    /// library-picked iPhone clip (1280x720 buffer, rotation -90), same
    /// footage, same build, only this line differing:
    ///
    ///   raw buffer, no orientation  -> 102/130 frames, coherent but SIDEWAYS
    ///   MPImage(orientation:)       ->  77/130 frames, subject collapsed small
    ///   rotate here, orientation up -> see verifyRotationHandling.ts
    ///
    /// The middle row is the trap: MediaPipe rotates the image for inference
    /// but appears to fit the result back into the ORIGINAL canvas dimensions,
    /// so a 720x1280 upright frame is squeezed into 1280x720 - the subject
    /// shrinks by ~0.56 and detection drops. No coordinate transform recovers
    /// that, because the scale and letterbox offset are not reported.
    ///
    /// Rotating here sidesteps all of it: MediaPipe receives a genuine
    /// 720x1280 upright frame, so its normalised landmarks are already in
    /// display space - the space the phase stills
    /// (`AVAssetImageGenerator.appliesPreferredTrackTransform = true`) and
    /// every vertical-axis metric in `pipeline` already assume.
    private final class FrameRotator {
        private let context: CIContext
        private let pool: CVPixelBufferPool
        private let exifOrientation: Int32

        /// - Returns: nil for an unrotated track, so the no-op case keeps the
        ///   original zero-copy path rather than paying for a render per frame.
        init?(orientation: UIImage.Orientation, uprightWidth: Int, uprightHeight: Int) {
            switch orientation {
            case .right: exifOrientation = 6
            case .left: exifOrientation = 8
            case .down: exifOrientation = 3
            default: return nil
            }
            context = CIContext(options: [.useSoftwareRenderer: false])

            let attributes: [String: Any] = [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: uprightWidth,
                kCVPixelBufferHeightKey as String: uprightHeight,
                kCVPixelBufferIOSurfacePropertiesKey as String: [:],
            ]
            var created: CVPixelBufferPool?
            guard CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &created) == kCVReturnSuccess,
                  let pool = created else {
                return nil
            }
            self.pool = pool
        }

        func upright(_ source: CVPixelBuffer) throws -> CVPixelBuffer {
            var rotated: CVPixelBuffer?
            guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &rotated) == kCVReturnSuccess,
                  let destination = rotated else {
                throw NSError(domain: "PoseExtractionHarness", code: 4,
                              userInfo: [NSLocalizedDescriptionKey: "could not allocate a rotated frame buffer"])
            }
            context.render(CIImage(cvPixelBuffer: source).oriented(forExifOrientation: exifOrientation), to: destination)
            return destination
        }
    }

    /// - Parameters:
    ///   - videoURL: local file URL of the clip to extract - a real
    ///     recorded/picked attempt's `file://` URI on iPhone, or a staged
    ///     reference clip's local path when invoked from
    ///     mac-reference-harness on a Mac (via Simulator).
    ///   - fps: the SAME fps `scripts/probeVideo.ts` (ffprobe) would report
    ///     for this clip - keeping the timestamp basis identical to the
    ///     Python path leaves the pose ENGINE as the only variable, per
    ///     `pythonExtraction.ts`'s own `fps` option doc comment. Callers
    ///     that don't have an independent fps source (the app, extracting a
    ///     just-recorded clip) should read the container's own declared
    ///     rate via AVAsset rather than guessing.
    ///   - modelURL: local file URL of pose_landmarker_full.task - MUST be
    ///     the same file `scripts/models/pose_landmarker_full.task` is
    ///     (see this module's Resources/README.md) - a different model
    ///     release would confound "the iOS binding measures differently"
    ///     with "the iOS app is running a different model," which are not
    ///     the same question.
    ///   - delegate: `.cpu` or `.gpu`. Production default is decided by
    ///     ADR 0015's spot-check, not hardcoded here - callers pass it
    ///     explicitly.
    ///   - onProgress: called with the fraction of the clip processed so far,
    ///     in [0, 1], at most once per whole percent, and always with exactly
    ///     1 once decoding finishes. Optional so the reference-clip harness,
    ///     which shows no progress UI, calls this unchanged.
    static func extract(
        videoURL: URL,
        fps: Double,
        modelURL: URL,
        delegate: ExtractionDelegate,
        numPoses: Int = 1,
        onProgress: ((Double) -> Void)? = nil
    ) throws -> ExtractionResultJSON {
        let asset = AVURLAsset(url: videoURL)
        guard let track = asset.tracks(withMediaType: .video).first else {
            throw NSError(domain: "PoseExtractionHarness", code: 1, userInfo: [NSLocalizedDescriptionKey: "no video track in \(videoURL)"])
        }
        let naturalSize = track.naturalSize.applying(track.preferredTransform)
        let width = Int(abs(naturalSize.width))
        let height = Int(abs(naturalSize.height))

        // A portrait iPhone recording is NOT stored portrait: the sensor writes
        // a landscape pixel buffer plus a `preferredTransform` on the track
        // meaning "rotate this for display". AVAssetReader hands back the raw,
        // untransformed buffer, so without this MediaPipe sees the subject
        // lying on their side. That is what shipped: stills were upright
        // (PoseExtractorModule's generator sets appliesPreferredTrackTransform
        // = true) while landmarks came back in the rotated frame, so every
        // skeleton overlay drew sideways, detection ran at 102/130 frames on a
        // real clip, and every vertical-axis metric measured the wrong axis.
        //
        // `rotator` is nil for an already-upright track, which is every
        // reference clip - that path is unchanged and pays nothing.
        let rotator = FrameRotator(
            orientation: Self.displayOrientation(of: track.preferredTransform),
            uprightWidth: width,
            uprightHeight: height
        )

        // AVAssetReader does ONE sequential decode pass with no seeking -
        // deliberately, matching extract_poses.py's own top comment
        // ("Decode every frame once... no seeking") and ADR 0012's finding
        // that PER-FRAME SEEKING (the retired browser/WASM harness) was a
        // larger source of extractor-to-extractor divergence than float
        // precision on variable-frame-rate phone footage. Using
        // AVAssetReader here keeps that variable OUT of the platform
        // comparison, so a measured difference is attributable to the pose
        // engine/binding, not to a decode-methodology difference this
        // harness introduced on its own.
        let reader = try AVAssetReader(asset: asset)
        let outputSettings: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        ]
        let trackOutput = AVAssetReaderTrackOutput(track: track, outputSettings: outputSettings)
        trackOutput.alwaysCopiesSampleData = false
        reader.add(trackOutput)
        guard reader.startReading() else {
            throw reader.error ?? NSError(domain: "PoseExtractionHarness", code: 2, userInfo: [NSLocalizedDescriptionKey: "AVAssetReader failed to start"])
        }

        let options = PoseLandmarkerOptions()
        options.baseOptions.modelAssetPath = modelURL.path
        options.baseOptions.delegate = delegate == .gpu ? .GPU : .CPU
        options.runningMode = .video
        // 1 by default, which is every caller's historical behaviour. Above 1,
        // every detected person is carried in each frame's `poses` and the
        // reader picks the athlete (`pipeline/src/subject.ts`). This matters
        // because MediaPipe returns ONE pose with no indication that anyone
        // else was in frame: measured on real volleyball footage, a clip of a
        // hitter with a blocker standing at the net extracted cleanly - 100%
        // detection, no discontinuity - as an extraction OF THE BLOCKER, with
        // the hitter's jump absent from the data entirely.
        options.numPoses = max(1, numPoses)

        let poseLandmarker = try PoseLandmarker(options: options)

        var results: [FrameResult] = []
        var frameIdx = 0
        var lastDetectTimestampMs = -1
        var progress = ExtractionProgress(expectedFrameCount: Self.expectedFrameCount(of: asset, track: track))

        while let sampleBuffer = trackOutput.copyNextSampleBuffer() {
            guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
                frameIdx += 1
                continue
            }
            // The frame's own presentation time where the container has one,
            // falling back to the index/fps rule for anything that doesn't.
            // MediaPipe needs a strictly increasing whole number, so it gets
            // the rounded value; what is RECORDED keeps the fraction, because
            // the still grabber seeks with it.
            let timestampMs = presentationTimestampMs(of: sampleBuffer) ?? Double(frameTimestampMs(frameIdx: frameIdx, fps: fps))
            let detectTimestampMs = max(lastDetectTimestampMs + 1, Int(timestampMs.rounded()))
            lastDetectTimestampMs = detectTimestampMs
            let uprightBuffer = try rotator?.upright(pixelBuffer) ?? pixelBuffer
            let mpImage = try MPImage(pixelBuffer: uprightBuffer)

            do {
                let result = try poseLandmarker.detect(videoFrame: mpImage, timestampInMilliseconds: detectTimestampMs)
                if let imageLandmarks = result.landmarks.first, let worldLandmarks = result.worldLandmarks.first {
                    // No coordinate mapping: the buffer handed to MediaPipe is
                    // already upright and correctly sized, so these normalised
                    // landmarks are display-space as they stand.
                    let image = imageLandmarks.map { [Double($0.x), Double($0.y), Double($0.z), Double($0.visibility ?? 0)] }
                    let world = worldLandmarks.map { [Double($0.x), Double($0.y), Double($0.z)] }
                    // `zip` rather than indexing: the two arrays are parallel
                    // per the SDK, and a truncating zip cannot crash if a
                    // future SDK version ever returns them ragged.
                    let poses = zip(result.landmarks, result.worldLandmarks).map { landmarks, worlds in
                        PoseResult(
                            image: landmarks.map { [Double($0.x), Double($0.y), Double($0.z), Double($0.visibility ?? 0)] },
                            world: worlds.map { [Double($0.x), Double($0.y), Double($0.z)] }
                        )
                    }
                    results.append(FrameResult(frameIdx: frameIdx, timestampMs: timestampMs, detected: true, image: image, world: world, poses: poses))
                } else {
                    results.append(FrameResult(frameIdx: frameIdx, timestampMs: timestampMs, detected: false, image: nil, world: nil, poses: nil))
                }
            } catch {
                // A detect() failure on one frame shouldn't abort the whole
                // clip - matches extract_poses.py's own per-frame tolerance
                // (an undetected frame is a normal, expected outcome, not an
                // error to propagate).
                results.append(FrameResult(frameIdx: frameIdx, timestampMs: timestampMs, detected: false, image: nil, world: nil, poses: nil))
            }
            frameIdx += 1
            if let onProgress, let fraction = progress.fractionToReport(afterFrames: frameIdx) {
                onProgress(fraction)
            }
        }

        if reader.status == .failed {
            throw reader.error ?? NSError(domain: "PoseExtractionHarness", code: 3, userInfo: [NSLocalizedDescriptionKey: "AVAssetReader failed mid-decode"])
        }

        // frameCount is what was ACTUALLY decoded, not a container estimate -
        // same reasoning as extract_poses.py's own comment on this exact
        // field (some encoders' metadata frame counts are wrong).
        onProgress?(1)
        return ExtractionResultJSON(width: width, height: height, fps: fps, frameCount: results.count, results: results)
    }

    /// The container's own estimate of how many frames the decode loop will
    /// see - only ever a progress denominator, never a result field, because
    /// some encoders' metadata is wrong (see the `frameCount` comment above).
    /// Nil when the container declares no usable duration or rate.
    static func expectedFrameCount(of asset: AVAsset, track: AVAssetTrack) -> Int? {
        let seconds = CMTimeGetSeconds(asset.duration)
        let rate = Double(track.nominalFrameRate)
        guard seconds.isFinite, seconds > 0, rate > 0 else { return nil }
        return Int((seconds * rate).rounded())
    }
}
