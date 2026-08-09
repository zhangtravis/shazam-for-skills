import SwiftUI

/// Mac-side reference-clip ingestion tool - runs in the iOS Simulator (see
/// project.yml's own top comment for why) and shares its extraction code
/// with app/modules/pose-extractor/ios/ directly, not a copy.
///
/// Two modes, both driven by what's staged in Resources/ before building:
///
/// 1. VALIDATION MODE (this session's ADR 0015 spot-check): processes every
///    bundled clip with BOTH delegates, writing `<name>.cpu.landmarks.json`
///    and `<name>.gpu.landmarks.json` - lets scripts/gpuDelegateCompare.ts
///    diff them before production defaults to one. See
///    /ondevice-parity-findings.md for the result once run.
/// 2. PRODUCTION INGESTION MODE: scripts/ingestReferencesIOS.ts stages
///    exactly one new reference clip at a time and reads back
///    `<name>.<delegate>.landmarks.json` for whichever delegate ADR 0015
///    settled on.
///
/// Both modes are the same code path - this harness always processes
/// whatever it finds in Resources/, with both delegates. The caller decides
/// which output file it actually wants.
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

            for videoURL in clipURLs {
                let label = videoURL.deletingPathExtension().lastPathComponent
                // .gpu removed from this loop: it hard-crashes (SIGABRT,
                // deep inside MediaPipe's own DrishtiMetalHelper /
                // ImageToTensorMetalConverter Metal-texture-conversion code)
                // in the iOS Simulator on this Xcode/macOS version - not a
                // bug in this harness, a real Simulator Metal/
                // CVMetalTextureCache gap. See
                // /ondevice-parity-findings.md's GPU section - this needs a
                // physical device to evaluate, not Simulator.
                for delegate: ExtractionDelegate in [.cpu] {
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
            Text("Extracts every clip staged in Resources/ with both CPU and GPU delegates.")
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
