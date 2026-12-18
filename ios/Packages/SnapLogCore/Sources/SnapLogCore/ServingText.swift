/// The readers of a product's printed serving size, from public/app.js (issues #212 and #215):
/// `servingCount`, `readServingText`, `readCountText` and `servingUnitNames`, with the word lists
/// beside them. The page reads the text with regular expressions; each is written out here as the
/// single pass it is, on the text's characters. Once a reader's character check has passed, every
/// character left is one UTF-16 unit, so positions here are the page's string indices.
extension Serving {
    /// What `readServingText` reads: `{ grams, unit, count, name }`. `count` and `name` are nil when
    /// the text names no countable thing.
    public struct Reading: Equatable, Sendable {
        public var grams: Double
        /// "g" or "ml".
        public var unit: String
        public var count: Double?
        public var name: String?

        public init(grams: Double, unit: String, count: Double?, name: String?) {
            self.grams = grams
            self.unit = unit
            self.count = count
            self.name = name
        }
    }

    /// What `readCountText` reads: `{ count, name }`.
    public struct Counted: Equatable, Sendable {
        public var count: Double
        public var name: String

        public init(count: Double, name: String) {
            self.count = count
            self.name = name
        }
    }

    /// What `servingUnitNames` gives: the name for one and for many.
    public struct UnitNames: Equatable, Sendable {
        public var one: String
        public var many: String

        public init(one: String, many: String) {
            self.one = one
            self.many = many
        }
    }

    /// `MIN_SERVING_G`: the least a serving read from text can be. The same floor is in server/barcode.js.
    public static let minServingG: Double = 2

    /// `NOT_A_UNIT`: words that are a weight, a volume or the serving itself, never a thing to count.
    static let notAUnit: Set<String> = [
        "serving", "servings", "serv", "portion", "portions", "size", "g", "gr", "gm", "gram", "grams", "ml", "oz", "ounce",
        "ounces", "fl", "fluid", "lb", "lbs", "pound", "pounds", "kg", "l", "about", "approx", "approximately",
        "ozs", "gs", "grs", "gms", "mls", "mg", "mgs", "mcg", "milligram", "milligrams", "microgram", "micrograms", "kgs", "kilo",
        "kilos", "kilogram", "kilograms", "ltr", "ltrs", "liter", "liters", "litre", "litres", "milliliter", "milliliters",
        "millilitre", "millilitres", "dl", "cl", "floz", "pint", "pints", "pt", "quart", "quarts", "qt", "gallon", "gallons", "gal",
    ]
    /// `NOT_PACKAGE`: a weight beside one of these may be the package's, not the serving's.
    static let notPackage: Set<String> = ["package", "packages", "pkg", "box", "carton", "case", "whole", "entire"]
    /// `SAME_PLURAL`: abbreviations that read the same for one and for many.
    static let samePlural: Set<String> = ["tbsp", "tsp", "tbs", "pc", "pcs", "pkt", "oz"]
    /// `IE_WORDS`: plurals in "ies" whose one is "ie".
    static let ieWords: Set<String> = ["cookies", "brownies", "pies", "smoothies", "veggies"]
    /// `Y_WORDS`: plurals in "ies" whose one is "y".
    static let yWords: Set<String> = ["berries", "cherries", "fries", "candies", "patties", "pastries"]
    /// `COUNTABLE`: things a label counts, whose plural is the regular one.
    static let countable: Set<String> = [
        "cookie", "cracker", "chip", "slice", "piece", "cup", "bar", "stick", "biscuit", "wafer", "pretzel", "nugget", "pancake",
        "waffle", "muffin", "cake", "roll", "bun", "bagel", "strip", "ball", "bite", "square", "packet", "pouch", "can", "bottle",
        "bowl", "spoon", "scoop", "link", "tablet", "capsule", "pill", "cube", "wedge", "egg", "olive", "taco", "sheet", "tray",
        "patty", "berry", "candy", "fry", "glass", "sandwich", "pie", "brownie", "pastry", "cherry",
    ]
    /// `VULGAR`: the fractions printed as one character.
    static let vulgar: [Unicode.Scalar: Double] = ["½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1.0 / 3, "⅔": 2.0 / 3]

    /// The words `readServingText` refuses a whole text for (a range's "to", "2 x 15 g", "30 g each").
    private static let refusedWords: Set<String> = ["each", "per", "or", "and", "to", "x", "net", "total", "makes", "yield", "serves"]
    /// The words `readCountText` refuses a name for: the same, without "x".
    private static let refusedCountWords: Set<String> = ["each", "per", "or", "and", "to", "net", "total", "makes", "yield", "serves"]
    /// The weight units `readServingText` takes, each spelling whole: `g|gr|gm|grams?|ml|milliliters?|millilitres?`.
    private static let weightUnits: Set<String> = [
        "g", "gr", "gm", "gram", "grams", "ml", "milliliter", "milliliters", "millilitre", "millilitres",
    ]

    /// `servingCount(s)`: a count as printed, "3", "1.5", "1/2", "1 1/2" or "½", if it is more than 0
    /// and at most 200; else nil.
    public static func servingCount(_ s: String) -> Double? {
        let c = Array(s.unicodeScalars)
        var n: Double?
        if c.count == 1, let fraction = vulgar[c[0]] {
            n = fraction
        } else if let whole = digitRun(c, from: 0, max: 3),
                  whole == c.count || (c[whole] == "." && digitRun(c, from: whole + 1, max: 2) == c.count) {
            // /^(\d{1,3})(?:\.(\d{1,2}))?$/
            n = JS.number(s)
        } else if let slash = digitRun(c, from: 0, max: 2), slash < c.count, c[slash] == "/",
                  digitRun(c, from: slash + 1, max: 2) == c.count {
            // /^(\d{1,2})\/(\d{1,2})$/
            let top = number(c[0..<slash])
            let bottom = number(c[(slash + 1)...])
            n = bottom > 0 ? top / bottom : nil
        } else if let space = digitRun(c, from: 0, max: 2), space < c.count, c[space] == " ",
                  let slash = digitRun(c, from: space + 1, max: 2), slash < c.count, c[slash] == "/",
                  digitRun(c, from: slash + 1, max: 2) == c.count {
            // /^(\d{1,2}) (\d{1,2})\/(\d{1,2})$/
            let whole = number(c[0..<space])
            let top = number(c[(space + 1)..<slash])
            let bottom = number(c[(slash + 1)...])
            n = bottom > 0 ? whole + top / bottom : nil
        }
        guard let n, n > 0, n <= 200 else { return nil }
        return n
    }

    /// `readServingText(text)`: what a printed serving size says about its weight, or nil. Anything
    /// with two readings is nil. Taken: one weight in g or ml, in parentheses or plain, with an
    /// optional count and name before it ("3 cookies (34 g)", "1 bar 40 g", "30 g") or after it in
    /// parentheses ("34 g (3 cookies)"). (The page also gives nil for a value that is not a string;
    /// a Swift String always is one.)
    public static func readServingText(_ text: String) -> Reading? {
        let t = JS.trim(text).lowercased()
        if t.isEmpty || t.utf16.count > 120 { return nil }
        let c = Array(t.unicodeScalars)
        // /^[a-z0-9 .()/½¼¾⅓⅔'-]+$/: commas, "+", "&", ":" and the like mean more than one thing.
        guard c.allSatisfy({ isLetter($0) || isDigit($0) || " .()/'-".unicodeScalars.contains($0) || vulgar[$0] != nil })
        else { return nil }
        // /\d\s*[-–]\s*\d|\b(?:each|per|or|and|to|x|net|total|makes|yield|serves)\b/: ranges, "30 g each", "2 x 15 g".
        if hasRange(c) || words(c).contains(where: { refusedWords.contains($0) }) { return nil }
        var depth = 0
        for ch in c {
            if ch == "(" {
                depth += 1
            } else if ch == ")" {
                depth -= 1
            }
            if depth < 0 || depth > 1 { return nil }
        }
        if depth != 0 { return nil }
        let weights = weightsIn(c)
        guard weights.count == 1, let weight = weights.first else { return nil } // none (an ounce only), or two
        let amount = Array(c[weight.amount])
        // "1.000 g" is 1 g to some and 1,000 g to others: a dot and three or more digits is not read,
        // unless padded to three decimals after two whole digits ("34.500 g").
        if let dot = amount.firstIndex(of: "."), amount.count - dot - 1 >= 3,
           !(dot >= 2 && amount.count - dot - 1 == 3 && amount.last == "0") {
            return nil
        }
        let grams = Numbers.round1(JS.number(string(amount)))
        guard grams >= minServingG && grams <= 5000 else { return nil }
        let unit = c[weight.unit].first == "m" ? "ml" : "g"
        // `before`: the text before the weight without a "(" that opens on it.
        var beforeEnd = weight.amount.lowerBound
        var i = beforeEnd
        while i > 0, JS.isSpace(c[i - 1]) { i -= 1 }
        if i > 0, c[i - 1] == "(" {
            beforeEnd = i - 1
        }
        let before = trimmed(c[0..<beforeEnd])
        // `after`: the text after the weight without a ")" that closes on it.
        var afterStart = weight.unit.upperBound
        var j = afterStart
        while j < c.count, JS.isSpace(c[j]) { j += 1 }
        if j < c.count, c[j] == ")" { afterStart = j + 1 }
        let after = trimmed(c[afterStart...])
        var phrase = before
        // /^\([^()]*\)$/: anything else after the weight ("34 g dry") is more words than a count.
        if !after.isEmpty && !isParenGroup(after) { return nil }
        // Only when nothing is before the weight is the group after it read; else it is passed over.
        if before.isEmpty && !after.isEmpty { phrase = trimmed(after.dropFirst().dropLast()) }
        phrase = withoutAbout(phrase)
        if phrase.isEmpty { return Reading(grams: grams, unit: unit, count: nil, name: nil) }
        let letter = phrase.firstIndex(where: isLetter)
        let countText = trimmed(letter.map { phrase[..<$0] } ?? phrase[...])
        let nameText = letter.map { trimmed(phrase[$0...]) } ?? []
        let count = countText.isEmpty ? nil : servingCount(string(countText))
        // "0.125 cup (30 g)": a count of three decimals has no reading, but the weight beside it is the
        // serving's. Keep the weight, drop the unit. /^\d{0,3}\.\d{3,}$/
        let longCount = !countText.isEmpty && count == nil && isLongCount(countText)
        if !countText.isEmpty && count == nil && !longCount { return nil } // a count that cannot be read
        if countText.isEmpty && !nameText.isEmpty { return nil } // a word and no count
        if nameText.isEmpty { return Reading(grams: grams, unit: unit, count: count, name: nil) }
        let name = string(nameText)
        if !isName(nameText) || nameText.count > 24 { return nil }
        let nameWords = name.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        if nameWords.contains(where: { notPackage.contains($0) }) { return nil } // a package's weight
        if nameWords.contains(where: { notAUnit.contains($0) }) {
            // "1 serving (30 g)" is fine. "2 servings (60 g)" is not: whose weight is 60 g?
            return name.hasPrefix("serv") && count != 1 ? nil : Reading(grams: grams, unit: unit, count: count, name: nil)
        }
        return Reading(grams: grams, unit: unit, count: count, name: longCount ? nil : name)
    }

    /// `readCountText(text)`: a household text with a count and a name and no weight ("3 cookies"),
    /// for a record whose own `serving_g` gives the weight; nil for anything else.
    public static func readCountText(_ text: String) -> Counted? {
        // The page drops "about " before it checks the characters, so any white space after it counts.
        let t = withoutAbout(Array(JS.trim(text).lowercased().unicodeScalars))
        // /^[a-z0-9 ./½¼¾⅓⅔]+$/, at most 60 UTF-16 units.
        if t.isEmpty || string(t).utf16.count > 60
            || !t.allSatisfy({ isLetter($0) || isDigit($0) || " ./".unicodeScalars.contains($0) || vulgar[$0] != nil }) {
            return nil
        }
        guard let letter = t.firstIndex(where: isLetter), letter > 0 else { return nil }
        let count = servingCount(string(trimmed(t[..<letter])))
        let nameText = trimmed(t[letter...])
        guard let count, isName(nameText) else { return nil }
        let name = string(nameText)
        let nameWords = name.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        if nameWords.contains(where: { notPackage.contains($0) || notAUnit.contains($0) || refusedCountWords.contains($0) }) {
            return nil
        }
        return Counted(count: count, name: name)
    }

    /// `servingUnitNames(name, count)`: "cookie" and "cookies" from the name as printed beside its
    /// count. A form that cannot be made safely is the name as printed, and where the one cannot be
    /// told from a plural there is no unit at all (nil). Names are what the readers give: one or two
    /// words of ASCII letters.
    public static func servingUnitNames(_ name: String, _ count: Double) -> UnitNames? {
        let parts = name.split(separator: " ", omittingEmptySubsequences: false).map(String.init)
        let w = parts.dropLast()
        let last = parts[parts.count - 1]
        let join = { (x: String) in (w + [x]).joined(separator: " ") }
        if samePlural.contains(last) { return UnitNames(one: name, many: name) }
        // "pieces cookies": a plural in front of the noun, so which word is the many is anyone's guess.
        if w.contains(where: { $0.hasSuffix("s") }) { return nil }
        let l = Array(last.unicodeScalars)
        // /[^s]s$/ and not /(?:us|is|as)$/
        if l.count >= 2, l[l.count - 1] == "s", l[l.count - 2] != "s", !["us", "is", "as"].contains(where: { last.hasSuffix($0) }) {
            // Printed as many ("3 cookies", or "1 cookies"): find the one, only where it is plain.
            let one: String
            let doubleS = zip(l, l.dropFirst()).contains { $0 == "s" && $1 == "s" } // /ss/
            if ieWords.contains(last) {
                one = String(last.dropLast())
            } else if yWords.contains(last) {
                one = String(last.dropLast(3)) + "y"
            } else if ["oes", "ves", "ies", "ses"].contains(where: { last.hasSuffix($0) }) && !doubleS {
                return nil // potatoes, loaves, series, buses: not told from the word alone
            } else if ["ches", "shes", "xes", "sses", "zes"].contains(where: { last.hasSuffix($0) }) {
                one = String(last.dropLast(2))
            } else {
                one = String(last.dropLast())
            }
            return UnitNames(one: join(one), many: name)
        }
        // The last word is no plural. With another word before it ("cup dry") that word may be the noun.
        if !w.isEmpty { return count > 1 ? nil : UnitNames(one: name, many: name) }
        // Printed as one ("1 cookie"): the regular many only for a thing known to be counted.
        if !countable.contains(last) { return UnitNames(one: name, many: name) }
        let many: String
        if l.count >= 2, l[l.count - 1] == "y", !"aeiou".unicodeScalars.contains(l[l.count - 2]) {
            many = String(last.dropLast()) + "ies"
        } else if ["ch", "x", "ss", "z"].contains(where: { last.hasSuffix($0) }) {
            many = last + "es"
        } else {
            many = last + "s"
        }
        return UnitNames(one: name, many: many)
    }

    // MARK: - The pieces of the page's patterns

    /// `[a-z]`: the page lowercases first, so only these are letters to it.
    static func isLetter(_ s: Unicode.Scalar) -> Bool { s.value >= 0x61 && s.value <= 0x7A }

    /// `\d`: ASCII digits only.
    static func isDigit(_ s: Unicode.Scalar) -> Bool { s.value >= 0x30 && s.value <= 0x39 }

    private static func string<C: Collection>(_ c: C) -> String where C.Element == Unicode.Scalar {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: c)
        return String(view)
    }

    private static func number<C: Collection>(_ c: C) -> Double where C.Element == Unicode.Scalar { JS.number(string(c)) }

    /// `trim()` of a piece of the text.
    private static func trimmed<C: BidirectionalCollection>(_ c: C) -> [Unicode.Scalar] where C.Element == Unicode.Scalar {
        guard let first = c.firstIndex(where: { !JS.isSpace($0) }), let last = c.lastIndex(where: { !JS.isSpace($0) }) else {
            return []
        }
        return Array(c[first...last])
    }

    /// The end of a run of 1 to `max` ASCII digits starting at `from`, when it is followed by no
    /// further digit; nil when there is no such run.
    private static func digitRun(_ c: [Unicode.Scalar], from: Int, max: Int) -> Int? {
        var i = from
        while i < c.count, isDigit(c[i]) { i += 1 }
        let length = i - from
        return length >= 1 && length <= max ? i : nil
    }

    /// `\d\s*[-–]\s*\d`: a digit, a dash, a digit, with white space between.
    private static func hasRange(_ c: [Unicode.Scalar]) -> Bool {
        for (i, ch) in c.enumerated() where ch == "-" || ch == "–" {
            var l = i - 1
            while l >= 0, JS.isSpace(c[l]) { l -= 1 }
            var r = i + 1
            while r < c.count, JS.isSpace(c[r]) { r += 1 }
            if l >= 0, r < c.count, isDigit(c[l]), isDigit(c[r]) { return true }
        }
        return false
    }

    /// The words `\b` bounds: runs of `[a-z0-9]` (the only word characters the checked text can hold).
    private static func words(_ c: [Unicode.Scalar]) -> [String] {
        var out: [String] = []
        var start: Int?
        for i in 0...c.count {
            let inWord = i < c.count && (isLetter(c[i]) || isDigit(c[i]))
            if inWord, start == nil { start = i }
            if !inWord, let s = start {
                out.append(string(c[s..<i]))
                start = nil
            }
        }
        return out
    }

    /// Each match of `(?<![\d.a-z])(\d+(?:\.\d+)?)\s*(g|gr|gm|grams?|ml|milliliters?|millilitres?)(?![a-z])`,
    /// as the ranges of its number and its unit. The number starts a run of digits with no digit, dot or
    /// letter before it; the unit is the whole run of letters after it (the lookahead allows no more).
    private static func weightsIn(_ c: [Unicode.Scalar]) -> [(amount: Range<Int>, unit: Range<Int>)] {
        var found: [(amount: Range<Int>, unit: Range<Int>)] = []
        var i = 0
        while i < c.count {
            guard isDigit(c[i]), i == 0 || !(isDigit(c[i - 1]) || c[i - 1] == "." || isLetter(c[i - 1])) else {
                i += 1
                continue
            }
            var end = i
            while end < c.count, isDigit(c[end]) { end += 1 }
            if end + 1 < c.count, c[end] == ".", isDigit(c[end + 1]) {
                end += 1
                while end < c.count, isDigit(c[end]) { end += 1 }
            }
            var unitStart = end
            while unitStart < c.count, JS.isSpace(c[unitStart]) { unitStart += 1 }
            var unitEnd = unitStart
            while unitEnd < c.count, isLetter(c[unitEnd]) { unitEnd += 1 }
            if weightUnits.contains(string(c[unitStart..<unitEnd])) {
                found.append((amount: i..<end, unit: unitStart..<unitEnd))
                i = unitEnd
            } else {
                i += 1
            }
        }
        return found
    }

    /// `/^\([^()]*\)$/`
    private static func isParenGroup(_ c: [Unicode.Scalar]) -> Bool {
        c.count >= 2 && c.first == "(" && c.last == ")" && !c.dropFirst().dropLast().contains(where: { $0 == "(" || $0 == ")" })
    }

    /// `.replace(/^(?:about|approx\.?|approximately)\s+/, "")`, with JavaScript's white space.
    private static func withoutAbout(_ c: [Unicode.Scalar]) -> [Unicode.Scalar] {
        func spacesAfter(_ word: String) -> Int? {
            let w = Array(word.unicodeScalars)
            guard c.count > w.count, Array(c[0..<w.count]) == w else { return nil }
            var i = w.count
            while i < c.count, JS.isSpace(c[i]) { i += 1 }
            return i > w.count ? i : nil
        }
        let end = spacesAfter("about") ?? spacesAfter("approx.") ?? spacesAfter("approx") ?? spacesAfter("approximately")
        return end.map { Array(c[$0...]) } ?? c
    }

    /// `/^[a-z]{2,14}(?: [a-z]{2,14})?$/`
    private static func isName(_ c: [Unicode.Scalar]) -> Bool {
        let parts = c.split(separator: " ", omittingEmptySubsequences: false)
        return (1...2).contains(parts.count) && parts.allSatisfy { (2...14).contains($0.count) && $0.allSatisfy(isLetter) }
    }

    /// `/^\d{0,3}\.\d{3,}$/`
    private static func isLongCount(_ c: [Unicode.Scalar]) -> Bool {
        guard let dot = c.firstIndex(of: ".") else { return false }
        let whole = c[..<dot]
        let fraction = c[(dot + 1)...]
        return whole.count <= 3 && whole.allSatisfy(isDigit) && fraction.count >= 3 && fraction.allSatisfy(isDigit)
    }
}
