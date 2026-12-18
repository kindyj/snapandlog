/// The "How much you ate" screen of a packaged food, from public/app.js (issues #212, #213 and #215):
/// what one serving is (`productServing`), the units an amount can be counted in (servings, the
/// label's own unit, grams or millilitres, ounces), turning the amount into grams and into calories
/// and macros, where the screen starts, and the portion text saved with the meal. The readers of
/// the printed serving are in ServingText.swift. docs/barcodes-and-food-data.md says what the
/// screen does and why.
public enum Serving {
    /// `ML_PER_FLOZ`: millilitres in a US fluid ounce, as the page has it.
    public static let mlPerFlOz: Double = 29.5735
    /// `G_PER_OZ`: grams in an ounce, as the page has it. (The photo's weight field uses the exact
    /// 28.349523125 instead: `FoodWeight.units`.)
    public static let gPerOz: Double = 28.3495

    /// The label's own measure: `{ one, many, g }`, the weight (or millilitres) of one.
    public struct LabelUnit: Equatable, Sendable {
        public var one: String
        public var many: String
        public var g: Double

        public init(one: String, many: String, g: Double) {
            self.one = one
            self.many = many
            self.g = g
        }
    }

    /// What `productServing` says one serving is: `{ grams, derived, unit, guess }`.
    public struct Size: Equatable, Sendable {
        public var grams: Double
        /// Read from the printed text, not the record's own `serving_g`.
        public var derived: Bool
        public var unit: LabelUnit?
        /// The AI's guess for this person (issue #213), not what is printed.
        public var guess: Bool

        public init(grams: Double, derived: Bool, unit: LabelUnit?, guess: Bool = false) {
            self.grams = grams
            self.derived = derived
            self.unit = unit
            self.guess = guess
        }
    }

    /// The unit the amount is counted in: the value of the page's "Counted in" list.
    public enum Mode: String, CaseIterable, Sendable {
        case servings
        /// The label's own measure ("cookies").
        case unit
        /// Grams, or millilitres for a product in ml.
        case grams
        /// Ounces, or fluid ounces for a product in ml.
        case oz
    }

    /// The amount screen's state: `{ mode, amount, exact, note }` in the page.
    public struct Amount: Equatable, Sendable {
        public var mode: Mode
        /// The field's text, as typed.
        public var amount: String
        /// The grams behind the amount once it was converted from another unit, so switching there and
        /// back gives the same number (`switchUnit`). Nil when the amount was typed.
        public var exact: Double?
        /// The line that says a serving change moved the grams; "" for none.
        public var note: String

        public init(mode: Mode, amount: String, exact: Double? = nil, note: String = "") {
            self.mode = mode
            self.amount = amount
            self.exact = exact
            self.note = note
        }
    }

    /// One entry of the "Counted in" list.
    public struct Choice: Equatable, Sendable {
        public var value: Mode
        public var label: String

        public init(value: Mode, label: String) {
            self.value = value
            self.label = label
        }
    }

    /// What the amount holds: `eaten()` in the page's `viewProduct`.
    public struct Eaten: Equatable, Sendable {
        /// The amount as a number, in the screen's unit.
        public var n: Double
        /// To a tenth.
        public var grams: Double
        public var calories: Double
        public var proteinG: Double
        public var carbsG: Double
        public var fatG: Double

        public init(n: Double, grams: Double, calories: Double, proteinG: Double, carbsG: Double, fatG: Double) {
            self.n = n
            self.grams = grams
            self.calories = calories
            self.proteinG = proteinG
            self.carbsG = carbsG
            self.fatG = fatG
        }
    }

    /// The meal item the screen adds to the day (`POST /api/meals`, `source: "manual"`), as the page's
    /// "Add it" builds it.
    public struct Item: Equatable, Sendable {
        public var name: String
        /// "2 cookies (22.7 g)", "1 serving (34 g)", "4 oz (113.4 g)".
        public var portion: String
        /// Nil for a product in millilitres: millilitres have no weight.
        public var grams: Double?
        public var calories: Double
        public var proteinG: Double
        public var carbsG: Double
        public var fatG: Double

        public init(name: String, portion: String, grams: Double?, calories: Double, proteinG: Double, carbsG: Double, fatG: Double) {
            self.name = name
            self.portion = portion
            self.grams = grams
            self.calories = calories
            self.proteinG = proteinG
            self.carbsG = carbsG
            self.fatG = fatG
        }
    }

    /// `p.unit === "ml" ? "ml" : "g"`: any unit but "ml" is grams.
    static func unitWord(_ p: Product) -> String { p.unit == "ml" ? "ml" : "g" }

    /// `productServing(p)`: what one serving is, or nil when none can be known. The record's own
    /// `serving_g` comes first and is never changed; else the weight read from its printed text, in the
    /// product's own unit (`derived`); else, for this person, the AI's guess (`guess`).
    public static func productServing(_ p: Product) -> Size? {
        let known = productServingKnown(p)
        guard known == nil, let guess = p.servingGuess else { return known }
        var guessed = p
        guessed.servingG = guess.servingG
        guessed.servingText = guess.servingText
        guard var size = productServingKnown(guessed) else { return nil }
        size.derived = false
        size.guess = true
        return size
    }

    /// `productServingKnown(p)`: the serving from the record and its text alone.
    static func productServingKnown(_ p: Product) -> Size? {
        let read = readServingText(p.servingText)
        let usable = read != nil && read?.unit == unitWord(p)
        var grams: Double?
        var derived = false
        if let g = p.servingG, g > 0 {
            grams = g
        } else if usable, let read {
            grams = read.grams
            derived = true
        }
        // `if (!grams)`: a serving of 0 is none too.
        guard let grams, grams != 0 else { return nil }
        var unit: LabelUnit?
        if usable, let read, let name = read.name, let count = read.count, count != 0,
           abs(read.grams - grams) <= max(0.5, grams * 0.02) {
            unit = servingUnitNames(name, count).map { LabelUnit(one: $0.one, many: $0.many, g: grams / count) }
        } else if read == nil && !derived {
            // "3 cookies" with no weight beside a serving_g: one cookie is a third of the serving.
            if let counted = readCountText(p.servingText), let names = servingUnitNames(counted.name, counted.count) {
                unit = LabelUnit(one: names.one, many: names.many, g: grams / counted.count)
            }
        }
        return Size(grams: grams, derived: derived, unit: unit)
    }

    /// `productStart(p)`: one serving when one can be known, else nothing typed, never 100 g.
    public static func productStart(_ p: Product) -> Amount {
        productServing(p) != nil ? Amount(mode: .servings, amount: "1") : Amount(mode: .grams, amount: "")
    }

    /// `gramsPer(p, mode)`: grams (or ml) in one of the unit; 0 for servings or the label's unit when
    /// there is none.
    public static func gramsPer(_ p: Product, _ mode: Mode) -> Double {
        let sv = productServing(p)
        switch mode {
        case .servings: return sv?.grams ?? 0
        case .unit: return sv?.unit?.g ?? 0
        case .oz: return p.unit == "ml" ? mlPerFlOz : gPerOz
        case .grams: return 1
        }
    }

    /// `amountText(grams, per)`: the amount in a unit of `per` grams, with as few decimals (up to 4) as
    /// make the shown amount times `per` within 0.05 g of the grams. 100 g in servings of 34 g is "2.94".
    public static func amountText(_ grams: Double, _ per: Double) -> String {
        for d in 0...4 {
            let v = JS.number(JS.toFixed(grams / per, d))
            if abs(v * per - grams) < 0.05 { return JS.string(v) }
        }
        return JS.string(JS.number(JS.toFixed(grams / per, 4)))
    }

    /// `amountGrams(p, s)`: the exact grams kept from before a unit change, else what was typed times the unit.
    public static func amountGrams(_ p: Product, _ s: Amount) -> Double {
        if let exact = s.exact, exact > 0 { return exact }
        return Numbers.num(s.amount) * gramsPer(p, s.mode)
    }

    /// `switchUnit(p, s, mode)`: the state after the unit changes. The exact grams stay behind the field,
    /// so switching to another unit and back gives the same number; an empty field stays empty. The
    /// note is "", as both of the page's callers set it.
    public static func switchUnit(_ p: Product, _ s: Amount, to mode: Mode) -> Amount {
        let g = amountGrams(p, s)
        let exact: Double? = g > 0 ? g : nil
        let per = gramsPer(p, mode)
        let amount = if let exact, per > 0 { amountText(exact, per) } else { s.amount }
        return Amount(mode: mode, amount: amount, exact: exact, note: "")
    }

    /// `typeAmount(s, value)`: typing makes the number typed the amount again, with no exact grams
    /// behind it, and takes the note away. (The page also takes the note's line off the screen there.)
    public static func typeAmount(_ s: Amount, _ value: String) -> Amount {
        Amount(mode: s.mode, amount: value, exact: nil, note: "")
    }

    /// `lineNumber(n)`: a number for a line of text, to two decimals with no trailing zeros.
    public static func lineNumber(_ n: Double) -> String { JS.string(JS.number(JS.toFixed(n, 2))) }

    /// `unitChoices(p)`: the "Counted in" list. Only short words, so a phone never clips them: the
    /// label's own name is cut at 16 characters with an ellipsis.
    public static func unitChoices(_ p: Product) -> [Choice] {
        let sv = productServing(p)
        var choices: [Choice] = []
        if sv != nil { choices.append(Choice(value: .servings, label: "Servings")) }
        if let many = sv?.unit?.many, !many.isEmpty {
            let named = capitalisedFirst(many)
            let units = Array(named.utf16)
            let label = units.count > 16 ? String(decoding: units[..<15], as: UTF16.self) + "…" : named
            choices.append(Choice(value: .unit, label: label))
        }
        choices.append(Choice(value: .grams, label: p.unit == "ml" ? "Millilitres" : "Grams"))
        choices.append(Choice(value: .oz, label: p.unit == "ml" ? "Fluid ounces" : "Ounces"))
        return choices
    }

    /// `unitNote(p, mode)`: what one of the unit weighs, as a line: "1 serving is 28 g". "" for grams.
    public static func unitNote(_ p: Product, _ mode: Mode) -> String {
        let w = unitWord(p)
        let sv = productServing(p)
        if mode == .servings, let sv { return "1 serving is \(lineNumber(sv.grams)) \(w)" }
        if mode == .unit, let unit = sv?.unit { return "1 \(unit.one) is \(JS.string(Numbers.round1(unit.g))) \(w)" }
        if mode == .oz { return "1 \(p.unit == "ml" ? "fl oz" : "oz") is \(JS.string(Numbers.round1(gramsPer(p, .oz)))) \(w)" }
        return ""
    }

    /// `afterServingChange(before, product, s)`: the state after the product's serving changed with an
    /// amount entered. Grams and ounces typed stay as typed; servings or the label's unit typed stay as
    /// a count, so the grams follow the new serving and `note` says so; an amount converted from grams
    /// keeps those grams; where the unit no longer exists the grams are kept. With nothing entered the
    /// screen starts where a new scan does.
    public static func afterServingChange(before: Product, product: Product, _ s: Amount) -> Amount {
        let now = productServing(product)
        if !(Numbers.num(s.amount) > 0) { return productStart(product) }
        func have(_ mode: Mode) -> Bool {
            switch mode {
            case .grams, .oz: return true
            case .servings: return now != nil
            case .unit: return now?.unit != nil
            }
        }
        let w = unitWord(product)
        if s.exact == nil && have(s.mode) {
            let was = amountGrams(before, s)
            let isNow = amountGrams(product, s)
            let counted = s.mode == .servings || s.mode == .unit
            if !counted || abs(isNow - was) < 0.05 { return Amount(mode: s.mode, amount: s.amount, exact: nil, note: "") }
            let n = Numbers.num(s.amount)
            // `have` holds, so a count of the label's unit has `now.unit`.
            let (thing, things) = s.mode == .servings ? ("serving", "servings") : (now?.unit?.one ?? "", now?.unit?.many ?? "")
            let per = gramsPer(product, s.mode)
            let first = s.mode == .servings
                ? "The serving is now \(lineNumber(per)) \(w)"
                : "The \(thing) is now \(JS.string(Numbers.round1(per))) \(w)"
            let note = "\(first), so \(s.amount) \(n == 1 ? thing : things) is \(JS.string(Numbers.round1(isNow))) \(w)."
            return Amount(mode: s.mode, amount: s.amount, exact: nil, note: note)
        }
        let grams = amountGrams(before, s)
        let mode: Mode = have(s.mode) ? s.mode : now != nil ? .servings : .grams
        var kept = s
        kept.exact = grams
        return switchUnit(product, kept, to: mode)
    }

    /// `productPortion(p, mode, n, grams)`: what was entered, as the meal's portion text: "2 cookies
    /// (22.7 g)", "1 serving (34 g)", "4 oz (113.4 g)", "40 g". The amount is written to 4 decimals at
    /// most; "serving" for one is chosen by the amount itself, so 0.99999 is "1 servings".
    public static func productPortion(_ p: Product, _ mode: Mode, _ n: Double, _ grams: Double) -> String {
        let w = unitWord(p)
        let sv = productServing(p)
        let shown = JS.string(JS.number(JS.toFixed(n, 4)))
        let g = JS.string(grams)
        if mode == .servings { return "\(shown) \(n == 1 ? "serving" : "servings") (\(g) \(w))" }
        if mode == .unit, let unit = sv?.unit { return "\(shown) \(n == 1 ? unit.one : unit.many) (\(g) \(w))" }
        if mode == .oz { return "\(shown) \(p.unit == "ml" ? "fl oz" : "oz") (\(g) \(w))" }
        return "\(g) \(w)"
    }

    /// `eaten()` in `viewProduct`: the amount's grams and what they hold, or nil while there is no
    /// amount. Calories are whole; grams and macros are to a tenth.
    public static func eaten(_ p: Product, _ s: Amount) -> Eaten? {
        let n = Numbers.num(s.amount)
        let grams = amountGrams(p, s)
        if !(grams > 0) { return nil }
        let share = grams / 100
        return Eaten(
            n: n, grams: Numbers.round1(grams), calories: Numbers.round(p.kcal100g * share),
            proteinG: Numbers.round1(p.protein100g * share), carbsG: Numbers.round1(p.carbs100g * share),
            fatG: Numbers.round1(p.fat100g * share)
        )
    }

    /// The meal item "Add it" sends for the amount, or nil while there is no amount.
    public static func item(_ p: Product, _ s: Amount) -> Item? {
        guard let e = eaten(p, s) else { return nil }
        return Item(
            name: ProductInfo.productName(p), portion: productPortion(p, s.mode, e.n, e.grams),
            grams: p.unit == "ml" ? nil : e.grams, calories: e.calories, proteinG: e.proteinG, carbsG: e.carbsG, fatG: e.fatG
        )
    }

    /// The line under the calories: "22.7 g. Protein 1.1 g, carbs 15.9 g, fat 4.5 g."
    public static func eatenLine(_ p: Product, _ e: Eaten) -> String {
        "\(JS.string(e.grams)) \(unitWord(p)). Protein \(JS.string(e.proteinG)) g, carbs \(JS.string(e.carbsG)) g, fat \(JS.string(e.fatG)) g."
    }

    /// `askServingGuess`'s test: whether to ask the AI for a serving (issue #213). Only a food
    /// database's own product with a barcode that is no store's own number, that the person has no row
    /// of, that has not been asked about, and that has no serving at all.
    public static func asksForGuess(_ p: Product) -> Bool {
        let barcode = p.barcode ?? ""
        let store = p.storeBarcode ?? ""
        return !(barcode.isEmpty || !store.isEmpty || p.mine || !(p.source == "off" || p.source == "usda") || p.guessAsked
            || productServing(p) != nil)
    }

    /// What the screen holds once the guess is answered with `answer` (the route's product): the
    /// product marked as asked with the guess, or none, and an amount still empty in grams started at one
    /// serving of the guess. The page does this only while the same product's screen is still open.
    public static func afterGuess(_ p: Product, _ s: Amount, answer: Product) -> (product: Product, amount: Amount) {
        var product = p
        product.guessAsked = true
        product.servingGuess = answer.servingGuess
        guard product.servingGuess != nil && s.mode == .grams && s.amount.isEmpty else { return (product, s) }
        // `Object.assign(s, productStart(...))`: the note, which productStart has none of, stays.
        var amount = productStart(product)
        amount.note = s.note
        return (product, amount)
    }

    /// Where the label screen's Back goes: `labelBackView(l)`.
    public enum LabelBack: Equatable, Sendable {
        /// The product's amount screen it was opened from.
        case product
        /// Where the scan began.
        case from
    }

    /// `labelBackView(l)`: to the product the label screen was opened from, else where the scan began.
    public static func labelBackView(openedFromProduct: Bool) -> LabelBack { openedFromProduct ? .product : .from }

    /// `${s[0].toUpperCase()}${s.slice(1)}`: the first UTF-16 unit in capitals.
    private static func capitalisedFirst(_ s: String) -> String {
        guard let first = s.unicodeScalars.first else { return s }
        return String(first).uppercased() + String(s.unicodeScalars.dropFirst())
    }
}
