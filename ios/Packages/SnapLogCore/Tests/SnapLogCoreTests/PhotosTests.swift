import Foundation
import SnapLogCore
import Testing

// A photo made ready as the page makes it (`toJpeg` and `thumbUrl` in public/app.js) and checked as the
// server checks it (`ImageDataUrl` and `bytesMatchType` in server/app-helpers.js, `Meal.thumb` in
// server/meal-routes.js and the 413 of /api/analyze in server/ai-routes.js). No JavaScript test runs
// these functions, so every row is one the JavaScript tests
// lack: each expected value was read from Node 22 running the page's and the server's own code cut out
// of their files (toJpeg with a stand-in canvas that reports its size), with the server's zod 4.6.7.
// Node 22.13.1 and 22.23.5 gave the same answers.

/// `[shown width, shown height, toJpeg(…, 1568, 0.85), toJpeg(…, 320, 0.7)]`, each canvas as [width, height].
private let sizeCases: [(width: Int, height: Int, forAI: [Int], thumbnail: [Int])] = [
    // ---- not in the JavaScript tests
    (4032, 3024, [1568, 1176], [320, 240]),
    (3024, 4032, [1176, 1568], [240, 320]),
    (8064, 6048, [1568, 1176], [320, 240]),
    (6048, 8064, [1176, 1568], [240, 320]),
    (5712, 4284, [1568, 1176], [320, 240]),
    (4284, 5712, [1176, 1568], [240, 320]),
    (1568, 1568, [1568, 1568], [320, 320]),
    (1569, 1569, [1568, 1568], [320, 320]),
    (1000, 800, [1000, 800], [320, 256]),
    (320, 320, [320, 320], [320, 320]),
    (321, 320, [321, 320], [320, 319]),
    (1, 1, [1, 1], [1, 1]),
    (10000, 1, [1568, 1], [320, 1]),
    (1, 10000, [1, 1568], [1, 320]),
    (0, 0, [1, 1], [1, 1]),
    (0, 500, [1, 500], [1, 320]),
    (4000, 3001, [1568, 1176], [320, 240]),
    (3136, 3, [1568, 2], [320, 1]),
    (3136, 5, [1568, 3], [320, 1]),
    (1179, 2556, [723, 1568], [148, 320]),
    (960, 1280, [960, 1280], [240, 320]),
    (2000, 1500, [1568, 1176], [320, 240]),
    (1500, 2000, [1176, 1568], [240, 320]),
    (400, 300, [400, 300], [320, 240]),
    (300, 400, [300, 400], [240, 320]),
    (300, 200, [300, 200], [300, 200]),
    (12345, 6789, [1568, 862], [320, 176]),
]

@Test func theTwoJPEGsAreTheSizesThePageDraws() {
    #expect(Photo.forAI == Photo.Size(maxEdge: 1568, quality: 0.85))
    #expect(Photo.thumbnail == Photo.Size(maxEdge: 320, quality: 0.7))
    for (width, height, forAI, thumbnail) in sizeCases {
        let big = Photo.pixelSize(width: width, height: height, maxEdge: Photo.forAI.maxEdge)
        let small = Photo.pixelSize(width: width, height: height, maxEdge: Photo.thumbnail.maxEdge)
        #expect([big.width, big.height] == forAI, "toJpeg(\(width) x \(height), 1568)")
        #expect([small.width, small.height] == thumbnail, "toJpeg(\(width) x \(height), 320)")
    }
}

/// `[stored width, stored height, EXIF orientation, shown width, shown height]`. From the EXIF standard
/// (CIPA DC-008, Orientation): 5 to 8 turn the picture a quarter.
private let orientationCases: [(width: Int, height: Int, orientation: Int, shown: [Int])] = [
    (4032, 3024, 1, [4032, 3024]),
    (4032, 3024, 2, [4032, 3024]),
    (4032, 3024, 3, [4032, 3024]),
    (4032, 3024, 4, [4032, 3024]),
    (4032, 3024, 5, [3024, 4032]),
    (4032, 3024, 6, [3024, 4032]),
    (4032, 3024, 7, [3024, 4032]),
    (4032, 3024, 8, [3024, 4032]),
    (4032, 3024, 0, [4032, 3024]),
    (4032, 3024, 9, [4032, 3024]),
    (4032, 3024, -6, [4032, 3024]),
]

@Test func aPhotoTurnedAQuarterIsShownWithItsSidesSwapped() {
    for (width, height, orientation, shown) in orientationCases {
        let size = Photo.shownSize(width: width, height: height, orientation: orientation)
        #expect([size.width, size.height] == shown, "orientation \(orientation)")
    }
}

/// `[the JPEG's bytes, the data URL]`, read from Node's `Buffer#toString("base64")`, which is what
/// `canvas.toDataURL` writes after the prefix.
private let dataURLCases: [(bytes: [UInt8], text: String)] = [
    ([0xFF, 0xD8, 0xFF, 0xE0], "data:image/jpeg;base64,/9j/4A=="),
    ([0xFF, 0xD8, 0xFF], "data:image/jpeg;base64,/9j/"),
    ([], "data:image/jpeg;base64,"),
    (
        Array(0...255),
        "data:image/jpeg;base64,AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0+P0BBQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWltcXV5fYGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6e3x9fn+AgYKDhIWGh4iJiouMjY6PkJGSk5SVlpeYmZqbnJ2en6ChoqOkpaanqKmqq6ytrq+wsbKztLW2t7i5uru8vb6/wMHCw8TFxsfIycrLzM3Oz9DR0tPU1dbX2Nna29zd3t/g4eLj5OXm5+jp6uvs7e7v8PHy8/T19vf4+fr7/P3+/w=="
    ),
]

@Test func aJPEGIsSentAsTheDataURLACanvasWrites() {
    for (bytes, text) in dataURLCases {
        #expect(Photo.dataURL(jpeg: Data(bytes)) == text)
    }
}

private let jpegPrefix = "data:image/jpeg;base64,"
private let notAPhoto = "image: That is not a photo."
private let tooLarge = "That photo is too large."

/// `[image, what /api/analyze answers before the AI]`; nil is a photo it takes.
private let aiPhotoCases: [(image: String, said: String?)] = [
    // ---- not in the JavaScript tests
    ("\(jpegPrefix)/9j/4AAQ", nil),
    ("\(jpegPrefix)/9j=", notAPhoto),
    ("data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==", nil),
    ("data:image/png;base64,iVBORw0KGgo", nil),
    ("data:image/png;base64,iVBORw0KGg", notAPhoto),
    ("data:image/webp;base64,UklGRiQAAABXRUJQ", nil),
    ("data:image/webp;base64,UklGRiQAAABXRUJ", notAPhoto),
    ("data:image/gif;base64,R0lGODlh", notAPhoto),
    (jpegPrefix, notAPhoto),
    ("\(jpegPrefix)/9j/ AAA", notAPhoto),
    ("data:image/JPEG;base64,/9j/", notAPhoto),
    ("\(jpegPrefix)iVBORw0KGgo", notAPhoto),
    ("data:image/png;base64,/9j/4AAQ", notAPhoto),
    ("\(jpegPrefix)/9j/\n", notAPhoto),
    (" \(jpegPrefix)/9j/", notAPhoto),
    ("\(jpegPrefix)====", notAPhoto),
    ("\(jpegPrefix)/9j/====", nil),
    ("\(jpegPrefix)/9j", notAPhoto),
    ("\(jpegPrefix)/9j=/9j/", notAPhoto),
    ("\(jpegPrefix)/9j/-_", notAPhoto),
    ("data:image/jpeg;charset=x;base64,/9j/", notAPhoto),
    ("\(jpegPrefix)/9j/" + String(repeating: "A", count: 5 * 1024 * 1024 - 4), nil),
    ("\(jpegPrefix)/9j/" + String(repeating: "A", count: 5 * 1024 * 1024 - 3), tooLarge),
    (jpegPrefix + String(repeating: "A", count: 5 * 1024 * 1024 + 1), notAPhoto),
    // Swift's own traps: a combining accent after the comma, which a `Character` would join to it.
    ("\(jpegPrefix)\u{301}/9j/", notAPhoto),
    ("data:image/\u{301}jpeg;base64,/9j/", notAPhoto),
]

@Test func aPhotoForTheAIIsCheckedAsTheServerChecksIt() {
    #expect(Photo.maxAIPhotoBase64 == 5_242_880)
    for (image, said) in aiPhotoCases {
        #expect(Photo.problem(aiPhoto: image)?.message == said, "\(image.prefix(40))... (\(image.utf16.count))")
    }
}

/// `[label, what /api/foods/label answers for it]`.
private let labelCases: [(image: String, said: String?)] = [
    ("\(jpegPrefix)/9j/4AAQ", nil),
    ("data:image/gif;base64,R0lGODlh", "label: That is not a photo."),
    ("\(jpegPrefix)iVBORw0KGgo", "label: That is not a photo."),
]

@Test func aLabelPhotoIsNamedByItsField() {
    for (image, said) in labelCases {
        #expect(Photo.problem(aiPhoto: image, field: "label")?.message == said, "\(image)")
    }
}

private let thumbPattern = #"thumb: Invalid string: must match pattern /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/"#
private let thumbTooBig = "thumb: Too big: expected string to have <=300000 characters"

/// `[thumb, what POST /api/meals answers for it]`; nil is a thumbnail it takes.
private let thumbCases: [(thumb: String, said: String?)] = [
    // ---- not in the JavaScript tests
    ("\(jpegPrefix)/9j/4AAQ", nil),
    ("data:image/png;base64,iVBORw0KGgo", thumbPattern),
    ("\(jpegPrefix)iVBORw0KGgo", "thumb: That is not a JPEG photo."),
    ("", thumbPattern),
    ("\(jpegPrefix)/9j/\n", thumbPattern),
    ("\(jpegPrefix)/9j/" + String(repeating: "A", count: 300_000 - 23 - 4), nil),
    ("\(jpegPrefix)/9j/" + String(repeating: "A", count: 300_000 - 23 - 3), thumbTooBig),
    // Too long and not a JPEG: zod names the length first.
    (jpegPrefix + String(repeating: "A", count: 300_000 - 23 + 1), thumbTooBig),
    // Too long and not the pattern: the pattern first.
    ("data:image/png;base64," + String(repeating: "A", count: 300_000), thumbPattern),
    ("\(jpegPrefix)/9j=", "thumb: That is not a JPEG photo."),
]

@Test func aThumbnailIsCheckedAsTheServerChecksAMealsThumb() {
    #expect(Photo.maxThumbCharacters == 300_000)
    for (thumb, said) in thumbCases {
        #expect(Photo.problem(thumb: thumb)?.message == said, "\(thumb.prefix(40))... (\(thumb.utf16.count))")
    }
}

/// `[meal id, thumb_v, thumbUrl({ id, thumb_v })]`; nil is null in the page.
private let thumbURLCases: [(id: Int, thumbV: String?, path: String?)] = [
    // ---- not in the JavaScript tests
    (7, "AbC-_123xyz09876", "/api/meals/7/thumb?v=AbC-_123xyz09876"),
    (7, "", nil),
    (7, nil, nil),
    (7, "a b/c?d=e&f#g", "/api/meals/7/thumb?v=a%20b%2Fc%3Fd%3De%26f%23g"),
    (7, "é", "/api/meals/7/thumb?v=%C3%A9"),
    (7, "😀", "/api/meals/7/thumb?v=%F0%9F%98%80"),
    (7, "!~*'()", "/api/meals/7/thumb?v=!~*'()"),
    (7, "A+B=", "/api/meals/7/thumb?v=A%2BB%3D"),
    (7, "%41", "/api/meals/7/thumb?v=%2541"),
    (7, ".", "/api/meals/7/thumb?v=."),
    (7, "\u{0}\u{7F}", "/api/meals/7/thumb?v=%00%7F"),
    (9_007_199_254_740_991, "x", "/api/meals/9007199254740991/thumb?v=x"),
    (1, "x", "/api/meals/1/thumb?v=x"),
]

@Test func aMealPhotosAddressCarriesItsTag() {
    for (id, thumbV, path) in thumbURLCases {
        #expect(Photo.thumbURL(id: id, thumbV: thumbV) == path, "thumbUrl(\(id), \(String(reflecting: thumbV)))")
    }
}

/// As test/api.test.js checks the page ("the page builds a photo's address in one place"): no line of the
/// app's code, in the app target or in this package's sources, writes a meal photo's address but the one
/// in `Photo.thumbURL`. Comments are not code. Reads the repository's ios/ folder, so it runs whenever this
/// package's tests do, not on a change to the app target alone.
@Test func theAppBuildsAPhotosAddressInOnePlace() throws {
    var ios = URL(fileURLWithPath: #filePath) // ios/Packages/SnapLogCore/Tests/SnapLogCoreTests/PhotosTests.swift
    for _ in 0..<5 { ios.deleteLastPathComponent() }
    let folders = [ios.appendingPathComponent("SnapAndLog"), ios.appendingPathComponent("Packages/SnapLogCore/Sources")]
    var uses: [String] = []
    for folder in folders {
        let files = try #require(FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]))
        for case let file as URL in files where file.pathExtension == "swift" {
            for line in try String(contentsOf: file, encoding: .utf8).split(separator: "\n") where line.contains("/thumb") {
                let code = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if !code.hasPrefix("//") { uses.append("\(file.lastPathComponent): \(code)") }
            }
        }
    }
    #expect(uses == [#"Photos.swift: return "/api/meals/\(id)/thumb?v=\(JS.encodeURIComponent(thumbV))""#])
}
