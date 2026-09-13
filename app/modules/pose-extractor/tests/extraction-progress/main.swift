// Standalone tests for ios/ExtractionProgress.swift - it imports only
// Foundation, so it compiles without MediaPipe, Expo, or a simulator. Named
// main.swift because only that file may hold top-level code. Lives outside
// ios/ so the podspec's `**/*.swift` never builds it into the app.
//
//   swiftc -o "$TMPDIR/extraction-progress-tests" \
//     app/modules/pose-extractor/ios/ExtractionProgress.swift \
//     app/modules/pose-extractor/tests/extraction-progress/main.swift \
//     && "$TMPDIR/extraction-progress-tests"
//
// app/lib/extractionProgressSwift.test.ts runs exactly that when swiftc exists.

import Foundation

var failures = 0

func check(_ condition: Bool, _ name: String) {
    if condition {
        print("ok   \(name)")
    } else {
        print("FAIL \(name)")
        failures += 1
    }
}

func reports(expected: Int?, frames: ClosedRange<Int>) -> [Double] {
    var progress = ExtractionProgress(expectedFrameCount: expected)
    return frames.compactMap { progress.fractionToReport(afterFrames: $0) }
}

// Happy path: 1,000 frames report each whole percent exactly once, in order.
let thousand = reports(expected: 1000, frames: 1...1000)
check(thousand.count == 100, "1000 frames report 100 distinct percents (0...99), got \(thousand.count)")
check(thousand == (0...99).map { Double($0) / 100 }, "percents rise one step at a time with none skipped")

// Few frames: every frame is worth an event, and no percent repeats.
let ten = reports(expected: 10, frames: 1...10)
check(ten == [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99], "10 frames step by 10% and stop at 99%, got \(ten)")

// Edge: the container underestimated the frame count. The bar must not claim
// completion while decoding continues - only extract's own final 1 does.
let overrun = reports(expected: 100, frames: 1...250)
check(overrun.max() == 0.99, "overrunning the estimate caps at 0.99, got \(String(describing: overrun.max()))")
check(overrun.filter { $0 == 0.99 }.count == 1, "the 0.99 cap is reported once, not once per extra frame")

// Failure modes: no usable estimate means no invented progress.
check(reports(expected: nil, frames: 1...50).isEmpty, "no expected frame count reports nothing")
check(reports(expected: 0, frames: 1...50).isEmpty, "a zero expected frame count reports nothing")

if failures > 0 {
    print("\(failures) failure(s)")
    exit(1)
}
print("all passed")
