extension JS {
    /// `x.toFixed(digits)` (ECMA-262 Number.prototype.toFixed), for 0 to 100 digits: the number with
    /// exactly that many decimals, rounded from the double's exact binary value, and of two equally
    /// near the larger in size. So 0.125 is "0.13", where `String(format: "%.2f")` gives "0.12"
    /// (C rounds a tie to even), and 2.675 is "2.67" (it is really 2.67499999…). -0 is "0.00", and
    /// from 1e21 up, NaN and Infinity are written as `String(x)` writes them.
    public static func toFixed(_ x: Double, _ digits: Int) -> String {
        precondition((0...100).contains(digits), "toFixed takes 0 to 100 digits")
        if !x.isFinite { return string(x) }
        let sign = x < 0 ? "-" : ""
        let v = x < 0 ? -x : x
        if v >= 1e21 { return sign + string(v) }
        var n = roundedScaled(v, digits) // the integer n with n / 10^digits nearest v, as decimal digits
        if digits > 0 {
            if n.count <= digits { n = Array(repeating: ascii("0"), count: digits + 1 - n.count) + n }
            let point = n.count - digits
            n = Array(n[..<point]) + [ascii(".")] + Array(n[point...])
        }
        return sign + String(decoding: n, as: UTF8.self)
    }

    /// The decimal digits of v times 10^f, rounded to a whole number, a tie up; "0" for none. v is
    /// finite, not negative and below 1e21. A double is m times 2^e exactly, with a whole m, so the
    /// arithmetic is done on whole numbers in base 10^9 and nothing is rounded along the way.
    private static func roundedScaled(_ v: Double, _ f: Int) -> [UInt8] {
        let m = v.exponentBitPattern == 0 ? v.significandBitPattern : v.significandBitPattern | (1 << 52)
        let e = v.exponentBitPattern == 0 ? -1074 : Int(v.exponentBitPattern) - 1075
        var q = BaseBillion(m)
        var digits: [UInt8]
        if e >= 0 {
            // A whole number: m times 2^e, then f zeros.
            q.multiply(byPowerOf: 2, e)
            digits = q.decimalDigits + Array(repeating: ascii("0"), count: f)
        } else {
            // v = m / 2^k = m * 5^k / 10^k, so the digits of m * 5^k with the point k from the right.
            let k = -e
            q.multiply(byPowerOf: 5, k)
            digits = q.decimalDigits
            if f >= k {
                digits += Array(repeating: ascii("0"), count: f - k)
            } else {
                let dropped = k - f
                if digits.count < dropped + 1 {
                    digits = Array(repeating: ascii("0"), count: dropped + 1 - digits.count) + digits
                }
                let firstDropped = digits[digits.count - dropped]
                digits.removeLast(dropped)
                if firstDropped >= ascii("5") { increment(&digits) }
            }
        }
        while digits.count > 1, digits.first == ascii("0") { digits.removeFirst() }
        return digits.isEmpty ? [ascii("0")] : digits
    }

    /// Adds one to a number written as decimal digits.
    private static func increment(_ digits: inout [UInt8]) {
        var i = digits.count - 1
        while i >= 0 {
            if digits[i] == ascii("9") {
                digits[i] = ascii("0")
                i -= 1
            } else {
                digits[i] += 1
                return
            }
        }
        digits.insert(ascii("1"), at: 0)
    }
}

/// A whole number not below 0, as base-10^9 limbs, least significant first: only what `toFixed` needs.
private struct BaseBillion {
    static let base: UInt64 = 1_000_000_000
    var limbs: [UInt64]

    init(_ value: UInt64) {
        limbs = []
        var x = value
        repeat {
            limbs.append(x % Self.base)
            x /= Self.base
        } while x > 0
    }

    /// Times p^count, for p of 2 or 5, a chunk at a time small enough that no limb overflows.
    mutating func multiply(byPowerOf p: UInt64, _ count: Int) {
        let chunk = p == 2 ? 30 : 13 // 2^30 and 5^13 are both below 2^31
        var left = count
        while left > 0 {
            let step = min(left, chunk)
            var factor: UInt64 = 1
            for _ in 0..<step { factor *= p }
            multiply(by: factor)
            left -= step
        }
    }

    private mutating func multiply(by factor: UInt64) {
        var carry: UInt64 = 0
        for i in limbs.indices {
            let product = limbs[i] * factor + carry // below 10^9 * 2^31 + 2^32, well inside 64 bits
            limbs[i] = product % Self.base
            carry = product / Self.base
        }
        while carry > 0 {
            limbs.append(carry % Self.base)
            carry /= Self.base
        }
    }

    /// The decimal digits, most significant first, with no leading zero ("0" for zero).
    var decimalDigits: [UInt8] {
        var out = Array(String(limbs[limbs.count - 1]).utf8)
        for limb in limbs.dropLast().reversed() {
            let text = Array(String(limb).utf8)
            out += Array(repeating: UInt8(ascii: "0"), count: 9 - text.count) + text
        }
        return out
    }
}
