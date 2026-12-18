import Foundation

/// The segments of a JPEG file (ITU-T T.81, Annex B), to keep only what draws the picture. Besides its
/// pixels, a photo's file can carry where and when it was taken and with what (EXIF, XMP, IPTC), a
/// colour profile, comments, and further pictures after the first (MPF, for HDR or depth).
/// `PhotoShrink` passes every JPEG it makes through `withoutMetadata`, whatever ImageIO chose to write.
public enum JPEG {
    /// The file with only what draws the picture: the start, the tables, the frame, each scan with its
    /// coded data, and the end. Taken out: every APPn segment (EXIF and XMP are APP1, an ICC profile or
    /// MPF APP2, IPTC APP13) except a JFIF header with no thumbnail (APP0) and Adobe's colour-transform
    /// marker (APP14), which a decoder may need to read the colours right; every comment (COM); fill
    /// bytes between segments; and everything after the first picture's end, where MPF puts its other
    /// pictures. Nil when the bytes are not a whole JPEG: no start (SOI), a segment cut short, a scan
    /// with no end, or an end (EOI) before any scan.
    public static func withoutMetadata(_ file: Data) -> Data? {
        guard let found = segments(Array(file)) else { return nil }
        var out = Data()
        out.reserveCapacity(file.count)
        for segment in found where keeps(segment) {
            out.append(contentsOf: [0xFF, segment.marker])
            out.append(contentsOf: segment.body)
            out.append(contentsOf: segment.scan)
        }
        return out
    }

    /// The marker of each segment in the file, in order, from SOI (`0xD8`) to EOI (`0xD9`): `0xE1` for
    /// APP1, `0xDA` for a scan, and so on. Nil as for `withoutMetadata`.
    public static func markers(_ file: Data) -> [UInt8]? {
        segments(Array(file))?.map(\.marker)
    }

    /// One segment: its marker (the byte after 0xFF), the bytes after the marker (its two-byte length,
    /// which counts itself, and its contents; none for a marker that stands alone), and after a scan's
    /// header (SOS) the coded picture up to the next marker.
    struct Segment {
        let marker: UInt8
        let body: ArraySlice<UInt8>
        let scan: ArraySlice<UInt8>
    }

    static func segments(_ bytes: [UInt8]) -> [Segment]? {
        guard bytes.count >= 2, bytes[0] == 0xFF, bytes[1] == 0xD8 else { return nil }
        var found = [Segment(marker: 0xD8, body: [], scan: [])]
        var scanned = false
        var i = 2
        while true {
            guard i < bytes.count, bytes[i] == 0xFF else { return nil }
            while i < bytes.count, bytes[i] == 0xFF { i += 1 } // a marker may follow any number of fill bytes
            guard i < bytes.count else { return nil }
            let marker = bytes[i]
            i += 1
            switch marker {
            case 0xD9: // EOI: anything after it is not this picture
                found.append(Segment(marker: marker, body: [], scan: []))
                return scanned ? found : nil
            case 0x00, 0xD8: // a stuffed byte where a marker belongs, or a second start
                return nil
            case 0x01, 0xD0...0xD7: // TEM and RSTn stand alone
                found.append(Segment(marker: marker, body: [], scan: []))
            default:
                guard i + 2 <= bytes.count else { return nil }
                let length = Int(bytes[i]) << 8 | Int(bytes[i + 1])
                guard length >= 2, i + length <= bytes.count else { return nil }
                let body = bytes[i..<i + length]
                i += length
                var scan: ArraySlice<UInt8> = []
                if marker == 0xDA {
                    // The coded data runs to the first 0xFF that is not a stuffed 0xFF 0x00 or a restart
                    // marker (RST0 to RST7), which belong to it.
                    let start = i
                    while true {
                        guard i + 1 < bytes.count else { return nil }
                        if bytes[i] == 0xFF, bytes[i + 1] != 0x00, !(0xD0...0xD7).contains(bytes[i + 1]) { break }
                        i += 1
                    }
                    scan = bytes[start..<i]
                    scanned = true
                }
                found.append(Segment(marker: marker, body: body, scan: scan))
            }
        }
    }

    /// Whether `withoutMetadata` keeps the segment: everything but APP0 to APP15 and COM, and of those
    /// only a plain JFIF header and Adobe's marker.
    static func keeps(_ segment: Segment) -> Bool {
        let body = Array(segment.body)
        switch segment.marker {
        case 0xE0:
            // "JFIF\0", the version, the units, the two densities, and a thumbnail 0 by 0: 16 bytes.
            return body.count == 16 && body[2..<7].elementsEqual(Array("JFIF".utf8) + [0]) && body[14] == 0 && body[15] == 0
        case 0xEE:
            // "Adobe", the version, two flag words and the colour transform: 14 bytes.
            return body.count == 14 && body[2..<7].elementsEqual("Adobe".utf8)
        case 0xE1...0xEF, 0xFE:
            return false
        default:
            return true
        }
    }
}
