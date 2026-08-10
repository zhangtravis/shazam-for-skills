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

/// All 8 real clips are 24fps (measured via ffprobe throughout this
/// session's experiments) - a real production run should read this from a
/// per-clip sidecar (or call `AVAssetTrack.nominalFrameRate` directly, same
/// as `PoseExtractorModule.probeFps`) rather than trust a hardcoded
/// constant forever; kept simple here since every real clip in this repo
/// happens to share one frame rate today.
private let DEFAULT_FPS = 24.0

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
            for videoURL in clipURLs {
                let label = videoURL.deletingPathExtension().lastPathComponent
                do {
                    let t0 = Date()
                    let result = try PoseExtractionHarness.extract(videoURL: videoURL, fps: DEFAULT_FPS, modelURL: modelURL, delegate: delegate)
                    let elapsed = Date().timeIntervalSince(t0)
                    let detected = result.results.filter(\.detected).count
                    let data = try JSONEncoder().encode(result)
                    let outURL = outDir.appendingPathComponent("\(label).\(delegate.rawValue).landmarks.json")
                    try data.write(to: outURL)
                    await self.append("OK \(label) [\(delegate.rawValue)]: \(detected)/\(result.frameCount) detected, \(String(format: "%.1f", elapsed))s -> \(outURL.lastPathComponent)")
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
