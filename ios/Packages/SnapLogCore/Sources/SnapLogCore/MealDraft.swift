import Foundation

/// A meal in the editor ("Edit meal", "Check the estimate", "New meal"): `state.draft` and `viewMeal`
/// in public/app.js. One type for a saved meal and an unsaved one: with an `id` it is saved by
/// PUT /api/meals/<id>, without one by POST /api/meals (`MealBody`).
///
/// The foods' numbers are kept as typed, so a field shows what the person typed; each is read with
/// `MealDraft.number` whenever it is used, as the page reads each field with `num`.
public struct MealDraft: Hashable, Sendable {
    /// The saved meal's id; nil for a meal not saved yet.
    public var id: Int?
    /// The day it is saved on: a saved meal's own day, or the day Today showed when a new one began.
    public var day: String
    public var source: Meal.Source
    public var title: String
    public var note: String
    /// The part of the day (`Slots`). A saved meal keeps its own, and one made before the parts of the
    /// day may have none until the person picks one; a new meal starts with the one chosen on the way
    /// in, or the clock's (`Slots.slotForTime`).
    public var slot: String?
    public var items: [Item]
    /// What becomes of the photo when this is saved.
    public var photo: Photo
    /// The saved photo's tag (`Meal.thumbV`), for showing it; nil when it has none.
    public var thumbV: String?
    /// On a new meal only: one of the person's own meals to copy the photo from, when this is that
    /// meal logged again (`thumb_from`).
    public var thumbFrom: Int?
    /// What the AI said of the photo, on an unsaved estimate; nil otherwise.
    public var ai: AINote?
    /// The weight in grams given with the photo, on an unsaved estimate (`weightMismatch`); nil otherwise.
    public var weightG: Double?
    /// On an admin's unsaved estimate: the comparison it came from, linked to the meal when it is saved
    /// (`d.compare` in public/app.js). Nil otherwise.
    public var comparison: ComparisonLink?
    /// On an unsaved estimate from a photo: the JPEG the AI was sent (`d.image`), shown in the editor and
    /// sent again, the same bytes, by "Ask the AI again" (`askAgain()`). Never saved with the meal. Nil
    /// otherwise.
    public var image: Data?
    /// On an unsaved estimate: the weight field as typed and its unit (`d.weight`), which can be changed
    /// before asking again. `weightG` stays what the estimate shown was given.
    public var weight = ""
    public var weightUnit = "g"

    public init(
        id: Int?, day: String, source: Meal.Source, title: String, note: String, slot: String?, items: [Item],
        photo: Photo, thumbV: String? = nil, thumbFrom: Int? = nil, ai: AINote? = nil, weightG: Double? = nil,
        comparison: ComparisonLink? = nil
    ) {
        self.id = id
        self.day = day
        self.source = source
        self.title = title
        self.note = note
        self.slot = slot
        self.items = items
        self.photo = photo
        self.thumbV = thumbV
        self.thumbFrom = thumbFrom
        self.ai = ai
        self.weightG = weightG
        self.comparison = comparison
    }

    /// A saved meal opened from Today (`mealCard`'s onclick): its own day, part of the day (none for
    /// an old entry) and foods, and its photo left as it is.
    public init(editing meal: Meal) {
        self.init(
            id: meal.id, day: meal.day, source: meal.source, title: meal.title, note: meal.note, slot: meal.slot,
            items: meal.items.map(Item.init(saved:)), photo: .keep, thumbV: meal.thumbV
        )
    }

    /// What becomes of the photo on save: the body's `thumb`.
    public enum Photo: Hashable, Sendable {
        /// Left as it is: no `thumb` in the body. Every edit of a saved meal.
        case keep
        /// None: `thumb: null`. A new meal with no photo.
        case none
        /// This JPEG, as a data URL (`data:image/jpeg;base64,...`).
        case jpeg(String)
    }

    /// What the AI said of the photo (`d.ai` in public/app.js).
    public struct AINote: Hashable, Sendable {
        public var isFood: Bool
        public var confidence: String
        public var notes: String

        public init(isFood: Bool, confidence: String, notes: String) {
            self.isFood = isFood
            self.confidence = confidence
            self.notes = notes
        }
    }

    /// Which comparison an admin's new meal came from, and which model's estimate it started from: the
    /// body's `comparison_id` and `picked_model`.
    public struct ComparisonLink: Hashable, Sendable {
        public var id: Int
        /// The model whose estimate was used; nil only if the server sent no result.
        public var pickedModel: String?

        public init(id: Int, pickedModel: String?) {
            self.id = id
            self.pickedModel = pickedModel
        }
    }

    /// One food as typed. Every field is text: a number field holds what the person typed, read with
    /// `MealDraft.number`.
    public struct Item: Hashable, Sendable, Identifiable {
        /// Tells the rows apart while foods are added and removed; never sent.
        public let id: UUID
        public var name: String
        public var portion: String
        public var grams: String
        public var calories: String
        public var protein: String
        public var carbs: String
        public var fat: String

        public init(
            id: UUID = UUID(), name: String, portion: String, grams: String, calories: String, protein: String,
            carbs: String, fat: String
        ) {
            self.id = id
            self.name = name
            self.portion = portion
            self.grams = grams
            self.calories = calories
            self.protein = protein
            self.carbs = carbs
            self.fat = fat
        }

        /// A saved food, each number written as the page's field shows it (`value: it.grams ?? ""`):
        /// as JavaScript writes the number, and empty when there is none.
        public init(saved item: MealItem) {
            func text(_ value: Double?) -> String { value.map(JS.string) ?? "" }
            self.init(
                name: item.name, portion: item.portion, grams: text(item.grams), calories: text(item.calories),
                protein: text(item.proteinG), carbs: text(item.carbsG), fat: text(item.fatG)
            )
        }

        /// `blankItem()`: a food with no name, no portion, no weight and every number 0.
        public static func blank() -> Item {
            Item(name: "", portion: "", grams: "", calories: "0", protein: "0", carbs: "0", fat: "0")
        }

        /// The numbers as the page reads them, for `Nutrients.totals` and `FoodWeight.weightMismatch`.
        public var numbers: Amounts {
            Amounts(
                grams: MealDraft.number(grams), calories: MealDraft.number(calories), proteinG: MealDraft.number(protein),
                carbsG: MealDraft.number(carbs), fatG: MealDraft.number(fat)
            )
        }
    }

    /// One food's numbers, read from what was typed.
    public struct Amounts: Equatable, Sendable, FoodNumbers {
        public let grams: Double?
        public let calories: Double?
        public let proteinG: Double?
        public let carbsG: Double?
        public let fatG: Double?
    }

    /// What the page says when Save is pressed with no food named; nothing is sent.
    public static let needsAFood = "Add at least one food with a name."

    /// A number field read as the page reads it: `num(value)`, so "" and anything that is not a number
    /// are 0, and so is a negative number.
    ///
    /// One difference, on purpose: a text whose only separator is one comma reads the comma as the
    /// decimal point ("12,5" is 12.5), as the page's weight field does (`weightInGrams`). The iPhone's
    /// decimal keyboard types a comma there in a region that writes decimals with one; read by `Number`,
    /// "12,5" would be 0. A text with a point in it is read as it is.
    public static func number(_ text: String) -> Double { Numbers.num(Numbers.withPoint(text)) }

    /// The screen's heading: "Edit meal" for a saved meal, "Check the estimate" for the AI's, and
    /// "New meal" otherwise.
    public var heading: String {
        if id != nil { return "Edit meal" }
        return ai != nil ? "Check the estimate" : "New meal"
    }

    /// The note's label: on an unsaved estimate, the note is what was told to the AI, which can be
    /// changed and asked again (`canAskAgain`).
    public var noteLabel: String {
        canAskAgain ? "What you told the AI (change it and ask again if the estimate is off)" : "Note"
    }

    /// `!d.id && d.ai`: an unsaved estimate, which "Ask the AI again" can redo (`askAgain()`).
    public var canAskAgain: Bool { id == nil && ai != nil }

    /// The Save button's words.
    public var saveLabel: String { id != nil ? "Save changes" : "Save meal" }

    /// What Back asks before it throws this draft away, or nil to leave without asking. `opened` is the
    /// draft as the editor opened it. The website's Back asks nothing; on a phone a swipe from anywhere
    /// on the screen goes back too, and is easy to make by mistake on a page that scrolls.
    ///
    /// - An unsaved estimate always asks ("Discard this estimate?"), changed or not: it cost an AI use,
    ///   and leaving cannot bring it back.
    /// - A new meal from Numbers asks once anything differs from how it opened ("Discard this meal?").
    /// - A saved meal asks once it has changes not saved ("Discard your changes?").
    public func discardQuestion(opened: MealDraft) -> String? {
        if id == nil, ai != nil { return "Discard this estimate?" }
        if sameEntries(as: opened) { return nil }
        return id == nil ? "Discard this meal?" : "Discard your changes?"
    }

    /// Everything the person can change is as in `other`. A food's `id` only tells the rows apart, so a
    /// food added and removed again leaves the draft as it was.
    private func sameEntries(as other: MealDraft) -> Bool {
        func typed(_ draft: MealDraft) -> [[String]] {
            draft.items.map { [$0.name, $0.portion, $0.grams, $0.calories, $0.protein, $0.carbs, $0.fat] }
        }
        return title == other.title && note == other.note && slot == other.slot && photo == other.photo
            && typed(self) == typed(other)
    }

    /// The foods' numbers added up, as typed.
    public var totals: Nutrients { Nutrients.totals(items.map(\.numbers)) }

    /// The line over Save: "451 kcal · P 34 g · C 55 g · F 11 g", each rounded as `Math.round` does.
    public var totalsLine: String {
        let t = totals
        func whole(_ x: Double) -> String { JS.string(Numbers.round(x)) }
        return "\(whole(t.calories)) kcal · P \(whole(t.proteinG)) g · C \(whole(t.carbsG)) g · F \(whole(t.fatG)) g"
    }

    /// The line under the totals when the foods' weights are far from the weight given with the photo
    /// (`weightMismatch`); "" otherwise, and always "" for a saved meal, which has no weight given.
    public var weightNote: String {
        FoodWeight.weightMismatch(weightG, items.map(\.numbers))
    }

    /// `+ Add a food`: a blank food at the end.
    public mutating func addFood() {
        items.append(.blank())
    }

    /// `Remove`: the food goes, and a blank one takes its place when it was the last, so there is
    /// always one to type into.
    public mutating func removeFood(id: UUID) {
        items.removeAll { $0.id == id }
        if items.isEmpty { items.append(.blank()) }
    }

    /// The body Save sends, built as `save` in `viewMeal` builds it; nil when no food has a name, and
    /// then the screen says `needsAFood` and sends nothing.
    ///
    /// - Only foods whose name has more than white space are sent, each with its name and portion as
    ///   typed (the server trims them) and its numbers read by `number`, not rounded. A weight of 0 or
    ///   none is sent as null.
    /// - The title is the one typed, trimmed, or else the first food's name.
    /// - The part of the day is left out when there is none, which on an edit leaves the stored one
    ///   alone.
    /// - A new meal from an admin's estimate names its comparison; an edit never does.
    public func body() -> MealBody? {
        let named = items.filter { !JS.trim($0.name).isEmpty }
        guard let first = named.first else { return nil }
        let foods = named.map { item -> MealBody.Item in
            let amounts = item.numbers
            let grams = Numbers.num(amounts.grams)
            return MealBody.Item(
                name: item.name, portion: item.portion, grams: grams > 0 ? grams : nil,
                calories: Numbers.num(amounts.calories), proteinG: Numbers.num(amounts.proteinG),
                carbsG: Numbers.num(amounts.carbsG), fatG: Numbers.num(amounts.fatG)
            )
        }
        let trimmed = JS.trim(title)
        let link = id == nil ? comparison : nil
        return MealBody(
            day: day, source: source, note: note, items: foods, slot: slot,
            title: trimmed.isEmpty ? first.name : trimmed, thumb: photo, thumbFrom: thumbFrom,
            comparisonID: link?.id, pickedModel: link?.pickedModel
        )
    }
}

/// The body of POST /api/meals and PUT /api/meals/:id (`Meal` in server/meal-routes.js), as `JSON.stringify`
/// writes the page's: a key whose value is `undefined` is left out, and `null` is written.
public struct MealBody: Encodable, Equatable, Sendable {
    public var day: String
    public var source: Meal.Source
    public var note: String
    public var items: [Item]
    /// Left out when nil.
    public var slot: String?
    public var title: String
    /// `.keep` leaves `thumb` out, `.none` writes `thumb: null`.
    public var thumb: MealDraft.Photo
    /// Left out when nil.
    public var thumbFrom: Int?
    /// An admin's new meal: the comparison it came from. Left out when nil.
    public var comparisonID: Int?
    /// With `comparisonID`: the model whose estimate was used. Left out when nil.
    public var pickedModel: String?
    /// A new meal from "Use up what's left": the saved lookup its food came from, which the server then
    /// marks logged. Left out when nil.
    public var lookupID: Int?

    public init(
        day: String, source: Meal.Source, note: String, items: [Item], slot: String?, title: String,
        thumb: MealDraft.Photo, thumbFrom: Int?, comparisonID: Int? = nil, pickedModel: String? = nil, lookupID: Int? = nil
    ) {
        self.day = day
        self.source = source
        self.note = note
        self.items = items
        self.slot = slot
        self.title = title
        self.thumb = thumb
        self.thumbFrom = thumbFrom
        self.comparisonID = comparisonID
        self.pickedModel = pickedModel
        self.lookupID = lookupID
    }

    public struct Item: Encodable, Equatable, Sendable {
        public var name: String
        public var portion: String
        /// Written as null when nil.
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

        enum CodingKeys: String, CodingKey {
            case name, portion, grams, calories
            case proteinG = "protein_g"
            case carbsG = "carbs_g"
            case fatG = "fat_g"
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(name, forKey: .name)
            try c.encode(portion, forKey: .portion)
            if let grams {
                try c.encode(plain(grams), forKey: .grams)
            } else {
                try c.encodeNil(forKey: .grams)
            }
            try c.encode(plain(calories), forKey: .calories)
            try c.encode(plain(proteinG), forKey: .proteinG)
            try c.encode(plain(carbsG), forKey: .carbsG)
            try c.encode(plain(fatG), forKey: .fatG)
        }

        /// -0 as 0, as `JSON.stringify` writes it. `num` keeps a typed "-0" as -0.
        private func plain(_ x: Double) -> Double { x == 0 ? 0 : x }
    }

    enum CodingKeys: String, CodingKey {
        case day, source, note, items, slot, title, thumb
        case thumbFrom = "thumb_from"
        case comparisonID = "comparison_id"
        case pickedModel = "picked_model"
        case lookupID = "lookup_id"
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(day, forKey: .day)
        try c.encode(source, forKey: .source)
        try c.encode(note, forKey: .note)
        try c.encode(items, forKey: .items)
        try c.encodeIfPresent(slot, forKey: .slot)
        try c.encode(title, forKey: .title)
        switch thumb {
        case .keep: break
        case .none: try c.encodeNil(forKey: .thumb)
        case .jpeg(let dataURL): try c.encode(dataURL, forKey: .thumb)
        }
        try c.encodeIfPresent(thumbFrom, forKey: .thumbFrom)
        try c.encodeIfPresent(comparisonID, forKey: .comparisonID)
        try c.encodeIfPresent(pickedModel, forKey: .pickedModel)
        try c.encodeIfPresent(lookupID, forKey: .lookupID)
    }
}
