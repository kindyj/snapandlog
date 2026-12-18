/// The number helpers of public/app.js: `round`, `round1`, `round2` and `num`.
public enum Numbers {
    /// `round(n)`: `Math.round`, so a half goes up (-2.5 to -2).
    public static func round(_ n: Double) -> Double { JS.round(n) }

    /// `round1(n)`: to one decimal place, as the page shows grams and weights.
    public static func round1(_ n: Double) -> Double { JS.round(n * 10) / 10 }

    /// `round2(n)`: to two decimal places, as the weight of the food is sent.
    public static func round2(_ n: Double) -> Double { JS.round(n * 100) / 100 }

    /// `num(v)` for a number the server sent: itself when finite and not below 0, else 0. A missing
    /// one is 0. -0 stays -0, as in JavaScript.
    public static func num(_ value: Double?) -> Double {
        guard let n = value, n.isFinite, n >= 0 else { return 0 }
        return n
    }

    /// `num(v)` for what is typed into a field: read as `Number(text)` reads it, so "" is 0 and
    /// "0x10" is 16, then held to finite and not below 0 as above.
    public static func num(_ text: String) -> Double { num(JS.number(text)) }

    /// What is typed into a number field, with its comma as the decimal point when the comma is its only
    /// separator: "12,5" is "12.5". A text with a point in it, or more than one comma, is as typed. Not in
    /// the page: the iPhone's decimal keyboard types a comma in a region that writes decimals with one, and
    /// `Number("12,5")` is not a number.
    public static func withPoint(_ text: String) -> String {
        let commas = text.utf8.filter { $0 == JS.ascii(",") }.count
        guard commas == 1, !text.contains(".") else { return text }
        return text.replacingOccurrences(of: ",", with: ".")
    }
}
