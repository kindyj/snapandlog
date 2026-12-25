import Foundation

/// What "Use up what's left" holds while it is open: the page's `state.finish`, and the changes `viewFinish`
/// makes to it. Today makes one when its button is pressed, and it outlasts the camera and the label, which
/// open over the screen and come back to it as it was or with their food in it (`showProduct` from this
/// screen).
///
/// Every number is kept as typed; `UseUp.Several` and `UseUp.One` read it. A grams field, Keep, the slider
/// and "Calories to use" are changed only through the methods here, so the slider's thumb always follows the
/// grams shown (the page's `refresh`), from the first lookup on, but while it is being dragged.
public struct UseUpDraft: Equatable, Sendable {
    /// "Calories to use", as typed.
    public private(set) var kcal: String
    /// "Food", as typed.
    public private(set) var food = ""
    /// The food the screen is on, once there is one.
    public private(set) var found: Found?
    /// The saved lookup the food came from, sent with the meal so that the server marks it logged. Nil for a
    /// barcode or a label.
    public private(set) var lookupID: Int?
    /// The saved lookup answered from with no AI asked, which the screen says.
    public private(set) var reused: SavedLookup?
    public var lookups = RecentLookups()
    /// The part of the day the meal goes in.
    public var slot: String?
    /// Where the slider of two foods is, 0 to 1000.
    public private(set) var thumb = 500.0
    /// What is in the grams field with the cursor, as typed (`UseUp.Several.typing`).
    private var typedGrams = ""
    /// Goes up when the person types a food's weight, keeps one or moves the slider, and when another food
    /// is shown; not when a weight is cut to what fits as the cursor leaves its field. A sentence held at
    /// the foods is let go when it changes.
    public private(set) var foodEdits = 0

    /// The food or foods, and what the screen says under them.
    public struct Found: Equatable, Sendable {
        public var foods: Foods
        /// The AI's notes, or whose numbers a product's are.
        public let notes: String
        /// The credit a food database's licence asks for.
        public let credit: [ProductInfo.CreditPart]?
        /// The product scanned, for "Report these numbers" on another person's label; nil for any other food.
        public var product: Product? = nil

        public enum Foods: Equatable, Sendable {
            case one(UseUp.One)
            case several(UseUp.Several)
        }
    }

    /// `calories` is what Today offers to use up (`UseUp.offered`).
    public init(calories: Double, slot: String?) {
        kcal = JS.string(calories)
        self.slot = slot
    }

    // MARK: The food

    /// `applyLookup`: the food a lookup, a saved one or "Ask again" answered with. Not a food: nothing
    /// changes, and why is returned, for the screen to say.
    public mutating func show(_ answer: LookupAnswer) -> String? {
        guard answer.food.isFood else {
            return answer.food.notes.isEmpty ? "The AI does not know that as a food." : answer.food.notes
        }
        setFound(Found(lookup: answer.food))
        lookupID = answer.saved?.id
        reused = answer.reused ? answer.saved : nil
        if let saved = answer.saved { lookups.putOnTop(saved) }
        return nil
    }

    /// A saved lookup used, or asked about again: as `show`, with "Food" then holding its text.
    public mutating func show(_ answer: LookupAnswer, for entry: SavedLookup) -> String? {
        if let refused = show(answer) { return refused }
        food = answer.saved?.text ?? entry.text
        return nil
    }

    /// `showProduct` from this screen: a scanned product, or a food from its label, at the numbers in 100 g
    /// (or ml).
    public mutating func show(_ product: Product) {
        food = ProductInfo.productName(product)
        setFound(Found(product: product))
        lookupID = nil
        reused = nil
    }

    /// "I have the label, so I will enter its calories": the food typed, its calories and grams to be typed.
    public mutating func enterFromLabel() {
        setFound(Found(
            foods: .one(UseUp.One(name: JS.trim(food), kcal: "", grams: "", protein: 0, carbs: 0, fat: 0)),
            notes: "", credit: nil
        ))
        lookupID = nil
        reused = nil
    }

    private mutating func setFound(_ next: Found) {
        found = next
        foodEdits += 1
        thumb = 500
        followTheGrams()
    }

    /// A saved lookup removed (`removeSaved`): the food stays, no longer from it.
    public mutating func removed(_ id: Int) {
        lookups.remove(id)
        if lookupID == id { lookupID = nil }
        if reused?.id == id { reused = nil }
    }

    /// A saved lookup that is no longer saved (404) leaves the list (`gone`).
    public mutating func gone(_ id: Int) { lookups.remove(id) }

    // MARK: What is typed

    public mutating func typeCalories(_ text: String) {
        kcal = text
        followTheGrams()
    }

    /// At most `foodMax` UTF-16 units, as the page's `maxlength`.
    public mutating func typeFood(_ text: String) { food = Self.limited(text, to: Self.foodMax) }

    /// The one food, whose three fields are typed in: "Food name" keeps at most `UseUp.One.nameMax` units.
    public var one: UseUp.One? {
        get {
            if case .one(let one)? = found?.foods { return one }
            return nil
        }
        set {
            guard one != nil, var next = newValue else { return }
            next.name = Self.limited(next.name, to: UseUp.One.nameMax)
            found?.foods = .one(next)
        }
    }

    /// Several foods and their split, changed only by the methods below.
    public private(set) var several: UseUp.Several? {
        get {
            if case .several(let several)? = found?.foods { return several }
            return nil
        }
        set {
            guard several != nil, let next = newValue else { return }
            found?.foods = .several(next)
        }
    }

    /// What food `i`'s grams field shows: what is typed while it has the cursor, else the grams that fit.
    public func grams(_ i: Int) -> String {
        guard let shown = several?.shown(kcalToUse: kcal), shown.rows.indices.contains(i) else { return "" }
        return shown.rows[i].field ?? typedGrams
    }

    /// The person typed in food `i`'s grams field. A field also writes back the text it already shows, when
    /// it gains or loses the cursor or its text is changed under it; that is not an edit, and holds nothing.
    public mutating func typeGrams(_ i: Int, _ text: String) {
        guard let now = several, now.foods.indices.contains(i), !JS.identical(grams(i), text) else { return }
        if now.typing != i { leaveGrams() } // the field the cursor was in, if the screen has not said it left yet
        let calories = kcal
        several?.type(i, text, kcalToUse: calories)
        typedGrams = text
        foodEdits += 1
        followTheGrams()
    }

    /// The cursor left the grams fields, or went from one to another.
    public mutating func leaveGrams() {
        let calories = kcal
        several?.leave(kcalToUse: calories)
        followTheGrams()
    }

    public mutating func keep(_ i: Int) {
        let calories = kcal
        several?.keep(i, kcalToUse: calories)
        foodEdits += 1
        followTheGrams()
    }

    /// The person dragged the slider: the thumb stays where it is put.
    public mutating func slide(to v: Double) {
        guard several != nil else { return }
        several?.slide(to: v)
        foodEdits += 1
        thumb = several?.weights.last ?? thumb
    }

    private mutating func followTheGrams() {
        if let several, several.foods.count == 2 { thumb = several.sliderAt(kcalToUse: kcal, current: thumb) }
    }

    // MARK: The buttons

    /// The fields the cursor goes to when a button needs what is not there.
    public enum Field: Hashable, Sendable {
        case caloriesToUse, food, name, kcal, grams
    }

    /// What is said when `lookUp` or `add` answers `.missing(field)`.
    public static func words(missing field: Field) -> String {
        switch field {
        case .caloriesToUse: MissingField.caloriesToUse
        case .food: MissingField.food
        case .name: MissingField.name
        case .kcal: MissingField.calories
        case .grams: MissingField.grams
        }
    }

    /// What "Look it up with AI" does: the page's form, whose two fields are `required`.
    public enum LookUp: Equatable, Sendable {
        case missing(Field)
        /// Not sent, for this reason: "Calories to use" is not a number a browser takes.
        case refused(String, Field)
        case send(String)
    }

    public func lookUp() -> LookUp {
        switch ProductEditForm.checkNumber(kcal) {
        case .empty: return .missing(.caloriesToUse)
        case .refused(let why): return .refused(why, .caloriesToUse)
        case .send: break
        }
        return food.isEmpty ? .missing(.food) : .send(food)
    }

    /// What Add does. The page greys it out while there is nothing of 1 g or more to save; the app says
    /// what is missing or wrong, with the cursor in that field.
    public enum Add: Equatable, Sendable {
        case send(MealBody)
        case missing(Field)
        /// Not added, and said at this field: the sentence says why.
        case refused(String, Field)
        /// The foods have no calories to count, which the screen already says.
        case nothing
    }

    public func add(day: String, slot: String) -> Add {
        let title: String
        let items: [MealBody.Item]?
        switch found?.foods {
        case nil:
            return .nothing
        case .one(let one)?:
            guard one.canAdd(kcalToUse: kcal) else { return shortOf(one) }
            title = one.title
            items = one.items(kcalToUse: kcal)
        case .several(let several)?:
            let shown = several.shown(kcalToUse: kcal)
            guard shown.canAdd else { return shown.noCalories ? .nothing : shortOf(several) }
            title = JS.trim(several.title)
            items = several.items(kcalToUse: kcal)
        }
        return .send(MealBody(
            day: day, source: .manual, note: "", items: items ?? [], slot: slot, title: title, thumb: .keep, thumbFrom: nil,
            lookupID: lookupID
        ))
    }

    /// Why one food is not added: the first field to see to, from the top of its card, else the calories to
    /// use. Empty is missing; a 0 typed there is not.
    private func shortOf(_ one: UseUp.One) -> Add {
        if JS.trim(one.name).isEmpty { return .missing(.name) }
        if JS.trim(one.kcal).isEmpty { return .missing(.kcal) }
        if !(Numbers.num(Numbers.withPoint(one.kcal)) > 0) { return .refused(Self.noCaloriesInIt, .kcal) }
        if JS.trim(one.grams).isEmpty { return .missing(.grams) }
        if !(Numbers.num(Numbers.withPoint(one.grams)) > 0) { return .refused(Self.noGrams, .grams) }
        return tooFew
    }

    /// Why several foods are not added. With calories to use, and each food that has calories held at under 1 g,
    /// it is the foods: none has calories to count, or their grams are 0. Else it is the calories to use.
    private func shortOf(_ several: UseUp.Several) -> Add {
        let atNothing = several.foods.indices.allSatisfy { (several.pins[$0] ?? 1) < 1 || !(several.foods[$0].kcal > 0) }
        guard Numbers.num(Numbers.withPoint(kcal)) > 0, atNothing else { return tooFew }
        let counted = several.foods.contains { $0.kcal > 0 }
        return .refused(counted ? Self.noGrams : UseUp.noCaloriesLine, .grams)
    }

    /// Nothing typed to use, or too little of it for 1 g of food.
    private var tooFew: Add {
        JS.trim(kcal).isEmpty ? .missing(.caloriesToUse) : .refused(Self.tooFewCalories, .caloriesToUse)
    }

    public static let noCaloriesInIt = "This food has no calories to count."
    public static let noGrams = "The grams must be more than 0."
    public static let tooFewCalories = "That is too few calories to use: it comes to less than 1 g."

    // MARK: The words

    public static let foodLabel = "Food"
    public static let foodPlaceholder = "e.g. peanut butter, cooked rice, cheddar"
    /// The longest text "Food" takes (`maxlength="200"`), in UTF-16 units.
    public static let foodMax = 200
    /// The lookup's button, which is the screen's main one until there is a food.
    public var lookUpButton: String { found == nil ? "Look it up with AI" : "Look up another food" }
    public static let scan = "Scan a barcode"
    public static let haveTheLabel = "I have the label, so I will enter its calories"
    public static let askAgain = "Ask the AI again"
    /// The busy screen's words.
    public static let lookingUp = "Looking it up…"
    public static let loading = "Loading…"
    public static let askingAgain = "Asking the AI again…"

    /// Over the food when no AI was asked: the text the answer was saved under, which may not be what was
    /// typed now, so that a wrong match can be seen.
    public var reusedLine: String? {
        reused.map { "From your recent lookup “\($0.text)”, so no AI was used." }
    }

    /// The line under the buttons: what is left of the account's AI uses, or that none are, and that a food
    /// looked up before needs none. `when` writes a time as `LogFood.outNotice` has it.
    public static func aiLine(_ ai: AIAllowance, when: (Date) -> String) -> String {
        ai.isOut ? "\(ai.outText(when: when)) A food you looked up before still needs no AI." : ai.leftText
    }

    static func limited(_ text: String, to most: Int) -> String {
        var kept = text
        while kept.utf16.count > most { kept.removeLast() }
        return kept
    }
}

extension UseUpDraft.Found {
    /// `foundFromLookup`: two foods or more apart, with the shares they start at; one food as the numbers in
    /// 100 g of it.
    init(lookup food: LookupFood) {
        if food.foods.count > 1 {
            foods = .several(UseUp.Several(
                title: food.title.isEmpty ? food.name : food.title,
                foods: food.foods.map {
                    UseUp.Food(name: $0.name, kcal: $0.kcal, protein: $0.protein, carbs: $0.carbs, fat: $0.fat, unitPlural: $0.unitPlural, unitG: $0.unitG)
                },
                weights: food.foods.map { Numbers.num($0.share) }
            ))
        } else {
            foods = .one(UseUp.One(
                name: food.name, kcal: JS.string(food.kcal), grams: "100", protein: food.protein, carbs: food.carbs, fat: food.fat,
                unitPlural: food.unitPlural, unitG: food.unitG
            ))
        }
        notes = food.notes
        credit = nil
    }

    /// `showProduct`'s food: "or 3.2 cookies at 11.3 g each" when the label names a count, else servings.
    init(product p: Product) {
        let serving = Serving.productServing(p)
        foods = .one(UseUp.One(
            name: ProductInfo.productName(p), kcal: JS.string(p.kcal100g), grams: "100",
            protein: p.protein100g, carbs: p.carbs100g, fat: p.fat100g,
            unitPlural: serving?.unit?.many ?? (serving == nil ? "" : "servings"),
            unitOne: serving?.unit?.one ?? (serving == nil ? "" : "serving"),
            unitG: serving?.unit?.g ?? serving?.grams ?? 0
        ))
        var lines = ["Numbers per 100 \(p.unit) from \(ProductInfo.sourceText(p))."]
        if p.unit == "ml" { lines.append("It is measured in millilitres, so read grams as millilitres.") }
        if serving?.guess == true { lines.append("The serving size is the AI's guess, not what is printed.") }
        notes = lines.joined(separator: " ")
        credit = ProductInfo.credit(p)
        product = p
    }
}
