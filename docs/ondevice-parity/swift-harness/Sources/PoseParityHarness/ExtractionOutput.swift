import Foundation

/// Mirrors extractor/extract_poses.py's JSON output shape EXACTLY, so
/// scripts/ondeviceParityCompare.ts can read an iOS-produced file with the
/// same reader (`readExtraction` in scripts/pythonExtraction.ts) used for
/// the Python side - no separate parsing path to maintain, and no separate
/// place for the two to silently drift apart on field names.
///
/// One deliberate, harmless divergence from extract_poses.py's own
/// `_serialize_frame`: that function OMITS `image`/`world` keys entirely on
/// an undetected frame (no keys, not `null` values) by building a dict
/// conditionally. Swift's `Codable` synthesis will instead emit explicit
/// `"image": null` for a nil optional unless a custom `encode(to:)` is
/// written to skip it - see `FrameResult.encode(to:)` below, which does
/// exactly that to match extract_poses.py's shape precisely. This matters
/// less than it looks: `scripts/pythonExtraction.ts`'s `readExtraction`
/// reads `r.image as FrameLandmarks['image']` either way, and every
/// downstream pipeline check is `if (!fl.image) ...`, which treats
/// `undefined` and `null` identically. Kept exact anyway so a future reader
/// doesn't have to know that.
struct FrameResult: Encodable {
    let frameIdx: Int
    let timestampMs: Int
    let detected: Bool
    /// [x, y, z, visibility] per landmark, normalized image-space. nil when
    /// `detected` is false.
    let image: [[Double]]?
    /// [x, y, z] per landmark, world-space (meters). nil when `detected` is
    /// false. NOTE: matches extract_poses.py's own comment - world landmarks
    /// carry no visibility, hence 3-tuples not 4-tuples here.
    let world: [[Double]]?

    enum CodingKeys: String, CodingKey {
        case frameIdx, timestampMs, detected, image, world
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(frameIdx, forKey: .frameIdx)
        try container.encode(timestampMs, forKey: .timestampMs)
        try container.encode(detected, forKey: .detected)
        // Omit entirely when nil, matching extract_poses.py's
        // _serialize_frame - see this type's own doc comment for why this
        // is belt-and-suspenders rather than strictly required.
        if let image { try container.encode(image, forKey: .image) }
        if let world { try container.encode(world, forKey: .world) }
    }
}

struct ExtractionResultJSON: Encodable {
    let width: Int
    let height: Int
    let fps: Double
    let frameCount: Int
    let results: [FrameResult]
}
