/// The two web-platform pieces the page's Digital Link reading leans on, by hand so they give the
/// page's answer on every platform: `decodeURIComponent` (ECMA-262) and the path of `new URL(text)`
/// (the WHATWG URL Standard, as Node 22's parser has it). Foundation's `URL` and `URLComponents` parse
/// by other rules (RFC 3986). The cases in JavaScriptURLTests.swift were read from Node 22.
extension JS {
    /// `decodeURIComponent(text)`, nil where JavaScript throws a URIError: a "%" without two hex digits
    /// after it, a byte that cannot start a character, a sequence cut short, or bytes that are not
    /// UTF-8 for one code point (an overlong form, a surrogate, past U+10FFFF).
    public static func decodeURIComponent(_ text: String) -> String? {
        decodeURIComponent(Array(text.utf16)).map { String(decoding: $0, as: UTF16.self) }
    }

    /// ECMA-262's Decode(string, "") on UTF-16 units, step for step.
    static func decodeURIComponent(_ s: [UInt16]) -> [UInt16]? {
        var out: [UInt16] = []
        out.reserveCapacity(s.count)
        var k = 0
        while k < s.count {
            if s[k] != percent {
                out.append(s[k])
                k += 1
                continue
            }
            if k + 3 > s.count { return nil }
            guard let first = hexOctet(s, k + 1) else { return nil }
            k += 2
            let n = (~first).leadingZeroBitCount // the leading 1 bits
            if n == 0 {
                out.append(UInt16(first))
                k += 1
                continue
            }
            if n == 1 || n > 4 { return nil }
            if k + 3 * (n - 1) >= s.count { return nil }
            var octets = [first]
            for _ in 1..<n {
                k += 1
                if s[k] != percent { return nil }
                guard let next = hexOctet(s, k + 1) else { return nil }
                octets.append(next)
                k += 2
            }
            guard let value = utf8CodePoint(octets) else { return nil }
            if value < 0x10000 {
                out.append(UInt16(value))
            } else {
                out.append(UInt16(0xD800 + ((value - 0x10000) >> 10)))
                out.append(UInt16(0xDC00 + ((value - 0x10000) & 0x3FF)))
            }
            k += 1
        }
        return out
    }

    /// The code point that 2 to 4 bytes are the well-formed UTF-8 of (Unicode, table 3-7), or nil.
    static func utf8CodePoint(_ o: [UInt8]) -> UInt32? {
        func continues(_ b: UInt8, _ low: UInt8 = 0x80, _ high: UInt8 = 0xBF) -> Bool { b >= low && b <= high }
        switch o.count {
        case 2:
            guard o[0] >= 0xC2, o[0] <= 0xDF, continues(o[1]) else { return nil }
            return UInt32(o[0] & 0x1F) << 6 | UInt32(o[1] & 0x3F)
        case 3:
            let low: UInt8 = o[0] == 0xE0 ? 0xA0 : 0x80
            let high: UInt8 = o[0] == 0xED ? 0x9F : 0xBF
            guard o[0] >= 0xE0, o[0] <= 0xEF, continues(o[1], low, high), continues(o[2]) else { return nil }
            return UInt32(o[0] & 0x0F) << 12 | UInt32(o[1] & 0x3F) << 6 | UInt32(o[2] & 0x3F)
        case 4:
            let low: UInt8 = o[0] == 0xF0 ? 0x90 : 0x80
            let high: UInt8 = o[0] == 0xF4 ? 0x8F : 0xBF
            guard o[0] >= 0xF0, o[0] <= 0xF4, continues(o[1], low, high), continues(o[2]), continues(o[3])
            else { return nil }
            return UInt32(o[0] & 0x07) << 18 | UInt32(o[1] & 0x3F) << 12 | UInt32(o[2] & 0x3F) << 6 | UInt32(o[3] & 0x3F)
        default:
            return nil
        }
    }

    /// `new URL(text).pathname.split("/").slice(1)`: the path's segments as the WHATWG parser writes
    /// them (dot segments resolved, percent-encoded), or nil where `new URL` throws.
    ///
    /// Only for what `gtinFromDigitalLink` passes it: text that starts with "http://" or "https://" in
    /// any case and holds no UTF-16 unit up to U+0020 and no backslash, so none of the parser's
    /// clean-up (dropping tabs and line breaks, trimming, reading "\" as "/") applies. The parser
    /// throws only over the address's authority: an "@" with no host after it, no host, a host it
    /// refuses (`validHost`), or a port that is not digits or is past 65535.
    static func urlPath(_ u: [UInt16]) -> [[UInt16]]? {
        guard let schemeEnd = u.firstIndex(of: colon) else { return nil }
        // Any number of slashes after the scheme, then the authority up to the next "/", "?" or "#".
        var i = schemeEnd + 1
        while i < u.count && u[i] == slash { i += 1 }
        let authorityStart = i
        while i < u.count && u[i] != slash && u[i] != question && u[i] != hash { i += 1 }
        // A user name and password, up to the last "@", are no part of the host.
        var hostStart = authorityStart
        if let at = u[authorityStart..<i].lastIndex(of: 0x40) {
            hostStart = at + 1
            if hostStart == i { return nil }
        }
        // The host runs to a ":" outside square brackets, or to the end of the authority.
        var hostEnd = hostStart
        var insideBrackets = false
        while hostEnd < i && (u[hostEnd] != colon || insideBrackets) {
            if u[hostEnd] == 0x5B { insideBrackets = true } else if u[hostEnd] == 0x5D { insideBrackets = false }
            hostEnd += 1
        }
        if hostEnd == hostStart || !validHost(u[hostStart..<hostEnd]) { return nil }
        if hostEnd < i {
            var port = 0
            for c in u[(hostEnd + 1)..<i] {
                guard isDigit(c) else { return nil }
                port = min(port * 10 + Int(c - 0x30), 65536)
            }
            if port > 65535 { return nil }
        }
        // The path: from after one "/" to a "?", a "#" or the end.
        var segments: [[UInt16]] = []
        var k = i
        if k < u.count && u[k] == slash { k += 1 }
        var start = k
        while true {
            let c: UInt16? = k < u.count ? u[k] : nil
            if c == nil || c == slash || c == question || c == hash {
                let buffer = u[start..<k]
                switch dots(buffer) {
                case 2:
                    if !segments.isEmpty { segments.removeLast() }
                    if c != slash { segments.append([]) }
                case 1:
                    if c != slash { segments.append([]) }
                default:
                    segments.append(percentEncodedForPath(buffer))
                }
                if c != slash { return segments }
                start = k + 1
            }
            k += 1
        }
    }

    /// A path segment as the parser writes it: each character of the path percent-encode set as the
    /// "%XX" of its UTF-8 bytes. As Node 22's parser has the set: controls, space, `"`, "#", "<", ">",
    /// "?", "`", "{", "}", DEL and everything past it; not "^" or "|". A "%" is left as it is.
    static func percentEncodedForPath(_ segment: ArraySlice<UInt16>) -> [UInt16] {
        let hex = Array("0123456789ABCDEF".utf16)
        let encoded = Array("\"#<>?`{}".utf16)
        var out: [UInt16] = []
        for scalar in String(decoding: segment, as: UTF16.self).unicodeScalars {
            let v = scalar.value
            if v > 0x20 && v < 0x7F && !encoded.contains(UInt16(v)) {
                out.append(UInt16(v))
                continue
            }
            for byte in String(scalar).utf8 {
                out += [percent, hex[Int(byte >> 4)], hex[Int(byte & 0x0F)]]
            }
        }
        return out
    }

    /// 1 for a single-dot path segment ("." or "%2e"), 2 for a double-dot one ("..", ".%2e", "%2e."
    /// or "%2e%2e"), any case; else 0.
    static func dots(_ segment: ArraySlice<UInt16>) -> Int {
        var rest = segment[...]
        var count = 0
        while !rest.isEmpty {
            if rest.first == dot {
                rest = rest.dropFirst()
            } else if rest.count >= 3, rest.first == percent, rest.dropFirst().first == 0x32,
                      GS1.asciiLower(rest.dropFirst(2).first!) == 0x65 {
                rest = rest.dropFirst(3)
            } else {
                return 0
            }
            count += 1
            if count > 2 { return 0 }
        }
        return count
    }

    /// The host parser for a special scheme: an IPv6 address in square brackets, or a domain, which is
    /// percent-decoded, read as UTF-8, put through "domain to ASCII", checked for forbidden code
    /// points, and read as an IPv4 address when it ends in a number.
    ///
    /// "Domain to ASCII" is UTS 46 ToASCII. For a domain of ASCII only, which is any address a GS1
    /// Digital Link standard example or a brand's site uses, that is lowercasing, and this is exact.
    /// Unicode's IDNA tables are not here, so a domain holding other characters is refused only for what
    /// UTS 46 refuses whatever else it does: a forbidden ASCII code point, or U+FFFD (what bytes that are
    /// not UTF-8 decode to). A label starting "xn--" is taken as valid Punycode. The page refuses some
    /// domains this takes (docs/ios.md: where the app differs from the page).
    static func validHost(_ host: ArraySlice<UInt16>) -> Bool {
        if host.first == 0x5B {
            guard host.count >= 2, host.last == 0x5D else { return false }
            return validIPv6(Array(host.dropFirst().dropLast()))
        }
        let utf8 = Array(String(decoding: host, as: UTF16.self).utf8)
        var bytes: [UInt8] = []
        var i = 0
        while i < utf8.count {
            if utf8[i] == 0x25, i + 2 < utf8.count, let byte = hexPair(utf8[i + 1], utf8[i + 2]) {
                bytes.append(byte)
                i += 3
            } else {
                bytes.append(utf8[i])
                i += 1
            }
        }
        let scalars = String(decoding: bytes, as: UTF8.self).unicodeScalars
        if scalars.contains(where: { !$0.isASCII }) {
            return !scalars.contains { ($0.isASCII && isForbiddenInDomain(UInt8($0.value))) || $0 == "\u{FFFD}" }
        }
        let domain = bytes.map { $0 >= 0x41 && $0 <= 0x5A ? $0 + 0x20 : $0 }
        if domain.contains(where: isForbiddenInDomain) { return false }
        return !endsInANumber(domain) || validIPv4(domain)
    }

    /// A forbidden domain code point of ASCII: a C0 control, space, "#", "%", "/", ":", "<", ">", "?",
    /// "@", "[", "\", "]", "^", "|" or DEL.
    static func isForbiddenInDomain(_ b: UInt8) -> Bool {
        b <= 0x20 || b == 0x7F || Array("#%/:<>?@[\\]^|".utf8).contains(b)
    }

    /// The URL Standard's "ends in a number".
    static func endsInANumber(_ domain: [UInt8]) -> Bool {
        var parts = domain.split(separator: 0x2E, omittingEmptySubsequences: false)
        if parts.last!.isEmpty {
            if parts.count == 1 { return false }
            parts.removeLast()
        }
        let last = parts.last!
        if !last.isEmpty && last.allSatisfy(isDigit) { return true }
        return ipv4Number(last) != nil
    }

    /// The URL Standard's IPv4 parser, for whether it fails.
    static func validIPv4(_ domain: [UInt8]) -> Bool {
        var parts = domain.split(separator: 0x2E, omittingEmptySubsequences: false)
        if parts.last!.isEmpty && parts.count > 1 { parts.removeLast() }
        if parts.count > 4 { return false }
        var numbers: [UInt64] = []
        for part in parts {
            guard let number = ipv4Number(part) else { return false }
            numbers.append(number)
        }
        if numbers.dropLast().contains(where: { $0 > 255 }) { return false }
        return numbers.last! < UInt64(1) << (8 * (5 - numbers.count))
    }

    /// The URL Standard's IPv4 number parser: decimal, "0x" hex, or "0" octal; nil where it fails. A
    /// value past 2^32 is held at 2^32 + 1, which every check refuses as it would the true value.
    static func ipv4Number(_ part: ArraySlice<UInt8>) -> UInt64? {
        if part.isEmpty { return nil }
        var digits = part
        var radix: UInt64 = 10
        if digits.count >= 2 && digits.first == 0x30 && (digits.dropFirst().first == 0x78 || digits.dropFirst().first == 0x58) {
            digits = digits.dropFirst(2)
            radix = 16
        } else if digits.count >= 2 && digits.first == 0x30 {
            digits = digits.dropFirst()
            radix = 8
        }
        var value: UInt64 = 0
        for b in digits {
            guard let d = hexValue(b), UInt64(d) < radix else { return nil }
            value = min(value * radix + UInt64(d), (1 << 32) + 1)
        }
        return value
    }

    /// The URL Standard's IPv6 parser, for whether it fails.
    static func validIPv6(_ s: [UInt16]) -> Bool {
        var p = 0
        var pieceIndex = 0
        var compressed = false
        func at(_ i: Int) -> UInt16? { i < s.count ? s[i] : nil }
        if at(p) == colon {
            if at(p + 1) != colon { return false }
            p += 2
            pieceIndex += 1
            compressed = true
        }
        while p < s.count {
            if pieceIndex == 8 { return false }
            if s[p] == colon {
                if compressed { return false }
                p += 1
                pieceIndex += 1
                compressed = true
                continue
            }
            var length = 0
            while length < 4, let c = at(p), hexValue(c) != nil {
                p += 1
                length += 1
            }
            if at(p) == dot {
                // An IPv4 address in the last two pieces.
                if length == 0 { return false }
                p -= length
                if pieceIndex > 6 { return false }
                var numbersSeen = 0
                while p < s.count {
                    if numbersSeen > 0 {
                        guard s[p] == dot, numbersSeen < 4 else { return false }
                        p += 1
                    }
                    guard let first = at(p), isDigit(first) else { return false }
                    var piece: Int? = nil
                    while let c = at(p), isDigit(c) {
                        let number = Int(c - 0x30)
                        if piece == 0 { return false }
                        piece = (piece ?? 0) * 10 + number
                        if piece! > 255 { return false }
                        p += 1
                    }
                    numbersSeen += 1
                    if numbersSeen == 2 || numbersSeen == 4 { pieceIndex += 1 }
                }
                return numbersSeen == 4 && (compressed || pieceIndex == 8)
            } else if at(p) == colon {
                p += 1
                if p == s.count { return false }
            } else if p < s.count {
                return false
            }
            pieceIndex += 1
        }
        return compressed || pieceIndex == 8
    }

    static func isDigit(_ c: UInt16) -> Bool { c >= 0x30 && c <= 0x39 }

    static func hexValue<T: BinaryInteger>(_ c: T) -> Int? {
        switch c {
        case 0x30...0x39: return Int(c) - 0x30
        case 0x41...0x46: return Int(c) - 0x41 + 10
        case 0x61...0x66: return Int(c) - 0x61 + 10
        default: return nil
        }
    }

    static func hexPair<T: BinaryInteger>(_ high: T, _ low: T) -> UInt8? {
        guard let h = hexValue(high), let l = hexValue(low) else { return nil }
        return UInt8(h * 16 + l)
    }

    static func hexOctet(_ s: [UInt16], _ at: Int) -> UInt8? {
        at + 1 < s.count ? hexPair(s[at], s[at + 1]) : nil
    }

    static let percent: UInt16 = 0x25
    static let slash: UInt16 = 0x2F
    static let colon: UInt16 = 0x3A
    static let question: UInt16 = 0x3F
    static let hash: UInt16 = 0x23
    static let dot: UInt16 = 0x2E
}
