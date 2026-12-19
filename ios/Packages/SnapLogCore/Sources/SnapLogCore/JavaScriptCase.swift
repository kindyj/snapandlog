extension JS {
    /// `text.toLowerCase()` (ECMA-262: Unicode's full default lower-case mapping, with no locale), so
    /// that a search lower-cased here holds what the page's would. Each character is lowered by its full
    /// mapping (the dotted capital I becomes "i" and a combining dot, two characters), and a capital sigma
    /// at the end of a word becomes the final sigma, the one rule of Unicode's that depends on what is
    /// around a character (`Final_Sigma`). Swift's `lowercased()` has no such rule: "ΟΔΟΣ" is "οδοσ" there
    /// and "οδος" in JavaScript.
    public static func toLowerCase(_ text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        var lower = String.UnicodeScalarView()
        for (i, scalar) in scalars.enumerated() {
            if scalar.value == 0x03A3, endsAWord(scalars, at: i) {
                lower.append("\u{03C2}")
            } else {
                lower.append(contentsOf: scalar.properties.lowercaseMapping.unicodeScalars)
            }
        }
        return String(lower)
    }

    /// `Final_Sigma` (Unicode, "Default Case Conversion"): a cased letter comes before, with only
    /// case-ignorable characters between, and no cased letter after but across case-ignorable ones. A
    /// character that is both, such as U+0345, is passed over as case-ignorable, as ICU (which Node's
    /// `toLowerCase` uses) passes it over.
    private static func endsAWord(_ scalars: [Unicode.Scalar], at i: Int) -> Bool {
        var before = i - 1
        while before >= 0, scalars[before].properties.isCaseIgnorable { before -= 1 }
        guard before >= 0, scalars[before].properties.isCased else { return false }
        var after = i + 1
        while after < scalars.count, scalars[after].properties.isCaseIgnorable { after += 1 }
        return !(after < scalars.count && scalars[after].properties.isCased)
    }

    /// `a === b` for two strings: the same UTF-16 code units. Swift's `==` takes an "é" written as one
    /// character to be the same as one written as "e" and an accent; JavaScript does not. Nil (`undefined`)
    /// is never the same as a string.
    public static func identical(_ a: String?, _ b: String) -> Bool {
        guard let a else { return false }
        return a.utf16.elementsEqual(b.utf16)
    }

    /// `text.split(/\s+/).filter(Boolean)`: the pieces between runs of JavaScript's white space, none empty.
    public static func words(_ text: String) -> [String] {
        var words: [String] = []
        var word = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            if isSpace(scalar) {
                if !word.isEmpty { words.append(String(word)) }
                word = String.UnicodeScalarView()
            } else {
                word.append(scalar)
            }
        }
        if !word.isEmpty { words.append(String(word)) }
        return words
    }

    /// `text.includes(part)`: the UTF-16 code units of `part` appear in `text`'s, one after another.
    /// Not Swift's `contains`, which compares whole characters: it finds no "e" in an "e" followed by a
    /// combining accent, where JavaScript does.
    public static func includes(_ text: String, _ part: String) -> Bool {
        let units = Array(text.utf16)
        let wanted = Array(part.utf16)
        if wanted.isEmpty { return true }
        guard units.count >= wanted.count else { return false }
        for start in 0...(units.count - wanted.count) where units[start..<(start + wanted.count)].elementsEqual(wanted) {
            return true
        }
        return false
    }
}
