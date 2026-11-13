import AVFoundation
import ExpoModulesCore
import Foundation
import UIKit

/// Production Expo Native Module wrapping PoseExtractionHarness.swift (see
/// that file's own doc comment - this is the canonical extraction
/// implementation, shared unchanged with mac-reference-harness/ via
/// project.yml `sources:`, not a copy). See
/// docs/decisions/0015-on-device-ios-extraction.md for why this exists and
/// /ondevice-parity-findings.md for the evidence behind it.
///
/// Deliberately returns a JSON STRING rather than a native array/dictionary
/// the bridge would auto-convert - whatever the caller does with the result
/// (feed it to `pipeline`'s `analyzeAttempt`, upload it) reads the exact
/// same shape `extractor/extract_poses.py` and every other extraction path
/// in this repo produces, via one `JSON.parse`, not a bridge-specific one.
public class PoseExtractorModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PoseExtractor")

    // Fired during `extract` so the app can fill one real progress bar
    // instead of looping an animation. Carries `videoPath` so a listener can
    // ignore a different clip's extraction still finishing in the background.
    Events(PoseExtractorModule.extractProgressEvent)

    // Real attempt videos (from expo-camera / the library picker) don't come
    // with a known fps the way a downloaded reference clip does (ffprobe,
    // via scripts/probeVideo.ts) - this reads the container's own declared
    // rate so the app has a real value to pass into `extract`, matching
    // PoseExtractionHarness.extract's own doc comment on why fps must be
    // explicit, not re-guessed per call.
    AsyncFunction("probeFps") { (videoPath: String) -> Double in
      let asset = AVURLAsset(url: PoseExtractorModule.fileURL(from: videoPath))
      guard let track = asset.tracks(withMediaType: .video).first else {
        throw NSError(domain: "PoseExtractorModule", code: 1, userInfo: [NSLocalizedDescriptionKey: "no video track in \(videoPath)"])
      }
      return Double(track.nominalFrameRate)
    }

    AsyncFunction("probeVideo") { (videoPath: String) -> [String: Double] in
      try VideoUploadPreparation.probe(PoseExtractorModule.fileURL(from: videoPath))
    }

    AsyncFunction("exportForUpload") { (videoPath: String, maxLongEdgePx: Int) async throws -> String in
      try await VideoUploadPreparation.export(PoseExtractorModule.fileURL(from: videoPath), maxLongEdgePx: maxLongEdgePx)
    }

    // The bundled model's path, so JS doesn't need to know CocoaPods'
    // resource-bundling layout (whether `s.resource` lands files directly
    // in this pod's own bundle or in a nested `PoseExtractor.bundle` depends
    // on the exact CocoaPods/static_framework combination - handled here,
    // once, defensively, rather than in every JS call site). Returns nil if
    // Resources/*.task wasn't staged before building - see
    // Resources/README.md.
    Function("bundledModelPath") { () -> String? in
      PoseExtractorModule.bundledModelURL()?.path
    }

    // Keep the original four-argument bridge callable by older JavaScript.
    AsyncFunction("extract") { (videoPath: String, modelPath: String, fps: Double, delegate: String) -> String in
      try self.extractJSON(videoPath: videoPath, modelPath: modelPath, fps: fps, delegate: delegate, numPoses: 1)
    }

    // A separate method is capability-detectable before crossing the bridge.
    // Adding an optional Swift argument to `extract` still changes Expo's arity.
    AsyncFunction("extractMulti") { (videoPath: String, modelPath: String, fps: Double, delegate: String, numPoses: Int) -> String in
      try self.extractJSON(videoPath: videoPath, modelPath: modelPath, fps: fps, delegate: delegate, numPoses: numPoses)
    }

    // ADR 0015's "on-device overlay rendering" follow-up: grabs the exact
    // frames the app already knows are the key-frame phases (from its own
    // on-device `analyzeAttempt` call), so only ~4 small JPEGs need to leave
    // the device - never the full video. Returns local file:// paths, not
    // JPEG bytes, matching how a video URI is already passed around this
    // app rather than marshaling image data across the bridge as a string.
    AsyncFunction("extractStills") { (videoPath: String, timestampsMs: [Double]) -> [String] in
      let videoURL = PoseExtractorModule.fileURL(from: videoPath)
      return try PoseExtractorModule.extractStills(videoURL: videoURL, timestampsMs: timestampsMs)
    }

    // Issue #44: draws pipeline's overlay plan onto a still the app already
    // grabbed, so no attempt image ever round-trips through the server to
    // get a skeleton on it. Takes a JSON string for the same reason
    // `extract` RETURNS one - one JSON.parse/stringify at the boundary,
    // never a bridge-specific shape.
    AsyncFunction("renderOverlay") { (imagePath: String, planJson: String, outPath: String) -> String in
      try OverlayRenderer.render(
        imageURL: PoseExtractorModule.fileURL(from: imagePath),
        planJson: planJson,
        outURL: PoseExtractorModule.fileURL(from: outPath)
      )
    }
  }

  private func extractJSON(videoPath: String, modelPath: String, fps: Double, delegate: String, numPoses: Int) throws -> String {
    let result = try PoseExtractionHarness.extract(
      videoURL: PoseExtractorModule.fileURL(from: videoPath),
      fps: fps,
      modelURL: PoseExtractorModule.fileURL(from: modelPath),
      delegate: ExtractionDelegate(rawValue: delegate) ?? .cpu,
      numPoses: numPoses,
      onProgress: { [weak self] fraction in
        self?.sendEvent(PoseExtractorModule.extractProgressEvent, ["videoPath": videoPath, "fraction": fraction])
      }
    )
    let data = try JSONEncoder().encode(result)
    guard let json = String(data: data, encoding: .utf8) else {
      throw NSError(domain: "PoseExtractorModule", code: 2, userInfo: [NSLocalizedDescriptionKey: "failed to encode result as UTF-8 JSON"])
    }
    return json
  }

  static let extractProgressEvent = "onExtractProgress"

  /// A local `file://` URI (what expo-camera/expo-image-picker/expo-asset
  /// all hand back) parses directly via `URL(string:)`. Accepts a bare
  /// filesystem path too, defensively.
  private static func fileURL(from path: String) -> URL {
    if let url = URL(string: path), url.scheme != nil {
      return url
    }
    return URL(fileURLWithPath: path)
  }

  /// One JPEG per requested timestamp, written to the caller's temp
  /// directory under a fresh UUID subfolder (so two attempts in flight at
  /// once can't collide on filename). Zero tolerance is required, not just
  /// nice-to-have: `AVAssetImageGenerator`'s default tolerance is
  /// `.positiveInfinity` on both sides, which lets it snap every request to
  /// the SAME nearby keyframe for speed - confirmed directly against a real
  /// clip (docs/ondevice-parity/verify-extract-stills.swift) where all 4
  /// phase timestamps, spanning 3+ seconds, came back as byte-identical
  /// images under the default tolerance. Zero tolerance forces a real
  /// per-timestamp decode instead.
  private static func extractStills(videoURL: URL, timestampsMs: [Double]) throws -> [String] {
    let asset = AVURLAsset(url: videoURL)
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero

    let outDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

    var outputPaths: [String] = []
    for timestampMs in timestampsMs {
      let time = CMTime(seconds: timestampMs / 1000.0, preferredTimescale: 90_000)
      let cgImage = try generator.copyCGImage(at: time, actualTime: nil)
      let uiImage = UIImage(cgImage: cgImage)
      guard let jpegData = uiImage.jpegData(compressionQuality: 0.9) else {
        throw NSError(domain: "PoseExtractorModule", code: 4, userInfo: [NSLocalizedDescriptionKey: "failed to encode still as JPEG"])
      }
      let outURL = outDir.appendingPathComponent("\(Int(timestampMs)).jpg")
      try jpegData.write(to: outURL)
      outputPaths.append(outURL.absoluteString)
    }
    return outputPaths
  }

  /// CocoaPods' `s.resource` on a `static_framework` pod can land files
  /// either directly in this pod's own bundle or in a nested
  /// `PoseExtractor.bundle` depending on the exact CocoaPods version/build
  /// settings combination - checked both ways rather than assumed, since
  /// this couldn't be verified without a real build when written (see
  /// docs/decisions/0015-on-device-ios-extraction.md's testing notes for
  /// which one this environment actually resolved to).
  private static func bundledModelURL() -> URL? {
    let podBundle = Bundle(for: PoseExtractorModule.self)
    if let direct = podBundle.url(forResource: "pose_landmarker_full", withExtension: "task") {
      return direct
    }
    if let resourceBundleURL = podBundle.url(forResource: "PoseExtractor", withExtension: "bundle"),
       let resourceBundle = Bundle(url: resourceBundleURL) {
      return resourceBundle.url(forResource: "pose_landmarker_full", withExtension: "task")
    }
    return nil
  }
}
