import CoreGraphics
import Foundation
import UIKit

/// The phone's half of issue #44: a DUMB rasterizer.
///
/// It knows nothing about pose, MediaPipe, skills, phases or joints - it
/// receives a finished list of shapes from `pipeline`'s `buildOverlayPlan`
/// (pipeline/src/overlay.ts) and draws them. That asymmetry is the whole
/// design: all geometry lives once, in TypeScript, shared with the
/// node-canvas rasterizer in scripts/renderAnnotatedFrame.ts that draws the
/// reference stills these attempt stills sit beside on screen. A connection
/// table or a visibility threshold copied into this file would be the exact
/// drift that split exists to prevent.
///
/// Coordinates arrive NORMALIZED (0-1) and are scaled by the real image
/// size here; widths and radii arrive in ABSOLUTE PIXELS and are used as-is.
struct OverlayPlan: Decodable {
  struct Stroke: Decodable {
    let from: [Double]
    let to: [Double]
    let color: String
    let width: Double
    let dash: [Double]
  }
  struct Dot: Decodable {
    let at: [Double]
    let radius: Double
    let color: String
  }
  struct Circle: Decodable {
    let at: [Double]
    let radius: Double
    let color: String
    let width: Double
  }

  let strokes: [Stroke]
  let dots: [Dot]
  let circles: [Circle]
}

enum OverlayRenderer {
  /// Draws `planJson` onto the image at `imageURL` and writes a JPEG to
  /// `outURL`. Returns the written path.
  ///
  /// JPEG, not PNG: `format.opaque = true` below means this is always a
  /// fully flattened photo with no alpha to lose, and PNG's lossless
  /// encoding was costing 5-10x the bytes on both the phone's upload and
  /// the results screen's download of the same still for zero visible
  /// benefit - real "why is this so slow" feedback, not a hunch.
  static func render(imageURL: URL, planJson: String, outURL: URL) throws -> String {
    guard let planData = planJson.data(using: .utf8) else {
      throw NSError(domain: "OverlayRenderer", code: 1, userInfo: [NSLocalizedDescriptionKey: "plan JSON was not valid UTF-8"])
    }
    let plan = try JSONDecoder().decode(OverlayPlan.self, from: planData)

    guard let image = UIImage(contentsOfFile: imageURL.path) else {
      throw NSError(domain: "OverlayRenderer", code: 2, userInfo: [NSLocalizedDescriptionKey: "could not read image at \(imageURL.path)"])
    }

    // scale = 1 and an explicit pixel size, NOT UIImage.size (which is in
    // points): the plan's absolute stroke widths are pixel widths, matching
    // what node-canvas strokes on the reference still. Rendering at the
    // device's own scale factor would silently draw 2x or 3x thicker lines
    // than the reference on any Retina device - a parity break that would
    // only ever be visible on a phone.
    // Capped at StillRenderSize.maxEdge, matching the node-canvas rasterizer:
    // the plan's stroke widths are absolute pixels, and a full-resolution
    // phone still is also the largest thing an attempt writes to Storage.
    // Every coordinate in the plan is normalized, so nothing else changes.
    let pixelSize = StillRenderSize.fit(CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale))
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = true

    let renderer = UIGraphicsImageRenderer(size: pixelSize, format: format)
    // 0.8 matches scripts/renderAnnotatedFrame.ts's STILL_JPEG_QUALITY - the
    // two rasterizers draw the same still and must encode it the same way.
    // Measured on a real 720x1280 frame: 83 KB against 122 KB at 0.9, with no
    // visible difference at the size a results card renders. Attempt stills
    // are the largest thing this app writes to Storage (~1.4 MB per attempt
    // across four phases, written twice).
    let jpeg = renderer.jpegData(withCompressionQuality: 0.8) { context in
      image.draw(in: CGRect(origin: .zero, size: pixelSize))
      let cg = context.cgContext
      cg.setLineCap(.butt)

      // Iterate exactly as the plan is ordered - strokes, then dots, then
      // circles. The order is part of the contract shared with the
      // node-canvas rasterizer; sorting or regrouping here breaks it.
      for stroke in plan.strokes {
        cg.setLineDash(phase: 0, lengths: stroke.dash.map { CGFloat($0) })
        cg.setStrokeColor(OverlayRenderer.color(stroke.color).cgColor)
        cg.setLineWidth(CGFloat(stroke.width))
        cg.beginPath()
        cg.move(to: OverlayRenderer.point(stroke.from, in: pixelSize))
        cg.addLine(to: OverlayRenderer.point(stroke.to, in: pixelSize))
        cg.strokePath()
      }
      cg.setLineDash(phase: 0, lengths: [])

      for dot in plan.dots {
        cg.setFillColor(OverlayRenderer.color(dot.color).cgColor)
        cg.beginPath()
        cg.addArc(center: OverlayRenderer.point(dot.at, in: pixelSize), radius: CGFloat(dot.radius), startAngle: 0, endAngle: 2 * .pi, clockwise: false)
        cg.fillPath()
      }

      for circle in plan.circles {
        cg.setStrokeColor(OverlayRenderer.color(circle.color).cgColor)
        cg.setLineWidth(CGFloat(circle.width))
        cg.beginPath()
        cg.addArc(center: OverlayRenderer.point(circle.at, in: pixelSize), radius: CGFloat(circle.radius), startAngle: 0, endAngle: 2 * .pi, clockwise: false)
        cg.strokePath()
      }
    }

    try jpeg.write(to: outURL)
    return outURL.absoluteString
  }

  private static func point(_ normalized: [Double], in size: CGSize) -> CGPoint {
    let x = normalized.count > 0 ? normalized[0] : 0
    let y = normalized.count > 1 ? normalized[1] : 0
    return CGPoint(x: CGFloat(x) * size.width, y: CGFloat(y) * size.height)
  }

  /// Parses the two CSS forms `OVERLAY_STYLE` actually uses - `#RRGGBB` and
  /// `rgba(r, g, b, a)`. Deliberately not a general CSS colour parser:
  /// pipeline/src/overlay.ts is the only producer, and a form it does not
  /// emit should fail visibly (magenta) rather than be silently approximated.
  private static func color(_ css: String) -> UIColor {
    let trimmed = css.trimmingCharacters(in: .whitespaces)
    if trimmed.hasPrefix("#"), trimmed.count == 7 {
      let hex = String(trimmed.dropFirst())
      var value: UInt64 = 0
      guard Scanner(string: hex).scanHexInt64(&value) else { return .magenta }
      return UIColor(
        red: CGFloat((value >> 16) & 0xFF) / 255.0,
        green: CGFloat((value >> 8) & 0xFF) / 255.0,
        blue: CGFloat(value & 0xFF) / 255.0,
        alpha: 1
      )
    }
    if trimmed.hasPrefix("rgba(") {
      let body = trimmed.dropFirst("rgba(".count).dropLast()
      let parts = body.split(separator: ",").map { Double($0.trimmingCharacters(in: .whitespaces)) ?? 0 }
      guard parts.count == 4 else { return .magenta }
      return UIColor(red: CGFloat(parts[0]) / 255.0, green: CGFloat(parts[1]) / 255.0, blue: CGFloat(parts[2]) / 255.0, alpha: CGFloat(parts[3]))
    }
    return .magenta
  }
}
