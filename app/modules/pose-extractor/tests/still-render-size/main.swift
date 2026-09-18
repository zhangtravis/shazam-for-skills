// Standalone tests for ios/StillRenderSize.swift - it imports only
// CoreGraphics, so it compiles without MediaPipe, Expo or a simulator. Named
// main.swift because only that file may hold top-level code. Lives outside
// ios/ so the podspec's `**/*.swift` never builds it into the app.
//
//   swiftc -o "$TMPDIR/still-render-size-tests" \
//     app/modules/pose-extractor/ios/StillRenderSize.swift \
//     app/modules/pose-extractor/tests/still-render-size/main.swift \
//     && "$TMPDIR/still-render-size-tests"
//
// app/lib/stillRenderSizeSwift.test.ts runs exactly that when swiftc exists.

import CoreGraphics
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

// A 1080x1920 phone still: the common case, capped on its long edge.
let portrait = StillRenderSize.fit(CGSize(width: 1080, height: 1920))
check(portrait == CGSize(width: 720, height: 1280), "portrait 1080x1920 -> 720x1280")

// 4K, the same aspect ratio, must land on the same size - that is the point
// of the cap: one plan, one pixel size, whatever the camera recorded.
check(StillRenderSize.fit(CGSize(width: 2160, height: 3840)) == portrait, "4K portrait caps to the same size")

// Landscape caps on width.
check(StillRenderSize.fit(CGSize(width: 1920, height: 1080)) == CGSize(width: 1280, height: 720), "landscape 1920x1080 -> 1280x720")

// Never upscaled: a small still is left exactly as it is.
check(StillRenderSize.fit(CGSize(width: 640, height: 360)) == CGSize(width: 640, height: 360), "smaller than the cap is untouched")
check(StillRenderSize.fit(CGSize(width: 1280, height: 720)) == CGSize(width: 1280, height: 720), "exactly the cap is untouched")

// Degenerate input must not produce a zero or negative dimension, which
// UIGraphicsImageRenderer would reject at runtime.
check(StillRenderSize.fit(CGSize(width: 0, height: 0)) == CGSize(width: 0, height: 0), "zero size is returned unchanged")
let sliver = StillRenderSize.fit(CGSize(width: 4000, height: 1))
check(sliver.width == 1280 && sliver.height >= 1, "a one-pixel-tall sliver keeps at least one pixel")

print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
