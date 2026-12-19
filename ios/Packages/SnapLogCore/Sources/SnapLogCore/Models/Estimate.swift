/// The body of POST /api/analyze (`EstimateRequest` in server/ai-routes.js), as `sendToAi` in public/app.js
/// sends it: `{ image: c.image, note: c.text, weight_g: weight?.grams }`, written as `JSON.stringify`
/// writes it. The server needs a photo or words, and refuses with "Add a photo or describe the meal."
public struct EstimateRequest: Encodable, Equatable, Sendable {
    /// The AI's copy of the photo (`ShrunkPhoto.forAI`) as a data URL, `data:image/jpeg;base64,...`, or
    /// nil for words alone, written as `image: null`.
    public var image: String?
    /// The words as typed, not trimmed: the server trims them.
    public var note: String
    /// The weight of the food in grams (`FoodWeight.weightInGrams`), left out when none was given.
    public var weightG: Double?

    public init(image: String?, note: String, weightG: Double?) {
        self.image = image
        self.note = note
        self.weightG = weightG
    }

    enum CodingKeys: String, CodingKey {
        case image, note
        case weightG = "weight_g"
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let image {
            try c.encode(image, forKey: .image)
        } else {
            try c.encodeNil(forKey: .image)
        }
        try c.encode(note, forKey: .note)
        try c.encodeIfPresent(weightG, forKey: .weightG)
    }
}

/// The answer of POST /api/analyze: `{ estimate }`, and for an admin `{ estimate, comparison }`, the
/// same meal as other models estimated it (issue #45, "The admin's comparison" in docs/ai-calls.md).
public struct EstimateAnswer: Decodable, Equatable, Sendable {
    /// The usual model's estimate: what everyone gets, and what the draft starts from.
    public let estimate: Estimate
    /// An admin's comparison, or nil. The app reads only what saving the meal needs; the screen that
    /// shows each model's estimate is not in the app.
    public let comparison: Comparison?
}

/// The AI's estimate of a meal: `EstimateSchema` in server/analyze.js, after `fitEstimate` has held
/// every number in range (a weight of 0 means the AI gave none).
public struct Estimate: Decodable, Equatable, Sendable {
    /// False when the AI saw no food or drink; then `title` is "" and `items` is empty.
    public let isFood: Bool
    public let title: String
    /// The foods, with the keys of a saved meal's foods.
    public let items: [MealItem]
    /// "low", "medium" or "high", shown as it came.
    public let confidence: String
    /// What the AI said of the photo.
    public let notes: String

    public init(isFood: Bool, title: String, items: [MealItem], confidence: String, notes: String) {
        self.isFood = isFood
        self.title = title
        self.items = items
        self.confidence = confidence
        self.notes = notes
    }

    enum CodingKeys: String, CodingKey {
        case title, items, confidence, notes
        case isFood = "is_food"
    }
}

/// An admin's comparison: its id and each model's result, the usual model's first. Each result also
/// carries the model's estimate (or its error), time, tokens and cost; the app reads only the model.
public struct Comparison: Decodable, Equatable, Sendable {
    public let id: Int
    public let results: [Result]

    public struct Result: Decodable, Equatable, Sendable {
        /// The model asked, such as "claude-opus-5-5".
        public let model: String
    }
}

extension MealDraft {
    /// `draftFromEstimate` in public/app.js: the editor's "Check the estimate", on the day Today showed
    /// and in the part of the day the Log screen had pressed.
    ///
    /// - `thumb` is the photo's small copy as a data URL, nil for words alone. A meal with one is a
    ///   photo's (`source: "photo"`) and keeps it; one without is `manual` and saves `thumb: null`.
    /// - The title is the AI's, or "" when it saw no food; the foods are its foods, each weight of 0
    ///   left empty, or one blank food when it saw none.
    /// - `note` is the words as typed, trimmed; `weightG` the grams sent, if any (`weightNote`).
    /// - An admin's comparison is linked to the meal when it is saved, with the usual model's estimate
    ///   as the one used: what the page sends when the admin picks no other model.
    public init(estimate answer: EstimateAnswer, day: String, slot: String?, thumb: String?, note: String, weightG: Double?) {
        let estimate = answer.estimate
        let items = estimate.isFood && !estimate.items.isEmpty
            ? estimate.items.map { item in
                Item(saved: MealItem(
                    name: item.name, portion: item.portion, grams: (item.grams ?? 0) > 0 ? item.grams : nil,
                    calories: item.calories, proteinG: item.proteinG, carbsG: item.carbsG, fatG: item.fatG
                ))
            }
            : [Item.blank()]
        self.init(
            id: nil, day: day, source: thumb == nil ? .manual : .photo, title: estimate.isFood ? estimate.title : "",
            note: JS.trim(note), slot: slot, items: items, photo: thumb.map(Photo.jpeg) ?? .none,
            ai: AINote(isFood: estimate.isFood, confidence: estimate.confidence, notes: estimate.notes), weightG: weightG,
            comparison: answer.comparison.map { ComparisonLink(id: $0.id, pickedModel: $0.results.first?.model) }
        )
    }

    /// The Log screen's "Numbers": a new meal with one blank food, on the day Today showed and in the
    /// part of the day pressed, with the words typed as its note, trimmed. A photo chosen is not kept, as
    /// on the page.
    public static func numbers(day: String, slot: String?, note: String) -> MealDraft {
        MealDraft(
            id: nil, day: day, source: .manual, title: "", note: JS.trim(note), slot: slot, items: [.blank()], photo: .none
        )
    }
}
