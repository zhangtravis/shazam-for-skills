import AVFoundation
import Foundation

/// Uses the uploaded asset itself for every later still and replay seek.
/// Exports live in Documents because replay outlives the upload screen.
enum VideoUploadPreparation {
  static func probe(_ url: URL) throws -> [String: Double] {
    let asset = AVURLAsset(url: url)
    guard let track = asset.tracks(withMediaType: .video).first else {
      throw failure("The clip has no video track.")
    }
    let bounds = CGRect(origin: .zero, size: track.naturalSize).applying(track.preferredTransform)
    let duration = CMTimeGetSeconds(asset.duration) * 1000
    guard duration.isFinite, duration > 0 else { throw failure("The clip has no usable duration.") }
    return ["widthPx": abs(bounds.width), "heightPx": abs(bounds.height), "durationMs": duration]
  }

  static func export(_ url: URL, maxLongEdgePx: Int, outputDirectory: URL? = nil) async throws -> String {
    guard maxLongEdgePx == 1920 else { throw failure("Only the 1080p upload limit is supported.") }
    let asset = AVURLAsset(url: url)
    guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset1920x1080) else {
      throw failure("This clip cannot be exported for upload.")
    }
    let documents = try outputDirectory ?? FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    let directory = documents.appendingPathComponent("upload-clips").appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let output = directory.appendingPathComponent("upload.mp4")
    session.outputURL = output
    session.outputFileType = .mp4
    session.shouldOptimizeForNetworkUse = true
    do {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
        session.exportAsynchronously {
          if session.status == .completed {
            continuation.resume()
          } else {
            continuation.resume(throwing: session.error ?? failure("Video export did not complete."))
          }
        }
      }
      let meta = try probe(output)
      guard max(meta["widthPx"]!, meta["heightPx"]!) <= Double(maxLongEdgePx) else {
        throw failure("The exported clip exceeds the upload resolution limit.")
      }
      return output.absoluteString
    } catch {
      do { try FileManager.default.removeItem(at: directory) }
      catch { NSLog("Video export cleanup failed: %@", String(describing: error)) }
      throw error
    }
  }

  private static func failure(_ message: String) -> NSError {
    NSError(domain: "VideoUploadPreparation", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
  }
}
