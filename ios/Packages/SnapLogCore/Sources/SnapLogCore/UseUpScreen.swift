/// The state and words of "Use up what's left" around the split (UseUp.swift): `viewFinish` and the pins
/// block of public/app.js (`useUpAnswer`, `useUpSettle`, `useUpType`, `useUpLeave`, `useUpKeep`,
/// `useUpSlide`, `useUpSliderAt`), and what `refresh` and Add work out from the one answer. The food they
/// start from, looked up, scanned or typed in from a label, and the rest of the screen are `UseUpDraft`'s.
extension UseUp {
    /// The screen's title.
    public static let title = "Use up what's left"
    /// The line under the title.
    public static let intro = "Name a food to see how many grams of it fit in the calories you have left."
    /// The name of the field whose text every function here takes as `kcalToUse`.
    public static let caloriesToUseLabel = "Calories to use"

    /// The calories Today offers to use up, or nil when it offers none: `round(left)` when that is above 0.
    /// "Calories to use" starts as this number written as the page writes it (`JS.string`).
    public static func offered(left: Double) -> Double? {
        let n = Numbers.round(left)
        return n > 0 ? n : nil
    }

    /// Today's button, "Use up the 1,196 left", with the number as the app writes it (the page's
    /// `toLocaleString`).
    public static func button(left written: String) -> String { "Use up the \(written) left" }

    /// The foods of a meal Add saves (`items` in `viewFinish`'s Add): one for each food at 1 g or more, named
    /// as given with JavaScript's `trim`, its portion its grams ("85 g"), the rest as `answer` has them.
    static func items(names: [String], _ answer: Answer) -> [MealBody.Item] {
        zip(names, answer.rows).compactMap { name, r in
            guard r.grams >= 1 else { return nil }
            return MealBody.Item(
                name: JS.trim(name), portion: "\(JS.string(r.grams)) g", grams: r.grams,
                calories: r.calories, proteinG: r.proteinG, carbsG: r.carbsG, fatG: r.fatG
            )
        }
    }

    /// `"Protein " + a.protein_g + " g, carbs …"`: the macros of an answer, as the page writes them.
    static func macros(_ a: Answer) -> String {
        "Protein \(JS.string(a.proteinG)) g, carbs \(JS.string(a.carbsG)) g, fat \(JS.string(a.fatG)) g."
    }

    /// JavaScript's truthiness of a number: not 0, -0 or NaN.
    private static func truthy(_ x: Double) -> Bool { x != 0 && !x.isNaN }

    // MARK: - Several foods

    /// A food of a combination as the screen holds it (`found.foods[i]`, from the lookup's food): its name,
    /// its calories and macros in 100 g, and its measure when the AI gave one ("scoops", 66 g each), or ""
    /// and 0.
    public struct Food: Equatable, Sendable {
        public var name: String
        public var kcal: Double
        public var protein: Double
        public var carbs: Double
        public var fat: Double
        public var unitPlural: String
        public var unitG: Double

        public init(name: String, kcal: Double, protein: Double, carbs: Double, fat: Double, unitPlural: String = "", unitG: Double = 0) {
            self.name = name
            self.kcal = kcal
            self.protein = protein
            self.carbs = carbs
            self.fat = fat
            self.unitPlural = unitPlural
            self.unitG = unitG
        }
    }

    /// Two, three or four foods eaten together, with their split: the page's `found` with `foods`. Each
    /// food has a grams field and Keep; two foods have a slider too. Every change goes through the methods
    /// here, which are the page's handlers' calls; `kcalToUse` is always the text of "Calories to use" as it
    /// is now, as typed. What to draw is `shown(kcalToUse:)`, and what Add saves is `items(kcalToUse:)`:
    /// both come from `answer(kcalToUse:)`, so what is saved is what is shown, the field left or not.
    /// Every text is read through `Numbers.withPoint` first, as every number the app reads is, so a lone
    /// comma is the decimal point ("12,5" is 12.5 g, where the page lets the food go); after that it is
    /// the page's functions exactly.
    public struct Several: Equatable, Sendable {
        /// The meal's title: the lookup's title, or its name when it has none (`food.title || food.name`).
        public let title: String
        public let foods: [Food]
        /// How much of each food is in the mix, in any scale: at first the lookup's shares (`num(share)`).
        public private(set) var weights: [Double]
        /// The foods held, by index, at the grams typed or shown when Keep was tapped. Only the person
        /// changes them (typing, leaving the field, Keep, the slider), never a change of the calories.
        public private(set) var pins: [Int: Double] = [:]
        /// The food whose grams field has the cursor, or nil (the page's -1).
        public private(set) var typing: Int?

        /// A new lookup's foods: nothing held. A weight past the last food is dropped.
        public init(title: String, foods: [Food], weights: [Double]) {
            self.title = title
            self.foods = foods
            self.weights = Array(weights.prefix(foods.count))
        }

        /// `useUpAnswer(found, kcalToUse)`: the one answer for what is on screen now, which the display,
        /// Keep and Add all use. The food being typed is cut to what fits beside the other pins.
        public func answer(kcalToUse: String) -> Answer? {
            let split = foods.map { SplitFood(perGram: Numbers.num($0.kcal) / 100, protein: $0.protein, carbs: $0.carbs, fat: $0.fat) }
            // Object.entries gives a food index's key in ascending order.
            let held = pins.keys.sorted().map { Pin(index: $0, grams: pins[$0]!, typing: $0 == typing) }
            return UseUp.split(split, weights: weights, kcalToUse: Numbers.withPoint(kcalToUse), pins: held)
        }

        /// `useUpSettle`: the weights become what is shown, so a food kept now, or let go later, starts from
        /// the grams on screen, and the foods left to share keep the proportions they have now.
        mutating func settle(kcalToUse: String) {
            guard let r = answer(kcalToUse: kcalToUse) else { return }
            let moved = r.exact.indices.contains { j in pins[j] == nil && Numbers.num(foods[j].kcal) > 0 && r.exact[j] > 0 }
            weights = weights.indices.map { j in
                guard j < foods.count else { return weights[j] }
                return pins[j] != nil || Numbers.num(foods[j].kcal) <= 0 || moved ? r.exact[j] : weights[j]
            }
        }

        /// `useUpType`: the person typed `text` in food `i`'s grams field (each key, as the field's input
        /// event): a number of 0 or more holds the food at it; anything else lets it go, and the field is
        /// left as typed until the person leaves it. Nothing happens for an `i` that is not a food's.
        public mutating func type(_ i: Int, _ text: String, kcalToUse: String) {
            guard foods.indices.contains(i) else { return }
            settle(kcalToUse: kcalToUse)
            pins[i] = UseUp.typed(Numbers.withPoint(text))
            typing = i
        }

        /// `useUpLeave`: the cursor left the grams field it was in (the field's blur). A food held there
        /// keeps what is shown, which is what fits beside the other pins.
        public mutating func leave(kcalToUse: String) {
            guard let i = typing else { return }
            if let r = answer(kcalToUse: kcalToUse), let pin = pins[i] {
                pins[i] = JS.mathMin(pin.rounded(.down), r.rows[i].grams)
            }
            typing = nil
        }

        /// `useUpKeep`: the person tapped Keep on food `i`, with the cursor anywhere. It leaves the field
        /// first; then a food held is let go, and any other is held at the grams it shows.
        public mutating func keep(_ i: Int, kcalToUse: String) {
            guard foods.indices.contains(i) else { return }
            leave(kcalToUse: kcalToUse)
            settle(kcalToUse: kcalToUse)
            if pins[i] != nil {
                pins[i] = nil
            } else {
                pins[i] = answer(kcalToUse: kcalToUse)?.rows[i].grams ?? 0
            }
        }

        /// `useUpSlide`: the slider of two foods moved to `v`, from 0 to 1000, the second food's part by
        /// weight. Every food held is let go and the weights become the split, so a position gives the
        /// grams it always did. A value that is not finite is the middle.
        public mutating func slide(to v: Double) {
            let at = v.isFinite ? JS.mathMin(1000, JS.mathMax(0, JS.round(v))) : 500
            pins = [:]
            typing = nil
            weights = [1000 - at, at]
        }

        /// `useUpSliderAt`: where the slider of two foods sits for what is shown, the second food's share
        /// of the two grams shown, 0 to 1000. `current` when there is nothing to share (both at 0 g, or no
        /// calories to count), or fewer than two foods. Not set while the person drags it.
        public func sliderAt(kcalToUse: String, current: Double) -> Double {
            guard foods.count >= 2, let r = answer(kcalToUse: kcalToUse) else { return current }
            let total = r.rows[0].grams + r.rows[1].grams
            return total > 0 ? JS.round(1000 * r.rows[1].grams / total) : current
        }

        /// What `refresh` draws for the combination.
        public func shown(kcalToUse: String) -> Shown {
            let a = answer(kcalToUse: kcalToUse)
            let rows = foods.indices.map { i in
                let r = a?.rows[i]
                let kept = pins[i] != nil
                let measured = !foods[i].unitPlural.isEmpty && foods[i].unitG > 0
                let count = measured ? r.map { Numbers.round1($0.grams / foods[i].unitG) } ?? 0 : 0
                return ShownRow(
                    field: i == typing ? nil : JS.string(r?.grams ?? 0),
                    calories: r?.calories ?? 0,
                    kept: kept,
                    keepWord: kept ? "✓ Keep" : "Keep",
                    measure: measured ? "about \(JS.string(count)) \(foods[i].unitPlural)" : ""
                )
            }
            return Shown(
                rows: rows,
                totalGrams: a?.grams ?? 0,
                totalCalories: a?.calories ?? 0,
                unused: a.flatMap { $0.showUnused ? $0.unused : nil },
                macros: a.map(UseUp.macros) ?? "",
                noCalories: a == nil,
                canAdd: a.map { $0.grams >= 1 } ?? false
            )
        }

        /// The foods of the meal Add saves, from the same answer as the screen: each at 1 g or more, named as
        /// the lookup named it; nil when there is no answer (the page's Add is greyed out then). The meal's
        /// title is `title`, trimmed.
        public func items(kcalToUse: String) -> [MealBody.Item]? {
            answer(kcalToUse: kcalToUse).map { UseUp.items(names: foods.map(\.name), $0) }
        }

        /// The line under the rows: what typing a weight and Keep do, and with two foods, the slider.
        public var hint: String {
            foods.count > 2
                ? "A weight you type is kept, and the other foods share what is left. Tap Keep to hold a food at the weight it shows."
                : "A weight you type is kept, and the other food fills what is left. The slider below moves both foods and lets go of any weight you kept."
        }

        /// The slider's words, or nil unless there are two foods: the page has a slider only then.
        public var slider: Slider? {
            guard foods.count == 2 else { return nil }
            let (a, b) = (foods[0].name, foods[1].name)
            return Slider(label: "Split between \(a) and \(b)", start: "More \(a)", end: "More \(b)")
        }

        /// A food's grams field's and Keep's spoken names: "Grams of Nutella", "Keep Nutella at this weight".
        public func gramsLabel(_ i: Int) -> String { "Grams of \(foods[i].name)" }
        public func keepLabel(_ i: Int) -> String { "Keep \(foods[i].name) at this weight" }
    }

    /// The slider of two foods: its spoken name ("Split between Cherry ice cream and Nutella") and the
    /// words under its two ends ("More Cherry ice cream", "More Nutella"). It runs from 0 to 1000 in steps
    /// of 1.
    public struct Slider: Equatable, Sendable {
        public let label: String
        public let start: String
        public let end: String
    }

    /// The combination's card as `refresh` fills it. The calories and grams that the page writes with
    /// `toLocaleString` are numbers here, for the app to write with grouping.
    public struct Shown: Equatable, Sendable {
        public let rows: [ShownRow]
        /// The total row: "415 g", "Total", "1,000 kcal".
        public let totalGrams: Double
        public let totalCalories: Double
        /// The number of "N kcal still unused" under the total (`unusedLine`), or nil when it is not said.
        public let unused: Double?
        /// "Protein 12.3 g, carbs 45.6 g, fat 7.8 g.", or "" when there is no answer.
        public let macros: String
        /// "These foods have no calories to count." (`noCaloriesLine`) shows.
        public let noCalories: Bool
        /// Whether Add would save anything: there is an answer of 1 g or more (the page disables Add
        /// otherwise).
        public let canAdd: Bool
    }

    /// One food's row of the card.
    public struct ShownRow: Equatable, Sendable {
        /// The grams field's text, or nil while it has the cursor: it is then left as typed.
        public let field: String?
        /// The number of the row's "N kcal".
        public let calories: Double
        /// Held: Keep is pressed (`aria-pressed`).
        public let kept: Bool
        /// "✓ Keep" or "Keep".
        public let keepWord: String
        /// "about 5.5 scoops", or "" for a food with no measure.
        public let measure: String
    }

    /// Under a combination's rows when no food has calories to count.
    public static let noCaloriesLine = "These foods have no calories to count."
    /// The total row's word.
    public static let totalWord = "Total"
    /// The line under the total, with the number as the app writes it: "260 kcal still unused".
    public static func unusedLine(_ written: String) -> String { "\(written) kcal still unused" }

    // MARK: - One food

    /// One food: the page's `found` without `foods`, from a lookup of one food, a barcode, or a label typed
    /// in. Its name, calories and grams are the three fields under the answer, held as typed; the calories
    /// to use are shared by `useUpSplit` with this one food. What the fields start as depends on where the
    /// food came from:
    /// - a lookup of one food (`foundFromLookup`): the lookup's name, its `kcal_per_100g` written by
    ///   `JS.string`, and "100";
    /// - a barcode's product (`showProduct` from this screen): the product's name (`productName`), its
    ///   `kcal_100g` written by `JS.string`, and "100";
    /// - a label typed in (`fromLabel`, "I have the label, so I will enter its calories"): the text typed in
    ///   Food, trimmed, and "" and "", so the person types the label's calories and the grams they are in.
    ///   Never "100" here: a serving's calories would be read as the calories in 100 g.
    public struct One: Equatable, Sendable {
        /// "Food name" (at most 120 characters, `nameMax`).
        public var name: String
        /// "Calories", as typed: the calories in `grams`.
        public var kcal: String
        /// "in this many grams", as typed.
        public var grams: String
        /// Grams of each macro in 100 g: the lookup's or the product's, 0 from a label typed in.
        public let protein: Double
        public let carbs: Double
        public let fat: Double
        /// The measure ("tablespoons", 16 g each), or "" and 0. `unitOne` is said for exactly 1, when there
        /// is one: a lookup has none, a product's serving does ("cookie", or "serving").
        public let unitPlural: String
        public let unitOne: String
        public let unitG: Double

        public init(
            name: String, kcal: String, grams: String, protein: Double, carbs: Double, fat: Double,
            unitPlural: String = "", unitOne: String = "", unitG: Double = 0
        ) {
            self.name = name
            self.kcal = kcal
            self.grams = grams
            self.protein = protein
            self.carbs = carbs
            self.fat = fat
            self.unitPlural = unitPlural
            self.unitOne = unitOne
            self.unitG = unitG
        }

        /// The answer for what is typed now: `useUpSplit([{ perGram: num(kcal) / num(grams), … }], [1],
        /// kcalToUse)`. Nil while the calories or the grams give no calories in a gram. Each of the three
        /// texts is read through `Numbers.withPoint` first, so "32,5" g is 32.5 g, where the page reads no
        /// number.
        public func answer(kcalToUse: String) -> Answer? {
            let perGram = Numbers.num(Numbers.withPoint(kcal)) / Numbers.num(Numbers.withPoint(grams))
            let food = SplitFood(perGram: perGram, protein: protein, carbs: carbs, fat: fat)
            return UseUp.split([food], weights: [1], kcalToUse: Numbers.withPoint(kcalToUse))
        }

        /// After the big grams ("85 g"): " of Peanut butter", or "" with no name. The name is as typed,
        /// spaces and all.
        public var ofName: String { name.isEmpty ? "" : " of \(name)" }

        /// The line under the grams: "That is 500 kcal, about 3 oz, or 5.3 tablespoons at 16 g each.
        /// Protein 21.3 g, carbs 17 g, fat 42.5 g.", with `calories` the answer's calories as the app writes
        /// them (the page's `toLocaleString`). The macros are said only when the food has any.
        public func detail(_ a: Answer, calories: String) -> String {
            var parts = ["That is \(calories) kcal, about \(JS.string(Numbers.round1(a.grams / Serving.gPerOz))) oz"]
            if !unitPlural.isEmpty && unitG > 0 {
                let count = Numbers.round1(a.grams / unitG)
                parts.append("or \(JS.string(count)) \(count == 1 && !unitOne.isEmpty ? unitOne : unitPlural) at \(JS.string(Numbers.round1(unitG))) g each")
            }
            let macros = UseUp.truthy(protein) || UseUp.truthy(carbs) || UseUp.truthy(fat) ? " " + UseUp.macros(a) : ""
            return parts.joined(separator: ", ") + "." + macros
        }

        /// Whether Add would save anything: an answer of 1 g or more, and a name that is not only spaces
        /// (the page disables Add otherwise).
        public func canAdd(kcalToUse: String) -> Bool {
            guard let a = answer(kcalToUse: kcalToUse) else { return false }
            return a.grams >= 1 && !JS.trim(name).isEmpty
        }

        /// The meal's title, and its one food's name: the name, trimmed.
        public var title: String { JS.trim(name) }

        /// The one food Add saves, from the same answer as the screen; nil when there is no answer, an
        /// empty list at under 1 g.
        public func items(kcalToUse: String) -> [MealBody.Item]? {
            answer(kcalToUse: kcalToUse).map { UseUp.items(names: [name], $0) }
        }

        /// The longest name the field takes (`maxlength="120"`), in UTF-16 units.
        public static let nameMax = 120
        /// The fields' names, and the line under them.
        public static let nameLabel = "Food name"
        public static let kcalLabel = "Calories"
        public static let gramsLabel = "in this many grams"
        public static let labelHint = "If you have the package, put the calories and grams of one serving from its label here."
        /// Where the grams would be while there is no answer.
        public static let noAnswer = "Enter the calories and the grams they are in."
    }
}
