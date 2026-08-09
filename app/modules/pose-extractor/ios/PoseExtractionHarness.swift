import AVFoundation
import Foundation
import MediaPipeTasksVision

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
    static func frameTimestampMs(frameIdx: Int, fps: Double) -> Int {
        Int(floor(Double(frameIdx) / fps * 1000.0 + 0.5))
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
    static func extract(videoURL: URL, fps: Double, modelURL: URL, delegate: ExtractionDelegate) throws -> ExtractionResultJSON {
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
