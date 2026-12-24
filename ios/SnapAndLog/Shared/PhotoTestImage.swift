#if DEBUG
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A made-up photo for the tests, drawn when asked. Debug builds only: none of this, the picture
/// included, is in a Release build, because the whole file is inside `#if DEBUG` and no image file is
/// bundled.
nonisolated enum PhotoTestImage {
    /// The launch-environment variable that makes "Choose a photo" hand back this photo at once, as a
    /// UI test needs: the simulator in CI cannot drive the system's photo picker reliably.
    /// Set it to "1", or to "fail" for a photo that cannot be had (`PhotoPicker`).
    static let setting = "SNAPLOG_TEST_PHOTO"

    static var isOn: Bool { ProcessInfo.processInfo.environment[setting] == "1" || fails }

    static var fails: Bool { ProcessInfo.processInfo.environment[setting] == "fail" }

    /// The file "Choose a photo" hands back: the photo, or with "fail" one that is no photo.
    static func chosen() -> Data {
        fails ? Data("not a photo".utf8) : jpeg()
    }

    /// A JPEG stored `width` by `height` in four coloured quarters, red at the top left, green at the top
    /// right, blue at the bottom left and white at the bottom right, carrying what a phone's photo
    /// carries and `PhotoShrink` must not send: EXIF orientation `orientation` (6 by default: shown
    /// turned a quarter clockwise, so red is at the top right), a GPS location, the time it was taken
    /// and a camera's make and model.
    static func jpeg(width: Int = 2000, height: Int = 1500, orientation: Int = 6) -> Data {
        guard let sRGB = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: sRGB,
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
              )
        else { preconditionFailure("could not make the test photo's bitmap") }
        let w = CGFloat(width), h = CGFloat(height)
        // CoreGraphics counts y from the bottom: the top half is y from h / 2 to h.
        let quarters: [(CGRect, CGColor)] = [
            (CGRect(x: 0, y: h / 2, width: w / 2, height: h / 2), CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1)),
            (CGRect(x: w / 2, y: h / 2, width: w / 2, height: h / 2), CGColor(srgbRed: 0, green: 1, blue: 0, alpha: 1)),
            (CGRect(x: 0, y: 0, width: w / 2, height: h / 2), CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1)),
            (CGRect(x: w / 2, y: 0, width: w / 2, height: h / 2), CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)),
        ]
        for (rect, colour) in quarters {
            context.setFillColor(colour)
            context.fill(rect)
        }
        guard let picture = context.makeImage() else { preconditionFailure("could not draw the test photo") }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else {
            preconditionFailure("could not write the test photo")
        }
        let metadata: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.9,
            kCGImagePropertyOrientation: orientation,
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 51.5,
                kCGImagePropertyGPSLatitudeRef: "N",
                kCGImagePropertyGPSLongitude: 0.12,
                kCGImagePropertyGPSLongitudeRef: "W",
            ] as [CFString: Any],
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifDateTimeOriginal: "2026:12:08 12:00:00",
                kCGImagePropertyExifUserComment: "PhotoTestImage",
            ] as [CFString: Any],
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFMake: "Snap and Log",
                kCGImagePropertyTIFFModel: "Test photo",
            ] as [CFString: Any],
        ]
        CGImageDestinationAddImage(destination, picture, metadata as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { preconditionFailure("could not finish the test photo") }
        return data as Data
    }
}
#endif
