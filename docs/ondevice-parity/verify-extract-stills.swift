// Standalone verification of PoseExtractorModule.swift's extractStills logic
// (app/modules/pose-extractor/ios/PoseExtractorModule.swift) - same
// AVAssetImageGenerator call, same timestamp math, run as a plain `swift`
// script (no Xcode project, no SPM package resolution) so it isn't blocked
// by this machine's Swift-tools-6.2 wall. JPEG encoding here uses ImageIO
// instead of UIKit's UIImage.jpegData (UIKit doesn't exist on macOS), which
// is the one difference from the real iOS code - the actual thing being
// verified (does AVAssetImageGenerator grab the right frame at the right
// timestamp) is identical either way.
//
// This already found a real bug once: with the generator's default
// tolerance (.positiveInfinity both sides), 4 timestamps spanning 3+
// seconds on a real clip all returned the byte-identical frame. Re-run this
// against any new clip after touching extractStills - a regression here
// won't show up as a crash, just every "phase" still looking the same.
//
//   swift verify-extract-stills.swift <video-path> <ms1,ms2,ms3,...>
//   then `md5 /tmp/verify-stills-swift/*.jpg` - distinct hashes = real fix.
import AVFoundation
import ImageIO
import Foundation
#if canImport(UniformTypeIdentifiers)
import UniformTypeIdentifiers
#endif

let args = CommandLine.arguments
guard args.count >= 3 else {
    print("usage: swift verify-extract-stills.swift <video-path> <timestampMs1,timestampMs2,...>")
    exit(1)
}
let videoPath = args[1]
let timestampsMs = args[2].split(separator: ",").compactMap { Double($0) }

let videoURL = URL(fileURLWithPath: videoPath)
let asset = AVURLAsset(url: videoURL)
let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
generator.requestedTimeToleranceBefore = .zero
generator.requestedTimeToleranceAfter = .zero

let outDir = URL(fileURLWithPath: "/tmp/verify-stills-swift")
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

for timestampMs in timestampsMs {
    let time = CMTime(seconds: timestampMs / 1000.0, preferredTimescale: 600)
    do {
        let cgImage = try generator.copyCGImage(at: time, actualTime: nil)
        let outURL = outDir.appendingPathComponent("\(Int(timestampMs)).jpg")
        guard let dest = CGImageDestinationCreateWithURL(outURL as CFURL, "public.jpeg" as CFString, 1, nil) else {
            print("ERROR \(timestampMs): failed to create image destination")
            continue
        }
        CGImageDestinationAddImage(dest, cgImage, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        CGImageDestinationFinalize(dest)
        print("OK \(Int(timestampMs))ms -> \(outURL.path) (\(cgImage.width)x\(cgImage.height))")
    } catch {
        print("ERROR \(timestampMs): \(error)")
    }
}
