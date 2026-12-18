import CoreGraphics
import ImageIO
import SnapLogCore
import UniformTypeIdentifiers
import XCTest

/// PhotoShrink in the simulator, on a photo made by PhotoTestImage that carries what a phone's photo
/// carries: a quarter turn in its EXIF orientation, a GPS location, the time it was taken and a camera's
/// name. This target compiles PhotoShrink.swift and PhotoTestImage.swift itself (ios/project.yml), so it
/// runs without the app.
final class PhotoShrinkTests: XCTestCase {
    func testAPhotoComesOutUprightAtTheWebsitesSizesWithNothingButThePicture() async throws {
        let file = PhotoTestImage.jpeg() // stored 2000 by 1500, orientation 6: shown 1500 by 2000
        let given = try properties(file)
        XCTAssertEqual(given[kCGImagePropertyOrientation as String] as? Int, 6, "the test photo is turned")
        XCTAssertNotNil(given[kCGImagePropertyGPSDictionary as String], "the test photo has a location")
        XCTAssertNotNil(given[kCGImagePropertyExifDictionary as String], "the test photo has EXIF")
        print("PhotoShrinkTests: the test photo's markers:", hex(JPEG.markers(file)))

        let photo = try await PhotoShrink.shrink(file)
        // Photo.pixelSize(1500, 2000): toJpeg's 1176 by 1568 and 240 by 320.
        try check(photo.forAI, width: 1176, height: 1568, upright: .turned)
        try check(photo.thumbnail, width: 240, height: 320, upright: .turned)
    }

    func testASmallPhotoIsNeverMadeLarger() async throws {
        let photo = try await PhotoShrink.shrink(PhotoTestImage.jpeg(width: 300, height: 200, orientation: 1))
        try check(photo.forAI, width: 300, height: 200, upright: .asStored)
        try check(photo.thumbnail, width: 300, height: 200, upright: .asStored)
    }

    func testWhatImageIOWritesBeforeItIsCleaned() throws {
        // Not an assertion about PhotoShrink: the log shows which segments ImageIO writes by itself, which
        // JPEG.withoutMetadata then takes out (docs/ios.md, "Photos").
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 0,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        let written = try XCTUnwrap(PhotoShrink.encode(try XCTUnwrap(context.makeImage()), quality: 0.85))
        print("PhotoShrinkTests: ImageIO's own markers:", hex(JPEG.markers(written)))
        print("PhotoShrinkTests: ImageIO's own properties:", try properties(written))
    }

    func testWhatIsNotAPhotoCannotBeOpened() async {
        do {
            _ = try await PhotoShrink.shrink(Data("not a photo".utf8))
            XCTFail("text was taken for a photo")
        } catch {
            let thrown: any Error = error
            XCTAssertEqual(thrown as? PhotoProblem, PhotoProblem.cannotOpen)
            XCTAssertEqual((thrown as? PhotoProblem)?.message, "This phone could not open that photo.")
        }
    }

    // MARK: - Checks

    enum Upright {
        /// Red, at the stored top left, is at the shown top right (orientation 6).
        case turned
        /// As drawn: red at the top left.
        case asStored
    }

    /// The JPEG is `width` by `height`, a JPEG by its first bytes and to ImageIO, holds no segment but the
    /// ones that draw it, has no location, EXIF or TIFF block to ImageIO, and is upright.
    private func check(_ jpeg: PhotoJPEG, width: Int, height: Int, upright: Upright, line: UInt = #line) throws {
        XCTAssertEqual([jpeg.width, jpeg.height], [width, height], line: line)
        XCTAssertEqual(Array(jpeg.data.prefix(3)), [0xFF, 0xD8, 0xFF], line: line)
        XCTAssertEqual(Array(jpeg.data.suffix(2)), [0xFF, 0xD9], "nothing after the end", line: line)
        XCTAssertEqual(jpeg.dataURL, Photo.dataURL(jpeg: jpeg.data), line: line)

        // Read by hand, not by the code under test: the markers before the first scan.
        let markers = markersBeforeTheScan(jpeg.data)
        let metadata = markers.filter { (0xE1...0xED).contains($0) || $0 == 0xEF || $0 == 0xFE }
        XCTAssertEqual(metadata, [], "APP1 to APP13, APP15 or a comment: \(hex(markers))", line: line)

        let source = try XCTUnwrap(CGImageSourceCreateWithData(jpeg.data as CFData, nil), line: line)
        XCTAssertEqual(CGImageSourceGetType(source) as String?, UTType.jpeg.identifier, line: line)
        let found = try properties(jpeg.data)
        XCTAssertEqual(found[kCGImagePropertyPixelWidth as String] as? Int, width, line: line)
        XCTAssertEqual(found[kCGImagePropertyPixelHeight as String] as? Int, height, line: line)
        for block in [kCGImagePropertyGPSDictionary, kCGImagePropertyExifDictionary, kCGImagePropertyTIFFDictionary, kCGImagePropertyIPTCDictionary] {
            XCTAssertNil(found[block as String], "\(block) in \(found)", line: line)
        }
        // The pixels are already upright: a turn left in the file would turn them again.
        let orientation = found[kCGImagePropertyOrientation as String] as? Int
        XCTAssertTrue(orientation == nil || orientation == 1, "orientation \(String(describing: orientation))", line: line)

        // Each quarter's colour, read in the middle of the quarter, away from the edges JPEG blurs.
        let picture = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil), line: line)
        typealias Colour = (red: Int, green: Int, blue: Int)
        let red: Colour = (255, 0, 0), green: Colour = (0, 255, 0), blue: Colour = (0, 0, 255), white: Colour = (255, 255, 255)
        let expected: [(x: Double, y: Double, colour: Colour)] = upright == .turned
            ? [(0.25, 0.25, blue), (0.75, 0.25, red), (0.25, 0.75, white), (0.75, 0.75, green)]
            : [(0.25, 0.25, red), (0.75, 0.25, green), (0.25, 0.75, blue), (0.75, 0.75, white)]
        let pixels = try rgba(picture)
        for (x, y, colour) in expected {
            let px = Int(Double(width) * x), py = Int(Double(height) * y)
            let at = (py * width + px) * 4
            let seen = (Int(pixels[at]), Int(pixels[at + 1]), Int(pixels[at + 2]))
            XCTAssertTrue(
                abs(seen.0 - colour.0) < 40 && abs(seen.1 - colour.1) < 40 && abs(seen.2 - colour.2) < 40,
                "at (\(x), \(y)) of \(width) by \(height): \(seen), not \(colour)", line: line
            )
        }
    }

    private func properties(_ data: Data) throws -> [String: Any] {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        return try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any])
    }

    /// The picture's pixels, top row first, four bytes each: red, green, blue and one unused.
    private func rgba(_ picture: CGImage) throws -> [UInt8] {
        let width = picture.width, height = picture.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let sRGB = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        try pixels.withUnsafeMutableBytes { buffer in
            let context = try XCTUnwrap(CGContext(
                data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: sRGB, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ))
            context.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
        }
        return pixels
    }

    /// The markers of the segments from the start to the first scan (SOS), walked by their lengths.
    private func markersBeforeTheScan(_ data: Data) -> [UInt8] {
        let bytes = [UInt8](data)
        var markers: [UInt8] = []
        var i = 2
        while i + 3 < bytes.count, bytes[i] == 0xFF, bytes[i + 1] != 0xDA {
            markers.append(bytes[i + 1])
            i += 2 + (Int(bytes[i + 2]) << 8 | Int(bytes[i + 3]))
        }
        return markers
    }

    private func hex(_ markers: [UInt8]?) -> String {
        markers.map { $0.map { String(format: "%02X", $0) }.joined(separator: " ") } ?? "not a whole JPEG"
    }
}
