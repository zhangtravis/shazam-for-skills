import SwiftUI

/// Minimal on-launch harness runner - NOT a real app, just a target that
/// exists to produce JSON files. Per the task's own Step 1 instruction
/// ("don't build a full RN bridge yet... build the smallest thing that
/// answers the question"), this has no UI beyond a status list; there is no
/// camera preview, no recording, nothing beyond "run all 8 real clips this
/// project has - matching every real-clip fixture in
/// pipeline/test/fixtures/ - through the official SDK, write matching JSON,
/// let a human pull the files off." Widened from the original 5 to all 8
/// after the first pass found one clip (free-throw-woman-right) whose
/// disagreement traced back to a pre-existing laterality-signal fragility
/// rather than an iOS-specific issue - a bigger clean-data sample is the
/// direct way to check whether that was one unlucky clip or a pattern. See
/// /ondevice-parity-findings.md for the full reasoning.
///
/// Copy all 8 real clips from scripts/downloads/ (free-throw-right.mp4,
/// free-throw-right2.mp4, free-throw-right3.mp4, free-throw-woman-left.mp4,
/// free-throw-woman-left2.mp4, free-throw-woman-left3.mp4,
/// free-throw-woman-right.mp4, free-throw-woman-top-right.mp4) plus
/// pose_landmarker_full.task (from scripts/models/) into Resources/ before
/// building - see Resources/README.
@main
struct PoseParityHarnessApp: App {
    var body: some Scene {
        WindowGroup {
            HarnessRunnerView()
        }
    }
}

private struct ClipSpec {
    let label: String
    let filename: String
    /// Same fps scripts/probeVideo.ts (ffprobe) measured for this exact
    /// file - see scripts/output/ondevice-parity/python-results.json.
    /// Hardcoded rather than read from AVAssetTrack.nominalFrameRate here on
    /// purpose - see PoseExtractionHarness.extract's own doc comment on the
    /// `fps` parameter for why.
    let fps: Double
}

private let CLIPS: [ClipSpec] = [
    ClipSpec(label: "free-throw-right", filename: "free-throw-right.mp4", fps: 24.0),
    ClipSpec(label: "free-throw-right2", filename: "free-throw-right2.mp4", fps: 24.0),
    ClipSpec(label: "free-throw-right3", filename: "free-throw-right3.mp4", fps: 24.0),
    ClipSpec(label: "free-throw-woman-left", filename: "free-throw-woman-left.mp4", fps: 24.0),
    ClipSpec(label: "free-throw-woman-left2", filename: "free-throw-woman-left2.mp4", fps: 24.0),
    ClipSpec(label: "free-throw-woman-left3", filename: "free-throw-woman-left3.mp4", fps: 24.0),
    ClipSpec(label: "free-throw-woman-right", filename: "free-throw-woman-right.mp4", fps: 24.0),
    ClipSpec(label: "free-throw-woman-top-right", filename: "free-throw-woman-top-right.mp4", fps: 24.0),
]

@MainActor
private final class HarnessState: ObservableObject {
    @Published var lines: [String] = ["Not started."]
    @Published var done = false

    func run() {
        lines = []
        Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else { return }
            guard let modelURL = Bundle.main.url(forResource: "pose_landmarker_full", withExtension: "task") else {
                await self.append("ERROR: pose_landmarker_full.task not found in app bundle - see Resources/README.")
                return
            }
            let outDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]

            for clip in CLIPS {
                guard let videoURL = Bundle.main.url(forResource: (clip.filename as NSString).deletingPathExtension, withExtension: (clip.filename as NSString).pathExtension) else {
                    await self.append("SKIP \(clip.label): not found in app bundle.")
                    continue
                }
                do {
                    let t0 = Date()
                    let result = try PoseExtractionHarness.extract(videoURL: videoURL, fps: clip.fps, modelURL: modelURL)
                    let elapsed = Date().timeIntervalSince(t0)
                    let detected = result.results.filter(\.detected).count
                    let encoder = JSONEncoder()
                    let data = try encoder.encode(result)
                    let outURL = outDir.appendingPathComponent("\(clip.label).ios.landmarks.json")
                    try data.write(to: outURL)
                    await self.append("OK \(clip.label): \(detected)/\(result.frameCount) detected, \(String(format: "%.1f", elapsed))s -> \(outURL.lastPathComponent)")
                } catch {
                    await self.append("ERROR \(clip.label): \(error)")
                }
            }
            await self.append("Done. Pull files from the Documents directory - Xcode: Window > Devices and Simulators > select the app > Download Container; or on-device, the Files app under 'On My iPhone > PoseParityHarness' if file sharing is enabled.")
            await MainActor.run { self.done = true }
        }
    }

    private func append(_ line: String) async {
        print("[PoseParityHarness] \(line)")
        await MainActor.run { self.lines.append(line) }
    }
}

private struct HarnessRunnerView: View {
    @StateObject private var state = HarnessState()

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Pose Parity Harness").font(.headline)
            Text("Runs the official MediaPipeTasksVision iOS SDK (CPU delegate) over the same 5 clips scripts/ondeviceParityTest.ts ran through Python, and writes matching JSON.")
                .font(.caption)
                .foregroundStyle(.secondary)
            Button(state.done ? "Run again" : "Run") { state.run() }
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
        // Auto-runs on launch (in addition to the manual button) so this
        // can be driven headlessly via `simctl launch`, not just by tapping
        // in the simulator UI - useful for exactly the scripted run this
        // harness was built for.
        .onAppear { if state.lines == ["Not started."] { state.run() } }
    }
}
