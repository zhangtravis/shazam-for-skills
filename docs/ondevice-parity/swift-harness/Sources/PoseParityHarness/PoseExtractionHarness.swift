import AVFoundation
import Foundation
import MediaPipeTasksVision

/// The iOS-side half of the on-device vs server MediaPipe parity experiment
/// (see /docs/ondevice-parity/README.md and /ondevice-parity-findings.md at
/// the repo root). Mirrors extractor/extract_poses.py's own structure and
/// comments closely on purpose - the two files should be read side by side.
///
/// COULD NOT BE COMPILED OR RUN in the environment that wrote this (no full
/// Xcode installed - see ../README.md's "What's blocked" section). Written
/// against the officially documented MediaPipeTasksVision iOS API as of this
/// writing; verify method/property names against whatever `pod install`
/// actually resolves before trusting this compiles unmodified - flagged
/// inline wherever I'm least certain.
enum PoseExtractionHarness {

    /// Same rounding rule as extract_poses.py's `frame_timestamp_ms`:
    /// `floor(x + 0.5)`, not a "round half to even"/banker's-rounding
    /// function - Python's own comment there explains why this specific
    /// form matters: every extractor must agree on which physical instant a
    /// frame index names, or two extractors sample different moments of the
    /// same clip and "disagree" for a reason that has nothing to do with the
    /// model itself. Swift's `Int(x.rounded(.toNearestOrAwayFromZero))`
    /// would coincide with this for positive x, but is written out
    /// explicitly here rather than relied on, to keep the two files
    /// line-for-line comparable in intent.
    static func frameTimestampMs(frameIdx: Int, fps: Double) -> Int {
        Int(floor(Double(frameIdx) / fps * 1000.0 + 0.5))
    }

    /// - Parameters:
    ///   - videoURL: local file URL of the clip to extract (bundled as an
    ///     app resource for this test - see Resources/README in this
    ///     directory for which 5 clips to copy in, matching
    ///     scripts/ondeviceParityTest.ts's own CLIPS list exactly).
    ///   - fps: MUST be the same fps `scripts/probeVideo.ts` (ffprobe)
    ///     reported for this exact clip on the Python side - passed in
    ///     explicitly rather than read from `AVAssetTrack.nominalFrameRate`
    ///     here, for the identical reason `pythonExtraction.ts`'s own `fps`
    ///     option exists: keeping the timestamp basis identical on both
    ///     sides leaves the pose ENGINE as the only variable being tested.
    ///     See scripts/output/ondevice-parity/python-results.json for the
    ///     exact per-clip values already measured (all five test clips are
    ///     24.0fps as of this writing - verify this hasn't drifted before
    ///     reusing it blindly).
    ///   - modelURL: local file URL of pose_landmarker_full.task - copy the
    ///     SAME file already at scripts/models/pose_landmarker_full.task
    ///     into this app's bundle (see Resources/README) rather than
    ///     whatever a MediaPipe sample project fetches by default. A
    ///     DIFFERENT model file (even the same nominal "full" variant at a
    ///     different release) would confound "the iOS binding measures
    ///     differently" with "the iOS app is running a different model
    ///     entirely" - the two are not the same question, and only the
    ///     first is what this experiment is for.
    static func extract(videoURL: URL, fps: Double, modelURL: URL) throws -> ExtractionResultJSON {
        let asset = AVURLAsset(url: videoURL)
        guard let track = asset.tracks(withMediaType: .video).first else {
            throw NSError(domain: "PoseExtractionHarness", code: 1, userInfo: [NSLocalizedDescriptionKey: "no video track in \(videoURL)"])
        }
        let naturalSize = track.naturalSize.applying(track.preferredTransform)
        let width = Int(abs(naturalSize.width))
        let height = Int(abs(naturalSize.height))

        // AVAssetReader does ONE sequential decode pass with no seeking -
        // deliberately, matching extract_poses.py's own top comment
        // ("Decode every frame once... no seeking") and ADR 0012's finding
        // that PER-FRAME SEEKING (what the retired browser/WASM harness did)
        // was a larger source of extractor-to-extractor divergence than
        // float precision, on variable-frame-rate phone footage especially.
        // Using AVAssetReader here (rather than, say, seeking an AVPlayer
        // per frame, which would be the more "obvious" iOS-native approach)
        // keeps that variable OUT of this specific experiment, so a measured
        // difference is attributable to the pose engine/binding, not to a
        // decode-methodology difference this harness introduced on its own.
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

        // CPU delegate forced explicitly, not GPU/Metal/CoreML - isolates
        // model/runtime differences from hardware-acceleration numeric
        // differences, exactly per this experiment's Step 1 instruction.
        // NOTE ON VERIFICATION: `.CPU` is the documented enum case as of
        // recent MediaPipeTasksVision releases - confirm this against
        // whatever version `pod install` resolves; the API has had minor
        // naming churn across releases (e.g. `Delegate.cpu` vs `.CPU`) that
        // I could not check without building this.
        let options = PoseLandmarkerOptions()
        options.baseOptions.modelAssetPath = modelURL.path
        options.baseOptions.delegate = .CPU
        options.runningMode = .video
        options.numPoses = 1

        let poseLandmarker = try PoseLandmarker(options: options)

        var results: [FrameResult] = []
        var frameIdx = 0

        while let sampleBuffer = trackOutput.copyNextSampleBuffer() {
            guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
                frameIdx += 1
                continue
            }
            let timestampMs = frameTimestampMs(frameIdx: frameIdx, fps: fps)

            // MPImage(pixelBuffer:) is the documented initializer for a raw
            // camera/decoded frame - verify against current docs; some
            // MediaPipeTasksVision releases have offered both
            // MPImage(pixelBuffer:) and MPImage(uiImage:), and only the
            // former avoids an extra CVPixelBuffer -> UIImage -> internal
            // conversion round trip that could itself introduce a resize/
            // colorspace difference unrelated to the model.
            let mpImage = try MPImage(pixelBuffer: pixelBuffer)

            do {
                let result = try poseLandmarker.detect(videoFrame: mpImage, timestampInMilliseconds: timestampMs)
                if let imageLandmarks = result.landmarks.first, let worldLandmarks = result.worldLandmarks.first {
                    let image = imageLandmarks.map { [Double($0.x), Double($0.y), Double($0.z), Double($0.visibility ?? 0)] }
                    let world = worldLandmarks.map { [Double($0.x), Double($0.y), Double($0.z)] }
                    results.append(FrameResult(frameIdx: frameIdx, timestampMs: timestampMs, detected: true, image: image, world: world))
                } else {
                    results.append(FrameResult(frameIdx: frameIdx, timestampMs: timestampMs, detected: false, image: nil, world: nil))
                }
            } catch {
                // A detect() failure on one frame shouldn't abort the whole
                // clip - matches extract_poses.py's own per-frame tolerance
                // (an undetected frame is a normal, expected outcome, not an
                // error to propagate).
                results.append(FrameResult(frameIdx: frameIdx, timestampMs: timestampMs, detected: false, image: nil, world: nil))
            }
            frameIdx += 1
        }

        if reader.status == .failed {
            throw reader.error ?? NSError(domain: "PoseExtractionHarness", code: 3, userInfo: [NSLocalizedDescriptionKey: "AVAssetReader failed mid-decode"])
        }

        // frameCount is what was ACTUALLY decoded, not a container estimate -
        // same reasoning as extract_poses.py's own comment on this exact
        // field (some encoders' metadata frame counts are wrong).
        return ExtractionResultJSON(width: width, height: height, fps: fps, frameCount: results.count, results: results)
    }
}
