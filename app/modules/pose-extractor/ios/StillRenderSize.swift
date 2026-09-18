import CoreGraphics

/// The size a rendered still is drawn at, shared with the node-canvas
/// rasterizer (`scripts/renderAnnotatedFrame.ts`).
///
/// `maxEdge` mirrors `OVERLAY_STYLE.maxRenderEdge` in pipeline/src/overlay.ts,
/// which Swift cannot import - read that comment for why the cap exists at
/// all (the overlay plan's stroke widths are absolute pixels, so one size is
/// what makes them consistent, and a full-resolution phone still is the
/// largest thing an attempt writes to Storage). If one side changes, change
/// the other in the same commit.
///
/// Imports only CoreGraphics so it compiles without UIKit, MediaPipe, Expo or
/// a simulator: app/lib/stillRenderSizeSwift.test.ts runs its tests with
/// swiftc. Same arrangement as ExtractionProgress.swift.
enum StillRenderSize {
  static let maxEdge: CGFloat = 1280

  /// `size` scaled so its longest edge is at most `maxEdge`, never upscaled,
  /// never zero, aspect ratio preserved to whole pixels.
  static func fit(_ size: CGSize, maxEdge: CGFloat = StillRenderSize.maxEdge) -> CGSize {
    let longest = max(size.width, size.height)
    guard longest > maxEdge, longest > 0 else { return size }
    let scale = maxEdge / longest
    return CGSize(width: max(1, (size.width * scale).rounded()), height: max(1, (size.height * scale).rounded()))
  }
}
