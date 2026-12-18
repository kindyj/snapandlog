extension JS {
    /// `encodeURIComponent(text)` (ECMA-262): every UTF-8 byte of the text written as `%` and two capital
    /// hex digits, but for the ASCII letters and digits and `-_.!~*'()`, which stay as they are. JavaScript
    /// throws on a lone surrogate, which a Swift string cannot hold. Not Foundation's
    /// `addingPercentEncoding`, whose character sets keep other characters, such as `/` or `?`.
    public static func encodeURIComponent(_ text: String) -> String {
        let hexDigits = Array("0123456789ABCDEF".unicodeScalars)
        var out = String.UnicodeScalarView()
        for byte in text.utf8 {
            if keepsInURIComponent(byte) {
                out.append(Unicode.Scalar(byte))
            } else {
                out.append("%")
                out.append(hexDigits[Int(byte >> 4)])
                out.append(hexDigits[Int(byte & 0x0F)])
            }
        }
        return String(out)
    }

    /// The bytes `encodeURIComponent` leaves alone: ECMA-262's uriAlpha, DecimalDigit and uriMark.
    private static func keepsInURIComponent(_ b: UInt8) -> Bool {
        switch b {
        case UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "0")...UInt8(ascii: "9"),
             UInt8(ascii: "-"), UInt8(ascii: "_"), UInt8(ascii: "."), UInt8(ascii: "!"), UInt8(ascii: "~"), UInt8(ascii: "*"),
             UInt8(ascii: "'"), UInt8(ascii: "("), UInt8(ascii: ")"):
            return true
        default:
            return false
        }
    }
}
