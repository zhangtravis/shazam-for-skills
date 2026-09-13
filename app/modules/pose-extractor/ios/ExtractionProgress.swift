import Foundation

/// Shared with `mac-reference-harness/` by file path, like
/// PoseExtractionHarness.swift - which is why it has no MediaPipe or Expo
/// import, and why it lives in its own file: it can be compiled and tested
/// on its own (see ../tests/extraction-progress/main.swift).
///
/// Turns "frames decoded so far" into the fraction the app's progress bar
/// shows. Pure, so the throttling and clamping are the only logic here.
struct ExtractionProgress {
    /// Stops just short of full: the container's frame count is an estimate,
    /// so a bar that hits 100% on the estimate could sit there while the loop
    /// is still decoding. Only `extract`'s own completion reports exactly 1.
    static let maxPercentBeforeCompletion = 99

    let expectedFrameCount: Int?
    /// Whole percents, not a Double: one event per percent (a 20s clip at
    /// 60fps is 1,200 frames, far more bridge events than a 4pt bar can
    /// show), and integer comparison cannot skip a step to rounding.
    private var lastReportedPercent = -1

    init(expectedFrameCount: Int?) {
        self.expectedFrameCount = expectedFrameCount
    }

    /// Nil when there is nothing new worth reporting, or no estimate to
    /// report against - the app then shows an empty bar until completion
    /// rather than an invented fill.
    mutating func fractionToReport(afterFrames framesProcessed: Int) -> Double? {
        guard let expectedFrameCount, expectedFrameCount > 0 else { return nil }
        let percent = min(framesProcessed * 100 / expectedFrameCount, Self.maxPercentBeforeCompletion)
        guard percent > lastReportedPercent else { return nil }
        lastReportedPercent = percent
        return Double(percent) / 100
    }
}
