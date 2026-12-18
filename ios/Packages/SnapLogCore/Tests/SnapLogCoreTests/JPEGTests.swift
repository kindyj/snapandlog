import Foundation
import SnapLogCore
import Testing

// Taking everything but the picture out of a JPEG (JPEG.withoutMetadata), as PhotoShrink does to every
// JPEG it makes. The files are built by hand from ITU-T T.81's segments; the contents of the tables and
// scans are made up, since nothing here decodes them.

/// A segment with a length: 0xFF, its marker, the length (which counts its own two bytes), the contents.
private func segment(_ marker: UInt8, _ contents: [UInt8]) -> [UInt8] {
    let length = contents.count + 2
    return [0xFF, marker, UInt8(length >> 8), UInt8(length & 0xFF)] + contents
}

/// The parts one after the other.
private func file(_ parts: [UInt8]...) -> [UInt8] { parts.flatMap { $0 } }

private func ascii(_ text: String) -> [UInt8] { Array(text.utf8) }

private let soi: [UInt8] = [0xFF, 0xD8]
private let eoi: [UInt8] = [0xFF, 0xD9]
private let fill: [UInt8] = [0xFF, 0xFF]
/// JFIF 1.01, 72 by 72 dots per inch, no thumbnail.
private let jfif = segment(0xE0, ascii("JFIF") + [0, 1, 1, 1, 0, 72, 0, 72, 0, 0])
/// JFIF with a 1 by 1 thumbnail after the header: a picture of its own.
private let jfifWithThumbnail = segment(0xE0, ascii("JFIF") + [0, 1, 1, 1, 0, 72, 0, 72, 1, 1, 0xAA, 0xBB, 0xCC])
private let jfxx = segment(0xE0, ascii("JFXX") + [0, 0x10, 0xFF, 0xD8, 0xFF, 0xD9])
/// EXIF, with a stand-in for a GPS block.
private let exif = segment(0xE1, ascii("Exif") + [0, 0] + ascii("MM GPS 51.5N 0.12W"))
private let xmp = segment(0xE1, ascii("http://ns.adobe.com/xap/1.0/") + [0] + ascii("<x:xmpmeta/>"))
private let icc = segment(0xE2, ascii("ICC_PROFILE") + [0, 1, 1, 0, 0, 2, 12])
private let mpf = segment(0xE2, ascii("MPF") + [0] + ascii("MM"))
private let ducky = segment(0xEC, ascii("Ducky") + [0, 1, 0, 4, 0, 0, 0, 60])
private let iptc = segment(0xED, ascii("Photoshop 3.0") + [0] + ascii("8BIM"))
/// Adobe's marker: version 100, no flags, transform 1 (YCbCr).
private let adobe = segment(0xEE, ascii("Adobe") + [0, 100, 0, 0, 0, 0, 1])
private let adobeOther = segment(0xEE, ascii("Other") + [0, 100, 0, 0, 0, 0, 1])
private let app15 = segment(0xEF, ascii("anything"))
private let comment = segment(0xFE, ascii("taken at home"))
private let dqt = segment(0xDB, [0] + [UInt8](repeating: 1, count: 64))
private let sof0 = segment(0xC0, [8, 0, 16, 0, 16, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
private let sof2 = segment(0xC2, [8, 0, 16, 0, 16, 1, 1, 0x11, 0])
private let dht = segment(0xC4, [0] + [UInt8](repeating: 0, count: 16))
private let dri = segment(0xDD, [0, 4])
private let sos = segment(0xDA, [1, 1, 0, 0, 63, 0])
/// Coded data with a stuffed 0xFF 0x00 and a restart marker in it, which belong to the scan.
private let scan: [UInt8] = [0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0x78]
private let scan2: [UInt8] = [0x9A, 0xBC]

/// `[what the file is, the file, withoutMetadata(file)]`; nil is a file it refuses.
private let cases: [(name: String, file: [UInt8], kept: [UInt8]?)] = [
    (
        "a photo's file: everything but the picture goes, and the second picture after the end",
        file(soi, jfif, exif, xmp, icc, mpf, comment, iptc, dqt, sof0, dht, sos, scan, eoi, soi, exif, eoi),
        file(soi, jfif, dqt, sof0, dht, sos, scan, eoi)
    ),
    (
        "a file with nothing to take out is left as it is",
        file(soi, dqt, sof0, dht, sos, scan, eoi),
        file(soi, dqt, sof0, dht, sos, scan, eoi)
    ),
    ("JFIF with a thumbnail goes", file(soi, jfifWithThumbnail, sof0, sos, scan, eoi), file(soi, sof0, sos, scan, eoi)),
    ("JFXX goes", file(soi, jfif, jfxx, sof0, sos, scan, eoi), file(soi, jfif, sof0, sos, scan, eoi)),
    ("Adobe's marker stays, another APP14 goes", file(soi, adobe, adobeOther, sof0, sos, scan, eoi), file(soi, adobe, sof0, sos, scan, eoi)),
    ("APP12 and APP15 go", file(soi, ducky, app15, sof0, sos, scan, eoi), file(soi, sof0, sos, scan, eoi)),
    (
        "metadata between the tables goes, and a restart interval stays",
        file(soi, dqt, comment, sof0, exif, dri, dht, sos, scan, eoi),
        file(soi, dqt, sof0, dri, dht, sos, scan, eoi)
    ),
    (
        "a progressive file keeps each scan and the tables between them",
        file(soi, exif, dqt, sof2, dht, sos, scan, dht, sos, scan2, eoi),
        file(soi, dqt, sof2, dht, sos, scan, dht, sos, scan2, eoi)
    ),
    ("fill bytes before a marker go", file(soi, fill, jfif, sof0, sos, scan, fill, eoi), file(soi, jfif, sof0, sos, scan, eoi)),
    ("an empty file", [], nil),
    ("not a JPEG", ascii("GIF89a"), nil),
    ("no start", file(sof0, sos, scan, eoi), nil),
    ("no end", file(soi, sof0, sos, scan), nil),
    ("an end before any scan", file(soi, jfif, sof0, eoi), nil),
    ("a segment longer than the file", file(soi, [0xFF, 0xE1, 0x10, 0x00], ascii("Exif")), nil),
    ("a length under 2", file(soi, [0xFF, 0xE1, 0x00, 0x01], sof0, sos, scan, eoi), nil),
    ("a stuffed byte where a marker belongs", file(soi, [0xFF, 0x00], sof0, sos, scan, eoi), nil),
    ("bytes between segments", file(soi, jfif, [0x00], sof0, sos, scan, eoi), nil),
    ("a second start", file(soi, soi, sof0, sos, scan, eoi), nil),
    ("a scan cut short", file(soi, sof0, sos, [0x12, 0xFF]), nil),
]

@Test func onlyWhatDrawsThePictureIsKept() {
    for (name, file, kept) in cases {
        #expect(JPEG.withoutMetadata(Data(file)).map { [UInt8]($0) } == kept, "\(name)")
    }
}

@Test func theMarkersAreListedInOrder() throws {
    let photo = Data(file(soi, jfif, exif, dqt, sof0, dht, sos, scan, eoi))
    #expect(JPEG.markers(photo) == [0xD8, 0xE0, 0xE1, 0xDB, 0xC0, 0xC4, 0xDA, 0xD9])
    let kept = try #require(JPEG.withoutMetadata(photo))
    #expect(JPEG.markers(kept) == [0xD8, 0xE0, 0xDB, 0xC0, 0xC4, 0xDA, 0xD9])
    #expect(JPEG.markers(Data(file(soi, sof0, eoi))) == nil)
}
