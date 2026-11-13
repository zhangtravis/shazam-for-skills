import AVFoundation
import Foundation

@main struct VideoUploadTests {
  static func main() async throws {
    let source = URL(fileURLWithPath: CommandLine.arguments[1])
    let scratch = URL(fileURLWithPath: CommandLine.arguments[2])
    let input = try VideoUploadPreparation.probe(source)
    precondition(input["widthPx"] == 2560 && input["heightPx"] == 1440)
    precondition(input["durationMs"]! > 0)
    do {
      _ = try VideoUploadPreparation.probe(scratch.appendingPathComponent("missing.mp4"))
      fatalError("Missing video must fail")
    } catch { }
    do {
      _ = try await VideoUploadPreparation.export(source, maxLongEdgePx: 1280, outputDirectory: scratch)
      fatalError("Unknown upload cap must fail")
    } catch { }
    let output = try await VideoUploadPreparation.export(source, maxLongEdgePx: 1920, outputDirectory: scratch)
    let outputURL = URL(string: output)!
    let meta = try VideoUploadPreparation.probe(outputURL)
    precondition(max(meta["widthPx"]!, meta["heightPx"]!) <= 1920)
    precondition(abs(meta["durationMs"]! - input["durationMs"]!) < 50)
    precondition(FileManager.default.fileExists(atPath: source.path))
    precondition(outputURL.pathExtension == "mp4")
    let portrait = URL(fileURLWithPath: CommandLine.arguments[3])
    let portraitMeta = try VideoUploadPreparation.probe(portrait)
    precondition(portraitMeta["heightPx"]! > portraitMeta["widthPx"]!)
    let portraitOutput = try await VideoUploadPreparation.export(portrait, maxLongEdgePx: 1920, outputDirectory: scratch)
    let exportedPortrait = try VideoUploadPreparation.probe(URL(string: portraitOutput)!)
    precondition(exportedPortrait["heightPx"]! > exportedPortrait["widthPx"]!)
    precondition(max(exportedPortrait["widthPx"]!, exportedPortrait["heightPx"]!) <= 1920)
    print("video upload tests all passed")
  }
}
