import CoreGraphics
import Foundation
import ImageIO
import SnapLogCore
import UIKit
import UniformTypeIdentifiers

/// One JPEG made from a photo: its bytes, which carry nothing but the picture, and its size in pixels.
nonisolated struct PhotoJPEG: Equatable, Sendable {
    let data: Data
    let width: Int
    let height: Int
    /// What the server is sent: `data:image/jpeg;base64,...`.
    let dataURL: String
}

/// A photo made ready as the website's `addPhoto` makes it: one JPEG for the AI, one to keep with the meal.
nonisolated struct ShrunkPhoto: Equatable, Sendable {
    /// 1568 pixels on its longest edge at quality 0.85: `image` on /api/analyze, or `label` and `front`
    /// on /api/foods/label (the page's `addLabelPhoto` makes this one alone). Never stored.
    let forAI: PhotoJPEG
    /// 320 pixels at 0.7: the meal's `thumb`.
    let thumbnail: PhotoJPEG
}

/// From a photo's file, as the library or the camera gives it (HEIC, JPEG, or anything ImageIO opens), to
/// the website's two JPEGs: the same sizes (`Photo.pixelSize`, `toJpeg`'s rounding) and the same quality
/// numbers, turned upright by its orientation, drawn on black where it is transparent, in sRGB.
///
/// **What leaves the phone carries no metadata.** The pixels are drawn into a new bitmap, so nothing of
/// the file comes along but the picture, and each JPEG ImageIO writes from it then goes through
/// `JPEG.withoutMetadata`, which keeps only the segments that draw it: no EXIF (location, time, camera),
/// no XMP, IPTC or ICC profile, no comment and no second picture.
///
/// The work runs off the main actor (`@concurrent`). A 48-megapixel photo is never decoded whole:
/// ImageIO decodes it straight to the size the AI's copy needs (`CGImageSourceCreateThumbnailAtIndex`),
/// and both JPEGs are drawn from that.
nonisolated enum PhotoShrink {
    @concurrent static func shrink(_ file: Data) async throws(PhotoProblem) -> ShrunkPhoto {
        // ShouldCache false: the source keeps no decoded copy of the whole picture.
        guard let source = CGImageSourceCreateWithData(file as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(source) > 0,
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
              let storedWidth = properties[kCGImagePropertyPixelWidth as String] as? Int,
              let storedHeight = properties[kCGImagePropertyPixelHeight as String] as? Int,
              storedWidth > 0, storedHeight > 0
        else { throw PhotoProblem.cannotOpen }
        let orientation = properties[kCGImagePropertyOrientation as String] as? Int ?? 1
        var shown = Photo.shownSize(width: storedWidth, height: storedHeight, orientation: orientation)
        let forAISize = Photo.pixelSize(width: shown.width, height: shown.height, maxEdge: Photo.forAI.maxEdge)
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, // upright, by the orientation
            kCGImageSourceThumbnailMaxPixelSize: max(forAISize.width, forAISize.height),
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let upright = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { throw PhotoProblem.cannotOpen }
        // The decoded picture has the turn applied. Should ImageIO's orientation and its turned picture
        // ever disagree about which side is longer, the picture is right.
        if (upright.width > upright.height && shown.width < shown.height) || (upright.width < upright.height && shown.width > shown.height) {
            shown = (shown.height, shown.width)
        }
        let big = Photo.pixelSize(width: shown.width, height: shown.height, maxEdge: Photo.forAI.maxEdge)
        let small = Photo.pixelSize(width: shown.width, height: shown.height, maxEdge: Photo.thumbnail.maxEdge)
        let photo = ShrunkPhoto(
            forAI: try jpeg(upright, width: big.width, height: big.height, quality: Photo.forAI.quality),
            thumbnail: try jpeg(upright, width: small.width, height: small.height, quality: Photo.thumbnail.quality)
        )
        // The server's own checks, so a photo it would refuse is refused here in its words.
        if let problem = Photo.problem(aiPhoto: photo.forAI.dataURL) ?? Photo.problem(thumb: photo.thumbnail.dataURL) {
            throw problem
        }
        return photo
    }

    /// A photo just taken with the camera. `UIImagePickerController` gives a picture, not a file, so it
    /// is written as a JPEG at full quality first, with its orientation, and shrunk as a file is.
    @concurrent static func shrink(taken photo: UIImage) async throws(PhotoProblem) -> ShrunkPhoto {
        guard let file = photo.jpegData(compressionQuality: 1) else { throw PhotoProblem.cannotOpen }
        return try await shrink(file)
    }

    /// The picture drawn at exactly `width` by `height` in sRGB, on black, as a canvas draws it, then
    /// written as a JPEG at `quality` with nothing but the picture in it.
    static func jpeg(_ picture: CGImage, width: Int, height: Int, quality: Double) throws(PhotoProblem) -> PhotoJPEG {
        guard let sRGB = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: sRGB,
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
              )
        else { throw PhotoProblem.cannotOpen }
        let all = CGRect(x: 0, y: 0, width: width, height: height)
        // A JPEG has no transparency: a canvas's JPEG shows what was transparent as black.
        context.setFillColor(CGColor(gray: 0, alpha: 1))
        context.fill(all)
        context.interpolationQuality = .high
        context.draw(picture, in: all)
        guard let drawn = context.makeImage(), let written = encode(drawn, quality: quality),
              let clean = JPEG.withoutMetadata(written)
        else { throw PhotoProblem.cannotOpen }
        return PhotoJPEG(data: clean, width: width, height: height, dataURL: Photo.dataURL(jpeg: clean))
    }

    /// ImageIO's JPEG of `picture` at `quality`, before `JPEG.withoutMetadata`. Safari's canvas writes its
    /// JPEGs the same way, `kCGImageDestinationLossyCompressionQuality` set to the quality asked for
    /// (WebKit's Source/WebCore/platform/graphics/cg/ImageUtilitiesCG.cpp), so on an iPhone the website's
    /// photos come from this encoder too.
    static func encode(_ picture: CGImage, quality: Double) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, picture, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }
}
