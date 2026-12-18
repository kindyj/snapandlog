/// The pieces of JavaScript's own behaviour that the website's helpers lean on, so that each port in
/// this package gives the answer the page gives: `Number(text)`, `Math.round`, a number written into
/// text, and `String.prototype.trim`. Each follows ECMA-262; the cases in JavaScriptTests.swift were
/// read from Node 22.
public enum JS {
    /// `Number(text)` (ECMA-262 StringToNumber). White space at either end is ignored and an empty
    /// string is 0. Otherwise the text must be a decimal with an optional sign, point and exponent,
    /// `Infinity` with an optional sign, or `0x`, `0o` or `0b` and digits with no sign. Anything else is NaN.
    public static func number(_ text: String) -> Double {
        let bytes = Array(trim(text).utf8)
        if bytes.isEmpty { return 0 }
        if bytes.count >= 2, bytes[0] == ascii("0"), let base = radix(of: bytes[1]) {
            return nonDecimal(bytes[2...], radix: base)
        }
        return decimal(bytes)
    }

    /// `Math.round(x)`: the nearest whole number, and of two equally near the one toward +infinity,
    /// so -2.5 is -2 where Swift's `rounded()` gives -3. A negative number that rounds to 0 gives -0.
    public static func round(_ x: Double) -> Double {
        guard x.isFinite else { return x }
        let down = x.rounded(.down)
        let rounded = x - down >= 0.5 ? down + 1 : down
        return rounded == 0 && x.sign == .minus ? -0.0 : rounded
    }

    /// A number written into text as JavaScript writes it (`String(x)`, or `${x}` in a template):
    /// 350, not Swift's 350.0; 1e21 and above, and below 1e-6, with an exponent (1e+21, 1e-7).
    public static func string(_ x: Double) -> String {
        if x.isNaN { return "NaN" }
        if x == 0 { return "0" }
        if x < 0 { return "-" + string(-x) }
        if x.isInfinite { return "Infinity" }
        // Swift's description has the same digits, the fewest that read back as x, and only lays them
        // out differently: "350.0", "1e+16", "1e-05". Take the digits and where the point goes.
        let text = x.description
        let halves = text.split(separator: "e", maxSplits: 1)
        let exponent = halves.count > 1 ? Int(halves[1]) ?? 0 : 0
        let mantissa = halves[0].split(separator: ".", omittingEmptySubsequences: false)
        let whole = mantissa[0]
        let fraction = mantissa.count > 1 ? mantissa[1] : ""
        var digits = Array((whole + fraction).utf8)
        var point = whole.count + exponent // the value is 0.<digits> times 10^point
        while digits.first == ascii("0") {
            digits.removeFirst()
            point -= 1
        }
        while digits.last == ascii("0") { digits.removeLast() }
        let k = digits.count
        let all = String(decoding: digits, as: UTF8.self)
        if k <= point && point <= 21 { return all + String(repeating: "0", count: point - k) }
        if 0 < point && point <= 21 {
            return String(decoding: digits[..<point], as: UTF8.self) + "." + String(decoding: digits[point...], as: UTF8.self)
        }
        if -6 < point && point <= 0 { return "0." + String(repeating: "0", count: -point) + all }
        let e = point - 1
        let power = (e >= 0 ? "e+" : "e-") + String(abs(e))
        if k == 1 { return all + power }
        return String(decoding: digits[..<1], as: UTF8.self) + "." + String(decoding: digits[1...], as: UTF8.self) + power
    }

    /// `text.trim()`: without JavaScript's white space and line ends at either end.
    public static func trim(_ text: String) -> String {
        let scalars = text.unicodeScalars
        guard let first = scalars.firstIndex(where: { !isSpace($0) }),
              let last = scalars.lastIndex(where: { !isSpace($0) })
        else { return "" }
        return String(Substring(scalars[first...last]))
    }

    /// ECMA-262 WhiteSpace and LineTerminator: tab, vertical tab, form feed, the byte order mark,
    /// every space separator (Unicode Zs), and the four line ends. Not U+180E, and not U+200B.
    static func isSpace(_ s: Unicode.Scalar) -> Bool {
        switch s.value {
        case 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F,
             0x3000, 0xFEFF:
            return true
        default:
            return false
        }
    }

    static func ascii(_ c: Unicode.Scalar) -> UInt8 { UInt8(c.value) }

    static func isDigit(_ b: UInt8) -> Bool { b >= ascii("0") && b <= ascii("9") }

    private static func radix(of b: UInt8) -> Int? {
        switch b {
        case ascii("x"), ascii("X"): return 16
        case ascii("o"), ascii("O"): return 8
        case ascii("b"), ascii("B"): return 2
        default: return nil
        }
    }

    private static func digitValue(_ b: UInt8) -> Int? {
        switch b {
        case ascii("0")...ascii("9"): return Int(b - ascii("0"))
        case ascii("a")...ascii("f"): return Int(b - ascii("a")) + 10
        case ascii("A")...ascii("F"): return Int(b - ascii("A")) + 10
        default: return nil
        }
    }

    /// `0x`, `0o` or `0b` digits, rounded to the nearest Double (ties to even), as JavaScript does.
    private static func nonDecimal(_ digits: ArraySlice<UInt8>, radix: Int) -> Double {
        if digits.isEmpty { return .nan }
        let bitsPerDigit = radix.trailingZeroBitCount
        var kept: UInt64 = 0 // the leading bits, at most 54: a Double's 53 and one to round by
        var keptCount = 0
        var dropped = 0 // the bits after those
        var droppedAnyOne = false
        for b in digits {
            guard let value = digitValue(b), value < radix else { return .nan }
            for shift in stride(from: bitsPerDigit - 1, through: 0, by: -1) {
                let bit = (value >> shift) & 1
                if keptCount == 0 && bit == 0 { continue } // a leading zero
                if keptCount < 54 {
                    kept = kept << 1 | UInt64(bit)
                    keptCount += 1
                } else {
                    dropped += 1
                    if bit == 1 { droppedAnyOne = true }
                }
            }
        }
        if keptCount <= 53 { return Double(kept) }
        let roundBit = kept & 1
        var significand = kept >> 1
        if roundBit == 1 && (droppedAnyOne || significand & 1 == 1) { significand += 1 }
        return Double(sign: .plus, exponent: dropped + 1, significand: Double(significand))
    }

    /// A decimal: an optional sign, then `Infinity`, or digits with an optional point and exponent and
    /// at least one digit beside the point.
    private static func decimal(_ b: [UInt8]) -> Double {
        var i = 0
        var negative = false
        if b[0] == ascii("+") || b[0] == ascii("-") {
            negative = b[0] == ascii("-")
            i = 1
        }
        if b[i...].elementsEqual("Infinity".utf8) { return negative ? -.infinity : .infinity }
        let wholeStart = i
        while i < b.count, isDigit(b[i]) { i += 1 }
        let whole = b[wholeStart..<i]
        var fraction = b[i..<i]
        if i < b.count, b[i] == ascii(".") {
            i += 1
            let fractionStart = i
            while i < b.count, isDigit(b[i]) { i += 1 }
            fraction = b[fractionStart..<i]
        }
        if whole.isEmpty && fraction.isEmpty { return .nan }
        var exponent: ArraySlice<UInt8> = []
        if i < b.count, b[i] == ascii("e") || b[i] == ascii("E") {
            let exponentStart = i + 1
            i += 1
            if i < b.count, b[i] == ascii("+") || b[i] == ascii("-") { i += 1 }
            let digitsStart = i
            while i < b.count, isDigit(b[i]) { i += 1 }
            if i == digitsStart { return .nan }
            exponent = b[exponentStart..<i]
        }
        if i != b.count { return .nan }
        // Written out plainly for Swift's parser, which rounds correctly as JavaScript does.
        var plain = whole.isEmpty ? "0" : String(decoding: whole, as: UTF8.self)
        if !fraction.isEmpty { plain += "." + String(decoding: fraction, as: UTF8.self) }
        if !exponent.isEmpty { plain += "e" + String(decoding: exponent, as: UTF8.self) }
        let magnitude = Double(plain) ?? outOfRange(whole: whole, fraction: fraction, exponent: exponent)
        return negative ? -magnitude : magnitude
    }

    /// Swift's parser answers nil, not infinity or 0, for a decimal too large or too small for a
    /// Double on some platforms. JavaScript gives Infinity and 0: decide which by the number's size.
    private static func outOfRange(whole: ArraySlice<UInt8>, fraction: ArraySlice<UInt8>, exponent: ArraySlice<UInt8>) -> Double {
        let digits = Array(whole) + Array(fraction)
        guard let firstNonZero = digits.firstIndex(where: { $0 != ascii("0") }) else { return 0 }
        // The power of ten just above the number, with an exponent too long for an Int held at a bound.
        let text = String(decoding: exponent, as: UTF8.self)
        let power = Int(text) ?? (text.hasPrefix("-") ? Int.min / 2 : Int.max / 2)
        let order = whole.count - firstNonZero + power
        return order > 0 ? .infinity : 0
    }
}
