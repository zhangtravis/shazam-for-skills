import AVFoundation
import SwiftUI

/// Mac-side reference-clip ingestion tool - runs in the iOS Simulator (see
/// project.yml's own top comment for why) and shares its extraction code
/// with app/modules/pose-extractor/ios/ directly, not a copy.
///
/// Processes every clip staged in Resources/ with the CPU delegate, writing
/// `<name>.cpu.landmarks.json` per clip - what scripts/ingestReferencesIOS.ts
/// reads back. GPU is not run here: it hard-crashes in the iOS Simulator
/// (see the CPU-only loop below), so production defaults to CPU until a
/// physical device can evaluate GPU - see ADR 0015's "Revisit when".
@main
struct MacReferenceHarnessApp: App {
    var body: some Scene {
        WindowGroup {
            HarnessRunnerView()
        }
    }
}

/// The clip's real frame rate, read from the asset itself.
///
/// Was a hardcoded `DEFAULT_FPS = 24.0`, correct while every reference clip
/// came from Google Flow at 24fps. The first 30fps clip - a YouTube golf
/// down-the-line swing - broke it: this harness reported 24 for a clip that
/// ffprobe, the container metadata and the Python extractor all agree is
/// 30fps / 210 frames / 7.000s.
///
/// The landmarks were fine (measured mean image-landmark divergence vs the
/// Python extractor on that clip: 0.0018 normalized, ~3.5px at 1920 wide),
/// which is exactly what made the bug quiet. `fps` is not inert metadata:
/// it feeds `frameTimestampMs` (and so MediaPipe's VIDEO-mode tracking
/// timestamps), every `unit: "s"` metric, and the time-based
/// `fixed_offset_after` phase strategy. All were 25% out.
///
/// Same source as `PoseExtractorModule.probeFps` - AVAssetTrack's
/// nominalFrameRate - so the reference path and the attempt path cannot
/// disagree about what frame rate a clip is. That is the same "one
/// instrument, not two comparable ones" reasoning ADR 0015 applies to the
/// landmarks themselves.
///
/// Throws rather than falling back to a default. A wrong-but-plausible
/// frame rate is precisely the failure this replaces, and it survived
/// because nothing ever announced it.
private func probeFps(_ videoURL: URL) throws -> Double {
    let asset = AVURLAsset(url: videoURL)
    guard let track = asset.tracks(withMediaType: .video).first else {
        throw NSError(domain: "MacReferenceHarness", code: 1, userInfo: [
            NSLocalizedDescriptionKey: "no video track in \(videoURL.lastPathComponent)",
        ])
    }
    let fps = Double(track.nominalFrameRate)
    guard fps > 0 else {
        throw NSError(domain: "MacReferenceHarness", code: 2, userInfo: [
            NSLocalizedDescriptionKey: "nominalFrameRate was \(fps) for \(videoURL.lastPathComponent) - cannot extract without a real frame rate",
        ])
    }
    return fps
}

@MainActor
private final class HarnessState: ObservableObject {
    @Published var lines: [String] = ["Not started."]

    func run() {
        lines = []
        Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else { return }
            guard let modelURL = Bundle.main.url(forResource: "pose_landmarker_full", withExtension: "task") else {
                await self.append("ERROR: pose_landmarker_full.task not found in app bundle - see Resources/README.")
                return
            }
            let outDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]

            guard let resourcePath = Bundle.main.resourcePath else {
                await self.append("ERROR: no resource path")
                return
            }
            let clipURLs = (try? FileManager.default.contentsOfDirectory(at: URL(fileURLWithPath: resourcePath), includingPropertiesForKeys: nil))?
                .filter { $0.pathExtension.lowercased() == "mp4" || $0.pathExtension.lowercased() == "mov" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent } ?? []

            if clipURLs.isEmpty {
                await self.append("ERROR: no .mp4/.mov clips found in the app bundle - stage clips into Resources/ before building. See Resources/README.")
                return
            }

            // GPU is not run here: it hard-crashes (SIGABRT, deep inside
            // MediaPipe's own DrishtiMetalHelper / ImageToTensorMetalConverter
            // Metal-texture-conversion code) in the iOS Simulator on this
            // Xcode/macOS version - a real Simulator Metal/CVMetalTextureCache
            // gap, not a bug here. See /ondevice-parity-findings.md's GPU
            // section - needs a physical device to evaluate.
            let delegate = ExtractionDelegate.cpu
            // `-numPoses N` on the Simulator launch command (passed by
            // scripts/iosExtraction.ts). Above 1, every detected person is
            // carried in each frame's `poses` and the TypeScript side picks
            // the athlete with pipeline's `selectMovingTrack` - reference
            // footage harvested from YouTube routinely has a coach, a setter
            // or a defender in shot, and MediaPipe's single-pose default
            // silently extracts whichever body it happened to find.
            let numPoses = max(1, UserDefaults.standard.integer(forKey: "numPoses"))
            for videoURL in clipURLs {
                let label = videoURL.deletingPathExtension().lastPathComponent
                do {
                    let t0 = Date()
                    let fps = try probeFps(videoURL)
                    let result = try PoseExtractionHarness.extract(videoURL: videoURL, fps: fps, modelURL: modelURL, delegate: delegate, numPoses: numPoses)
                    let elapsed = Date().timeIntervalSince(t0)
                    let detected = result.results.filter(\.detected).count
                    let data = try JSONEncoder().encode(result)
                    let outURL = outDir.appendingPathComponent("\(label).\(delegate.rawValue).landmarks.json")
                    try data.write(to: outURL)
                    await self.append("OK \(label) [\(delegate.rawValue), numPoses \(numPoses)]: \(detected)/\(result.frameCount) detected @ \(String(format: "%g", fps))fps, \(String(format: "%.1f", elapsed))s -> \(outURL.lastPathComponent)")
                } catch {
                    await self.append("ERROR \(label) [\(delegate.rawValue)]: \(error)")
                }
            }
            await self.append("Done. Pull files from the Documents directory (Xcode: Window > Devices and Simulators > Download Container, or `xcrun simctl get_app_container <udid> <bundle-id> data` + copy from Documents/ directly).")
        }
    }

    private func append(_ line: String) async {
        print("[MacReferenceHarness] \(line)")
        await MainActor.run { self.lines.append(line) }
    }
}

private struct HarnessRunnerView: View {
    @StateObject private var state = HarnessState()

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Mac Reference Harness").font(.headline)
            Text("Extracts every clip staged in Resources/ with the CPU delegate.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Button("Run") { state.run() }
                .buttonStyle(.borderedProminent)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(state.lines.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.system(.footnote, design: .monospaced))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding()
        .onAppear { if state.lines == ["Not started."] { state.run() } }
    }
}
