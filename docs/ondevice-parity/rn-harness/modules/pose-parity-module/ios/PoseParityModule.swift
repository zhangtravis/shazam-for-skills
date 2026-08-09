import ExpoModulesCore
import Foundation

/// The RN/Expo bridge side of the on-device parity experiment - see
/// /ondevice-parity-findings.md at the repo root for the full picture this
/// is one piece of. Exposes exactly one function: given a video file's local
/// path and the matching pose model's local path (both resolved JS-side via
/// expo-asset - see App.tsx - the same way a real recorded attempt's
/// file:// URI would arrive in a real app, per app/lib/upload.ts's own
/// pattern in the production app), runs the IDENTICAL extraction logic the
/// pure-Swift harness already used (PoseExtractionHarness.swift, copied
/// unchanged) and returns the landmarks as a JSON string.
///
/// Deliberately returns a JSON STRING rather than a native array/dictionary
/// the bridge would auto-convert: this way, whatever divergence (if any)
/// analyzing the RN path's numbers turns up is guaranteed to be about the
/// EXTRACTION itself, not about a subtle type-marshaling change introduced
/// by returning a large structured object across the bridge instead of one
/// opaque string that JS parses on its own side with the exact same
/// JSON.parse every other landmarks file in this experiment already goes
/// through.
public class PoseParityModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PoseParityModule")

    AsyncFunction("extract") { (videoPath: String, modelPath: String, fps: Double) -> String in
      let videoURL = PoseParityModule.fileURL(from: videoPath)
      let modelURL = PoseParityModule.fileURL(from: modelPath)
      let result = try PoseExtractionHarness.extract(videoURL: videoURL, fps: fps, modelURL: modelURL)
      let data = try JSONEncoder().encode(result)
      guard let json = String(data: data, encoding: .utf8) else {
        throw NSError(domain: "PoseParityModule", code: 1, userInfo: [NSLocalizedDescriptionKey: "failed to encode result as UTF-8 JSON"])
      }
      return json
    }
  }

  /// expo-asset's `localUri` already comes back as a `file://` URL string on
  /// iOS - `URL(string:)` handles that directly. Accepts a bare path too
  /// (defensive - not actually expected from the JS side here) since
  /// AVURLAsset needs a real URL either way.
  private static func fileURL(from path: String) -> URL {
    if let url = URL(string: path), url.scheme != nil {
      return url
    }
    return URL(fileURLWithPath: path)
  }
}
