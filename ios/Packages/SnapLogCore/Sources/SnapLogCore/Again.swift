/// Logging a past meal again (#31, C1): "Again" on the Log screen, and "Log this again in a different
/// amount" in the meal editor, from public/app.js. The list of past meals and its search (`viewAgainList`),
/// the amount screen (`viewAgainAmount`), and the arithmetic under both: `itemGrams`, `pickAgain` and
/// `scaledItems`, ported exactly. Tested on Linux in AgainTests.swift, with test/log-again.test.js's rows
/// and the server's own answers (AgainAnswers.swift), and in AgainDigestTests.swift, where the page's own
/// code, run by Scripts/again-digests.mjs over the same seeded inputs, pins the digests.
public enum Again {
    // MARK: The words

    /// The list's title (the page's h1).
    public static let listTitle = "Log a meal again"
    public static let listIntro = "Pick a meal you saved before. You can change how much of it you had."
    /// The search's label and placeholder, shown with more than five meals or when there are more.
    public static let findLabel = "Find a meal"
    public static let findPrompt = "e.g. chicken"
    /// The amount screen's title.
    public static let amountTitle = "Log it again"
    /// The link under "Add it to today", which opens the editor on the foods first.
    public static let changeFirst = "Change the foods first"
    /// The button in the editor of a saved meal.
    public static let logThisAgain = "Log this again in a different amount"
    /// The Log screen's button and what VoiceOver says of it (the page's `aria-label`).
    public static let againButton = "Again"
    public static let againLabel = "Again: log a past meal again"
    /// GET: the latest meals.
    public static let recentPath = "/api/meals/recent"

    // MARK: itemGrams

    /// `itemGrams(it)`: what a food weighed, or nil when that is not known. The weight saved with it when
    /// there is one above 0; otherwise one read from its portion, for meals saved before weights were
    /// kept: a portion that opens with a weight ("130 g (about 4.5 oz)"), the weight of the whole in
    /// brackets ("1 cup (240 g)"), or a count of things of one weight ("2 cookies (about 45 g each)"),
    /// and nothing less plain, since a wrong weight would scale the calories. Each pattern is the page's
    /// (`Pattern`), matched as JavaScript matches it (`JSRegExp`).
    public static func itemGrams(_ food: AgainFood) -> Double? {
        if Numbers.num(food.grams) > 0 { return Numbers.num(food.grams) }
        let portion = Array(JS.trim(food.portion).utf16)
        if let m = Pattern.leadingWeight.exec(portion), !Pattern.weightOfEach.test(portion) {
            let grams = JS.number(m[1] ?? "")
            return grams > 0 ? grams : nil
        }
        let found = Pattern.weightInBrackets.matchAll(portion)
        if found.count != 1 || Pattern.twoThings.test(portion) { return nil }
        let grams = JS.number(found[0][1] ?? "")
        let each = found[0][2] != nil
        let lead = Pattern.lead.exec(portion)
        // `lead ? Number(lead[1]) : null`
        let count = lead.map { JS.number($0[1] ?? "") }
        if count == 0 || Pattern.signed.test(portion) { return nil }
        let total: Double?
        if each {
            // A plain count and then a food, not a unit of measure.
            guard let count, count > 0, let word = lead?[2], !Pattern.unit.test(Array(word.utf16)) else { return nil }
            total = Numbers.round1(count * grams)
        } else {
            // `count > 1 ? null : Number(grams)`, with no count read as not above 1.
            total = (count ?? 0) > 1 ? nil : grams
        }
        guard let total, total > 0, total <= 5000 else { return nil }
        return total
    }

    /// The page's patterns in `itemGrams`, each under its source. All but `signed` have the `i` flag.
    enum Pattern {
        typealias N = JSRegExp.Node

        /// `(?:about\s+|~)?`
        private static let about: N = .optional(.alt([.seq([.text("about"), .many(.space, atLeast: 1)]), .text("~")]))
        /// `\d+(?:\.\d+)?`
        private static let number: N = .seq([.many(.digit, atLeast: 1), .optional(.seq([.text("."), .many(.digit, atLeast: 1)]))])
        /// `g(?:rams?)?`
        private static let gram: N = .seq([.text("g"), .optional(.seq([.text("ram"), .optional(.text("s"))]))])

        /// `/^(?:about\s+)?(\d+(?:\.\d+)?)\s*g(?:rams?)?\b/i`
        static let leadingWeight = JSRegExp(
            .start, .optional(.seq([.text("about"), .many(.space, atLeast: 1)])), .capture(1, number), .many(.space, atLeast: 0), gram,
            .boundary
        )
        /// `/\((?:about\s+|~)?\d+(?:\.\d+)?\s*g(?:rams?)?\s+each\)/i`
        static let weightOfEach = JSRegExp(
            .text("("), about, number, .many(.space, atLeast: 0), gram, .many(.space, atLeast: 1), .text("each"), .text(")")
        )
        /// `/\((?:about\s+|~)?(\d+(?:\.\d+)?)\s*g(?:rams?)?(\s+each)?\)/gi`
        static let weightInBrackets = JSRegExp(
            .text("("), about, .capture(1, number), .many(.space, atLeast: 0), gram,
            .optional(.capture(2, .seq([.many(.space, atLeast: 1), .text("each")]))), .text(")")
        )
        /// `/\band\b|[&+,;]|\d\s+\d/i`
        static let twoThings = JSRegExp(
            .alt([
                .seq([.boundary, .text("and"), .boundary]),
                .one(.these("&+,;")),
                .seq([.one(.digit), .many(.space, atLeast: 1), .one(.digit)]),
            ])
        )
        /// `/^(\d+(?:\.\d+)?)(?:\s+([a-z]+))?/i`
        static let lead = JSRegExp(
            .start, .capture(1, number), .optional(.seq([.many(.space, atLeast: 1), .capture(2, .many(.letter, atLeast: 1))]))
        )
        /// `/^[-+]/`
        static let signed = JSRegExp(.start, .one(.these("-+")))
        /// `/^(?:oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|l|litres?|liters?|cups?|tbsp|tsp|tablespoons?|teaspoons?|fl|pints?|quarts?|gallons?|in|inch|inches|cm|mm|ft|feet|foot|m|yd|yards?|metres?|meters?|miles?|x)$/i`
        static let unit: JSRegExp = {
            func s(_ word: String) -> N { .seq([.text(word), .optional(.text("s"))]) }
            let words: [N] = [
                .text("oz"), s("ounce"), s("lb"), s("pound"), .text("g"), s("gram"), .text("kg"), .text("ml"), .text("l"), s("litre"),
                s("liter"), s("cup"), .text("tbsp"), .text("tsp"), s("tablespoon"), s("teaspoon"), .text("fl"), s("pint"), s("quart"),
                s("gallon"), .text("in"), .text("inch"), .text("inches"), .text("cm"), .text("mm"), .text("ft"), .text("feet"),
                .text("foot"), .text("m"), .text("yd"), s("yard"), s("metre"), s("meter"), s("mile"), .text("x"),
            ]
            return JSRegExp(.start, .alt(words), .end)
        }()
    }

    // MARK: Text

    /// `text.slice(0, n)`: the first `n` UTF-16 code units. A cut through the middle of a character
    /// written with two (an emoji) leaves half of it in JavaScript, which a Swift string cannot hold: it
    /// is U+FFFD here, as `toWellFormed()` writes it.
    static func slice(_ text: String, _ n: Int) -> String {
        let units = text.utf16
        guard units.count > n else { return text }
        return String(decoding: units.prefix(n), as: UTF16.self)
    }
}

/// One food of the meal being logged again: as saved (`MealItem`), or as typed in the editor, whose
/// "Log this again in a different amount" starts from what the editor holds. The numbers the server
/// sends are never missing; one missing is taken as 0 when it is scaled, as JavaScript's `null * f` is.
public struct AgainFood: Hashable, Sendable, FoodNumbers {
    public let name: String
    public let portion: String
    public let grams: Double?
    public let calories: Double?
    public let proteinG: Double?
    public let carbsG: Double?
    public let fatG: Double?

    public init(name: String, portion: String, grams: Double?, calories: Double?, proteinG: Double?, carbsG: Double?, fatG: Double?) {
        self.name = name
        self.portion = portion
        self.grams = grams
        self.calories = calories
        self.proteinG = proteinG
        self.carbsG = carbsG
        self.fatG = fatG
    }

    /// A saved food, as GET /api/meals/recent lists it.
    public init(_ item: MealItem) {
        self.init(
            name: item.name, portion: item.portion, grams: item.grams, calories: item.calories, proteinG: item.proteinG,
            carbsG: item.carbsG, fatG: item.fatG
        )
    }

    /// A food as the editor holds it: its name and portion as typed, and each number read as the editor
    /// reads it (`MealDraft.number`, so a lone comma is the decimal point). The page's editor keeps the
    /// weight as typed and the four numbers through `num`, so these are the numbers the page would scale.
    public init(typed item: MealDraft.Item) {
        let amounts = item.numbers
        self.init(
            name: item.name, portion: item.portion, grams: amounts.grams, calories: amounts.calories, proteinG: amounts.proteinG,
            carbsG: amounts.carbsG, fatG: amounts.fatG
        )
    }
}

/// The meal picked to log again (`pickAgain`): its id, title and foods, its photo's tag, and `total`, what
/// it weighed when every food in it has a weight (`Again.itemGrams`), which the amount screen then asks
/// for in grams; otherwise it asks for a share of last time.
public struct AgainPick: Hashable, Sendable {
    public let id: Int
    public let title: String
    public let foods: [AgainFood]
    /// The photo's tag (`thumb_v`); nil or empty when the meal has none.
    public let thumbV: String?
    /// `total`: the foods' weights added up and rounded, or nil when one has none (or they come to 0).
    public let total: Double?

    public init(id: Int, title: String, foods: [AgainFood], thumbV: String?) {
        self.id = id
        self.title = title
        self.foods = foods
        self.thumbV = thumbV
        // `grams.every(Boolean) ? round(grams.reduce((a, b) => a + b, 0)) || null : null`
        let grams = foods.map(Again.itemGrams)
        if grams.allSatisfy({ $0 != nil }) {
            let rounded = Numbers.round(grams.reduce(0) { $0 + ($1 ?? 0) })
            total = rounded == 0 || rounded.isNaN ? nil : rounded
        } else {
            total = nil
        }
    }

    /// A meal picked from the list.
    public init(_ meal: Meal) {
        self.init(id: meal.id, title: meal.title, foods: meal.items.map(AgainFood.init), thumbV: meal.thumbV)
    }

    /// "Log this again in a different amount" in the editor of a saved meal: the foods with a name, as the
    /// editor holds them, the title typed (trimmed) or else the first such food's name, and the saved
    /// photo's tag, which is the photo logging it again copies. Nil for a meal not saved, and for one with
    /// no food named, where the page's button does nothing.
    public init?(editing draft: MealDraft) {
        guard let id = draft.id else { return nil }
        let named = draft.items.filter { !JS.trim($0.name).isEmpty }
        guard let first = named.first else { return nil }
        let title = JS.trim(draft.title)
        self.init(id: id, title: title.isEmpty ? first.name : title, foods: named.map(AgainFood.init(typed:)), thumbV: draft.thumbV)
    }

    /// What the field starts at: `String(total ?? 1)`, the weight last time, or 1 (the same amount).
    public var startAmount: String { JS.string(total ?? 1) }

    /// `thumb_from`: this meal's id when it has a photo, which the server copies to the new meal; nil when
    /// it has none.
    public var thumbFrom: Int? {
        guard let thumbV, !thumbV.isEmpty else { return nil }
        return id
    }

    /// `scaledItems(p)`: the foods at the amount typed, or nil until it is a number above 0. With a total
    /// weight the amount is the new weight in grams; without, a share of last time (1 the same, 0.5 half).
    /// The amount is read as the app reads every number typed (`MealDraft.number`): a lone comma is the
    /// decimal point.
    ///
    /// Each food's weight is scaled and kept to a tenth of a gram, not below 0.1, so the foods still add
    /// up to the weight typed; its portion becomes that weight ("85 g"), or for a food with no weight the
    /// share ("0.5 × 1 cup", "2 × the amount last time"); at the same amount the portion is kept as it
    /// was. Calories are rounded to whole ones and the macros to tenths, of the numbers last time.
    public func scaled(_ amount: String) -> [AgainFood]? {
        let n = MealDraft.number(amount)
        let f = total.map { n / $0 } ?? n
        guard f > 0 else { return nil }
        return foods.map { food in
            let was = Again.itemGrams(food)
            let grams = was.map { max(0.1, Numbers.round1($0 * f)) }
            let portion: String
            if f == 1 {
                portion = food.portion
            } else if let grams {
                // `${round(grams) || grams} g`
                let whole = Numbers.round(grams)
                portion = "\(JS.string(whole == 0 ? grams : whole)) g"
            } else {
                portion = "\(JS.string(Numbers.round2(f))) × \(food.portion.isEmpty ? "the amount last time" : food.portion)"
            }
            return AgainFood(
                name: food.name, portion: Again.slice(portion, 120), grams: grams,
                calories: Numbers.round((food.calories ?? 0) * f), proteinG: Numbers.round1((food.proteinG ?? 0) * f),
                carbsG: Numbers.round1((food.carbsG ?? 0) * f), fatG: Numbers.round1((food.fatG ?? 0) * f)
            )
        }
    }

    // MARK: The amount screen

    /// The line under the title: what it weighed and came to last time, or that not every food has a
    /// weight. `whole` writes a number as the phone does (`toLocaleString`), after rounding it half up.
    public func lastTime(_ whole: (Double) -> String) -> String {
        let lastTime = "\(whole(Nutrients.totals(foods).calories)) kcal"
        if let total {
            return "Last time it weighed \(whole(total)) g and came to \(lastTime)."
        }
        return "Last time it came to \(lastTime). Not every food in it has a weight saved, so say how much you had compared with then."
    }

    /// The field's label.
    public var amountLabel: String {
        total != nil ? "What it weighs this time, in grams" : "How much this time (1 is the same amount, 0.5 is half, 2 is double)"
    }

    /// Said where the calories would be, with no amount, unless a button has just said why under the field.
    public var enterAmount: String {
        total != nil ? "Enter the weight in grams." : "Enter how much you had."
    }

    /// What "Add it to today" and "Change the foods first" say under the field when `scaled` is nil: what
    /// to type into an empty one, else what is wrong with what it holds. A weight in grams when every food
    /// has one, else a share of last time.
    public func words(held amount: String) -> String {
        if JS.trim(amount).isEmpty { return total != nil ? MissingField.weightNow : MissingField.amountHad }
        return total != nil ? "The weight must be a number above 0." : ProductAmount.notAnAmount
    }

    /// The line under the calories: "Protein 30.5 g, carbs 12 g, fat 4.1 g.", of the foods at the amount.
    public static func detail(_ foods: [AgainFood]) -> String {
        let t = Nutrients.totals(foods)
        return "Protein \(JS.string(Numbers.round1(t.proteinG))) g, carbs \(JS.string(Numbers.round1(t.carbsG))) g, fat \(JS.string(Numbers.round1(t.fatG))) g."
    }

    /// The meal Add saves (POST /api/meals): the foods at the amount, the meal's title, no note, the photo
    /// copied from this meal when it has one (`thumb_from`, and no `thumb`), `source: "manual"`, on `day`
    /// in `slot`.
    public func body(_ foods: [AgainFood], day: String, slot: String) -> MealBody {
        MealBody(
            day: day, source: .manual, note: "", items: foods.map(Self.item), slot: slot, title: title, thumb: .keep,
            thumbFrom: thumbFrom
        )
    }

    /// "Change the foods first": a new meal in the editor, the foods at the amount, with this meal's
    /// photo shown and copied on save, as the page's draft has `image: thumbUrl(meal)`, no `thumb` and
    /// `thumb_from`.
    public func draft(_ foods: [AgainFood], day: String, slot: String?) -> MealDraft {
        let items = foods.map { food in
            MealDraft.Item(
                name: food.name, portion: food.portion, grams: food.grams.map(JS.string) ?? "",
                calories: JS.string(food.calories ?? 0), protein: JS.string(food.proteinG ?? 0), carbs: JS.string(food.carbsG ?? 0),
                fat: JS.string(food.fatG ?? 0)
            )
        }
        return MealDraft(
            id: nil, day: day, source: .manual, title: title, note: "", slot: slot, items: items, photo: .keep, thumbV: thumbV,
            thumbFrom: thumbFrom
        )
    }

    private static func item(_ food: AgainFood) -> MealBody.Item {
        MealBody.Item(
            name: food.name, portion: food.portion, grams: food.grams, calories: food.calories ?? 0, proteinG: food.proteinG ?? 0,
            carbsG: food.carbsG ?? 0, fatG: food.fatG ?? 0
        )
    }
}

/// The list of past meals and its search (`viewAgainList`): the meals GET /api/meals/recent gave, narrowed
/// by the words typed. When the list stopped at its limit (`more`), what is typed is asked of the server
/// too, 300 ms after the last keystroke, which looks through every meal; its answer is used only while the
/// search still holds what was asked.
public struct AgainList: Equatable, Sendable {
    public private(set) var meals: [Meal]
    public private(set) var more: Bool
    /// The server's answer to a search, and the text it was for.
    public private(set) var found: Found?
    /// The search as typed.
    public private(set) var q: String
    /// The text whose search failed, until the next keystroke.
    public private(set) var failed: String?

    public struct Found: Equatable, Sendable {
        public let q: String
        public let meals: [Meal]

        public init(q: String, meals: [Meal]) {
            self.q = q
            self.meals = meals
        }
    }

    public init(meals: [Meal], more: Bool, found: Found? = nil, q: String = "", failed: String? = nil) {
        self.meals = meals
        self.more = more
        self.found = found
        self.q = q
        self.failed = failed
    }

    /// The list as it opens (`openAgainList`).
    public init(_ answer: RecentMeals) {
        self.init(meals: answer.meals, more: answer.more)
    }

    /// The search shows with more than five meals, or when there are more than the list holds.
    public var offersSearch: Bool { meals.count > 5 || more }

    /// The search field's `maxlength="100"`, counted in UTF-16 code units, as the server bounds `q`.
    public static let maxLength = 100

    /// What the field keeps of what is typed or pasted: at most `maxLength` UTF-16 units, cut at the end
    /// of a whole character, as `maxlength` stops a browser.
    public static func limited(_ text: String) -> String {
        var kept = text
        while kept.utf16.count > maxLength { kept.removeLast() }
        return kept
    }

    /// The meals listed (`refresh`): those whose title and foods' names, lower-cased, hold every word
    /// typed. Once the server has answered for this very text, from its answer; until then, from the
    /// meals loaded.
    public var shown: [Meal] {
        let words = JS.words(JS.toLowerCase(q))
        let pool = !words.isEmpty && JS.identical(found?.q, q) ? found?.meals ?? [] : meals
        return pool.filter { meal in
            let text = JS.toLowerCase(([meal.title] + meal.items.map(\.name)).joined(separator: " "))
            return words.allSatisfy { JS.includes(text, $0) }
        }
    }

    /// What is said in the list's place when no meal is listed.
    public var emptyLine: String {
        guard !meals.isEmpty else { return "You have not saved a meal yet." }
        if JS.identical(failed, q) { return "Could not search. Try again." }
        if more && !JS.identical(found?.q, q) { return "Looking…" }
        return "No saved meal matches that."
    }

    /// Said over the meals listed when the search failed: they are the loaded meals that match, which may
    /// be only some of the matches. Nil otherwise.
    public var partialLine: String? {
        !shown.isEmpty && JS.identical(failed, q) ? "Could not search all your meals. Try again." : nil
    }

    /// A keystroke (`oninput`, then `search`): the text is kept and the last failure forgotten. Answers the
    /// address to ask 300 ms later, or nil when nothing is asked: the list has every meal, or the text
    /// is only white space.
    public mutating func type(_ text: String) -> String? {
        q = text
        failed = nil
        guard more, !JS.trim(text).isEmpty else { return nil }
        return Self.searchPath(text)
    }

    /// GET /api/meals/recent?q=: the text with each control character made a space (the server refuses
    /// them), trimmed, and written into the address as `encodeURIComponent` writes it.
    public static func searchPath(_ text: String) -> String {
        var cleaned = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            let v = scalar.value
            cleaned.append(v <= 0x1F || (v >= 0x7F && v <= 0x9F) ? " " : scalar)
        }
        return "\(Again.recentPath)?q=\(JS.encodeURIComponent(JS.trim(String(cleaned))))"
    }

    /// The server's answer to the search for `asked`, used only while the field still holds it.
    public mutating func answered(_ asked: String, _ answer: RecentMeals) {
        guard JS.identical(asked, q) else { return }
        found = Found(q: asked, meals: answer.meals)
    }

    /// The search for `asked` failed: said only while the field still holds it.
    public mutating func searchFailed(_ asked: String) {
        guard JS.identical(asked, q) else { return }
        failed = asked
    }
}
