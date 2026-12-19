import Foundation

/// A meal or label photo as the website makes it ready (`toJpeg` and `addPhoto` in public/app.js) and as
/// the server checks it (server/app-helpers.js and the routes that take a photo). The pixels are drawn and encoded in the app target
/// (`PhotoShrink`); the sizes, the text sent, the checks and the photo's address are here.
public enum Photo {
    /// One of the JPEGs the page makes from a photo: its longest edge at most `maxEdge` pixels, at JPEG
    /// quality `quality` (0 to 1).
    public struct Size: Equatable, Sendable {
        public let maxEdge: Int
        public let quality: Double

        public init(maxEdge: Int, quality: Double) {
            self.maxEdge = maxEdge
            self.quality = quality
        }
    }

    /// `toJpeg(bitmap, 1568, 0.85)`: what the AI is sent, `image` on /api/analyze and `label` or `front`
    /// on /api/foods/label. Never stored.
    public static let forAI = Size(maxEdge: 1568, quality: 0.85)
    /// `toJpeg(bitmap, 320, 0.7)`: the meal's `thumb`, kept with it and shown on Today.
    public static let thumbnail = Size(maxEdge: 320, quality: 0.7)

    /// The canvas `toJpeg` draws into, for a picture `width` by `height` pixels as it is shown (turned by
    /// its orientation): made smaller to fit `maxEdge`, never larger, each side rounded by `Math.round`
    /// and at least 1. `maxEdge` is positive.
    public static func pixelSize(width: Int, height: Int, maxEdge: Int) -> (width: Int, height: Int) {
        // `Math.min(1, maxEdge / Math.max(width, height))`: a picture with no pixels divides by 0, which
        // is Infinity in JavaScript and in a Double alike, so its scale is 1.
        let scale = min(1, Double(maxEdge) / Double(max(width, height)))
        func side(_ pixels: Int) -> Int { max(1, Int(JS.round(Double(pixels) * scale))) }
        return (side(width), side(height))
    }

    /// The size a picture is shown at, from its stored size and its EXIF orientation: 5 to 8 turn it a
    /// quarter, so its shown width is its stored height. 1 to 4, and any other value, leave it as stored.
    /// The page's `createImageBitmap(file, { imageOrientation: "from-image" })` gives the shown size.
    public static func shownSize(width: Int, height: Int, orientation: Int) -> (width: Int, height: Int) {
        (5...8).contains(orientation) ? (height, width) : (width, height)
    }

    /// The text the server is sent: `data:image/jpeg;base64,` and the bytes in base64 (RFC 4648's
    /// alphabet, padded, on one line), as `canvas.toDataURL("image/jpeg")` writes it.
    public static func dataURL(jpeg: Data) -> String {
        "data:image/jpeg;base64," + jpeg.base64EncodedString()
    }

    /// `MAX_IMAGE_BASE64` in server/app-helpers.js: the most base64 a photo for the AI may hold, 5 MiB.
    public static let maxAIPhotoBase64 = 5 * 1024 * 1024
    /// The most characters a meal's `thumb` may have, data URL and all: `.max(300_000)` on `Meal.thumb`.
    public static let maxThumbCharacters = 300_000

    /// What /api/analyze answers for this `image` before it asks the AI, or nil when it takes it. With
    /// `field` "label" or "front", what /api/foods/label answers for that photo. In the server's order:
    /// a data URL of a JPEG, PNG or WebP (`ImageDataUrl`), whose first bytes are that type's
    /// (`bytesMatchType`), with at most `maxAIPhotoBase64` characters of base64 (the 413).
    ///
    /// The server reads the body before any of this, and refuses a body over 8 MiB with the same 413
    /// words. So /api/foods/label also refuses two photos that pass here one by one but together pass
    /// 8 MiB; a text over 8 MiB is "That photo is too large." whatever it holds.
    public static func problem(aiPhoto dataURL: String, field: String = "image") -> PhotoProblem? {
        guard let (type, base64) = split(dataURL, types: ["jpeg", "png", "webp"]),
              signatureMatches(type: type, base64: base64)
        else { return PhotoProblem("\(field): That is not a photo.") }
        // The pattern let only ASCII through, so a byte is a character, as JavaScript's `length` counts.
        return base64.count > maxAIPhotoBase64 ? .tooLarge : nil
    }

    /// What `POST` and `PUT /api/meals` answer for this `thumb`, or nil when they take it. In zod's order:
    /// the pattern, the length, then the JPEG's first bytes. The pattern's and the length's words are
    /// zod's own, which the page shows as they come.
    ///
    /// The meal's body is read first, at most 400 KB, so a `thumb` near that size is refused as "That
    /// request is too large." instead. `PhotoShrink`'s 320-pixel thumbnails are far below both.
    public static func problem(thumb dataURL: String) -> PhotoProblem? {
        guard let (_, base64) = split(dataURL, types: ["jpeg"]) else {
            return PhotoProblem(#"thumb: Invalid string: must match pattern /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/"#)
        }
        if dataURL.utf16.count > maxThumbCharacters {
            return PhotoProblem("thumb: Too big: expected string to have <=\(maxThumbCharacters) characters")
        }
        if !signatureMatches(type: "jpeg", base64: base64) { return PhotoProblem("thumb: That is not a JPEG photo.") }
        return nil
    }

    /// `thumbUrl(m)`: the address of meal `id`'s photo, carrying the photo's tag `thumbV` (`thumb_v` in the
    /// server's answer), or nil when the meal has none (no tag, or an empty one). The one place the app
    /// writes this address: a meal's id is given out again after it is deleted, and the tag is what
    /// makes the address name one photo, so it can be kept for good (`PhotoLoader`).
    public static func thumbURL(id: Int, thumbV: String?) -> String? {
        guard let thumbV, !thumbV.isEmpty else { return nil }
        return "/api/meals/\(id)/thumb?v=\(JS.encodeURIComponent(thumbV))"
    }

    /// `^data:image\/(<types>);base64,[A-Za-z0-9+/=]+$`, as JavaScript reads it (`$` is the very end, not
    /// before a last line end): the type and the base64, or nil. Read byte by byte, never by Swift's
    /// `Character`, which would take a combining accent after the comma as part of it.
    static func split(_ text: String, types: Set<String>) -> (type: String, base64: Substring.UTF8View)? {
        let bytes = Substring(text).utf8
        let head = "data:image/".utf8
        guard bytes.starts(with: head), let semicolon = bytes.firstIndex(of: UInt8(ascii: ";")) else { return nil }
        let type = String(decoding: bytes[bytes.index(bytes.startIndex, offsetBy: head.count)..<semicolon], as: UTF8.self)
        let marker = ";base64,".utf8
        guard types.contains(type), bytes[semicolon...].starts(with: marker) else { return nil }
        let base64 = bytes[bytes.index(semicolon, offsetBy: marker.count)...]
        guard !base64.isEmpty, base64.allSatisfy(isBase64Byte) else { return nil }
        return (type, base64)
    }

    private static func isBase64Byte(_ c: UInt8) -> Bool {
        switch c {
        case UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "0")...UInt8(ascii: "9"),
             UInt8(ascii: "+"), UInt8(ascii: "/"), UInt8(ascii: "="):
            return true
        default:
            return false
        }
    }

    /// `IMAGE_SIGNATURES` in server/app-helpers.js: the bytes each type starts with, and where.
    private static let signatures: [String: [(at: Int, bytes: [UInt8])]] = [
        "jpeg": [(0, [0xFF, 0xD8, 0xFF])],
        "png": [(0, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])],
        "webp": [(0, Array("RIFF".utf8)), (8, Array("WEBP".utf8))],
    ]

    /// `bytesMatchType`: the first 16 base64 characters, decoded as Node's `Buffer.from(text, "base64")`
    /// decodes them, start with the type's bytes.
    static func signatureMatches(type: String, base64: Substring.UTF8View) -> Bool {
        guard let signature = signatures[type] else { return false }
        let head = nodeBase64Head(base64.prefix(16))
        return signature.allSatisfy { at, bytes in
            head.count >= at + bytes.count && Array(head[at..<at + bytes.count]) == bytes
        }
    }

    /// Node's base64 decoding of a short text: each character of the alphabet gives six bits, an "="
    /// ends the decoding where it stands ("/9j=/9j/" is FF D8), and bits short of a whole byte at the end
    /// are dropped. The pattern lets nothing else through.
    static func nodeBase64Head(_ text: some Sequence<UInt8>) -> [UInt8] {
        var bytes: [UInt8] = []
        var bits: UInt32 = 0
        var count = 0
        for c in text {
            let value: UInt32
            switch c {
            case UInt8(ascii: "A")...UInt8(ascii: "Z"): value = UInt32(c - UInt8(ascii: "A"))
            case UInt8(ascii: "a")...UInt8(ascii: "z"): value = UInt32(c - UInt8(ascii: "a")) + 26
            case UInt8(ascii: "0")...UInt8(ascii: "9"): value = UInt32(c - UInt8(ascii: "0")) + 52
            case UInt8(ascii: "+"): value = 62
            case UInt8(ascii: "/"): value = 63
            case UInt8(ascii: "="): return bytes
            default: continue
            }
            bits = bits << 6 | value
            count += 6
            if count >= 8 {
                count -= 8
                bytes.append(UInt8(truncatingIfNeeded: bits >> UInt32(count)))
                bits &= (1 << UInt32(count)) - 1
            }
        }
        return bytes
    }
}

/// Why a photo cannot be used, in the words the person is shown.
public struct PhotoProblem: Error, Equatable, Sendable {
    public let message: String

    public init(_ message: String) {
        self.message = message
    }

    /// The page's "This browser could not open that photo." (`loadBitmap` in public/app.js), said of the
    /// phone, which is what opens it in the app.
    public static let cannotOpen = PhotoProblem("This phone could not open that photo.")
    /// The server's 413 for a photo over `Photo.maxAIPhotoBase64`, or a body too large to read.
    public static let tooLarge = PhotoProblem("That photo is too large.")
}
