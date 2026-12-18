/// The weight of the food a person gives the AI with a photo (issue #157), from public/app.js:
/// `WEIGHT_UNITS`, `WEIGHT_MAX_G`, `weightInGrams` and `weightMismatch`. This is the one place a unit
/// is turned into grams; the server takes grams only.
public enum FoodWeight {
    /// A unit the weight can be typed in: the id the page uses, its name, and grams in one of it.
    public struct Unit: Equatable, Sendable {
        public let id: String
        public let name: String
        public let grams: Double
    }

    /// `WEIGHT_UNITS`, in the page's order, with the exact factors.
    public static let units: [Unit] = [
        Unit(id: "g", name: "grams", grams: 1),
        Unit(id: "oz", name: "ounces", grams: 28.349523125),
        Unit(id: "lb", name: "pounds", grams: 453.59237),
    ]

    /// `WEIGHT_MAX_G`: the most the server takes.
    public static let maxGrams: Double = 20000

    /// What `weightInGrams` says when the text is not a plain number.
    public static let notANumber =
        "The weight must be a plain number like 350 or 12.5. Leave it empty if you did not weigh it."
    /// What `weightInGrams` says when the number is 0, too large, or in a unit it does not know.
    public static let outOfRange =
        "The weight of the food must be more than 0 and at most 20,000 grams (about 705 oz or 44 lb). Leave it empty if you did not weigh it."

    /// What the weight field holds: `{ grams }` or `{ error }` in the page.
    public enum Reading: Equatable, Sendable {
        case grams(Double)
        case error(String)
    }

    /// `weightInGrams(value, unit)`: nil when the field is empty (white space only counts as empty),
    /// else the grams to two places, or why not. A plain number is ASCII digits with at most one
    /// point or comma for the decimals: no sign, exponent or hex.
    public static func weightInGrams(_ value: String?, unit: String?) -> Reading? {
        let text = JS.trim(value ?? "")
        if text.isEmpty { return nil }
        guard isPlainNumber(Array(text.utf8)) else { return .error(notANumber) }
        let factor = units.first(where: { $0.id == unit })?.grams
        // `text.replace(",", ".")`: the first comma, the only one a plain number can have.
        let number = JS.number(replacingFirstComma(text))
        guard let factor else { return .error(outOfRange) }
        let grams = Numbers.round2(number * factor)
        // The same test as the server's, after the same rounding to two places.
        guard grams.isFinite, grams > 0, grams <= maxGrams else { return .error(outOfRange) }
        return .grams(grams)
    }

    /// `weightMismatch(weightG, items)`: a line saying so when the foods' weights add up to more than a
    /// tenth away from the weight given; "" when near, when no weight was given, or when any food has
    /// no weight (a sum over some of them would be wrong).
    public static func weightMismatch<Food: FoodNumbers>(_ weightG: Double?, _ items: [Food]) -> String {
        if items.isEmpty || !items.allSatisfy({ Numbers.num($0.grams) > 0 }) { return "" }
        let sum = items.reduce(0) { $0 + Numbers.num($1.grams) }
        guard let weight = weightG, weight > 0, !(abs(sum - weight) <= weight * 0.1) else { return "" }
        return "You gave \(JS.string(Numbers.round1(weight))) g, and the foods below add up to \(JS.string(Numbers.round1(sum))) g. The AI's numbers are as it gave them; change the weights if they are off."
    }

    /// The page's test `/^(\d+[.,]?\d*|[.,]\d+)$/`, where `\d` is ASCII 0 to 9 only.
    static func isPlainNumber(_ b: [UInt8]) -> Bool {
        func digits(from start: Int) -> Int {
            var i = start
            while i < b.count, JS.isDigit(b[i]) { i += 1 }
            return i
        }
        func isSeparator(_ c: UInt8) -> Bool { c == JS.ascii(".") || c == JS.ascii(",") }
        let lead = digits(from: 0)
        if lead > 0 {
            var i = lead
            if i < b.count, isSeparator(b[i]) { i += 1 }
            return digits(from: i) == b.count
        }
        guard let first = b.first, isSeparator(first) else { return false }
        let end = digits(from: 1)
        return end > 1 && end == b.count
    }

    private static func replacingFirstComma(_ text: String) -> String {
        guard let comma = text.firstIndex(of: ",") else { return text }
        var replaced = text
        replaced.replaceSubrange(comma...comma, with: ".")
        return replaced
    }
}
