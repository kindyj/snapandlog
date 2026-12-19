/// A day as Today shows it: the answer of GET /api/days/:day in server/meal-routes.js. Each key is named in
/// `CodingKeys` as the server spells it; the decoder has no key strategy (docs/ios.md).
public struct DayAnswer: Decodable, Equatable, Sendable {
    /// The day asked for, "YYYY-MM-DD", as the server read it.
    public let day: String
    /// The day's calorie goal: the calculated plan's when there is one for the day, else the fixed one.
    public let calorieGoal: Int
    /// The day's protein goal in grams (issue #85): the person's own, else their goal weight in pounds;
    /// nil when there is neither.
    public let proteinGoalG: Int?
    /// True when `proteinGoalG` is the person's own number.
    public let proteinGoalOwn: Bool
    /// How the calculated goal was worked out, or nil when there is no plan or no weight to work from.
    public let plan: DayPlan?
    /// The day's meals, in the order they were made.
    public let meals: [Meal]
    /// The whole database is full (issue #93): nothing new can be saved until room is made.
    public let storageFull: Bool
    /// Sent to admins only, and nil while all is well: the backups have stopped.
    public let backupWarning: String?
    /// Admins only: Anthropic has stopped the AI at a spend limit.
    public let aiWarning: String?
    /// Admins only: the database is past its warning size or full.
    public let storageWarning: String?
    /// Admins only: the free AI uses' monthly budget is spent or cannot be read (issue #65).
    public let budgetWarning: String?

    enum CodingKeys: String, CodingKey {
        case day, plan, meals
        case calorieGoal = "calorie_goal"
        case proteinGoalG = "protein_goal_g"
        case proteinGoalOwn = "protein_goal_own"
        case storageFull = "storage_full"
        case backupWarning = "backup_warning"
        case aiWarning = "ai_warning"
        case storageWarning = "storage_warning"
        case budgetWarning = "budget_warning"
    }
}

/// How a day's calculated goal was worked out: `planForDay` in server/plan.js. The page says it in one
/// line (`planLine` in public/app.js), which the app does not show yet.
public struct DayPlan: Decodable, Equatable, Sendable {
    public let calorieGoal: Int
    /// The goal is held at the minimum for the person's sex.
    public let floored: Bool
    /// What the person burns in a day, in calories.
    public let tdee: Int
    /// Calories under `tdee` that lose the chosen pace.
    public let deficit: Int
    /// Calories added back (under the goal-weight line) or cut (over it); 0 when on it.
    public let adjustment: Int
    /// The weight the plan worked from, to one decimal place.
    public let weightLb: Double
    /// Where the goal-weight line is on the day, or nil with no goal weight.
    public let goalWeightLb: Double?
    /// The person is at or under their goal weight, so the goal is to hold it.
    public let reachedGoal: Bool

    enum CodingKeys: String, CodingKey {
        case floored, tdee, deficit, adjustment
        case calorieGoal = "calorie_goal"
        case weightLb = "weight_lb"
        case goalWeightLb = "goal_weight_lb"
        case reachedGoal = "reached_goal"
    }
}

/// A saved meal as the server lists it: `withItems` in server/meal-routes.js, in GET /api/days/:day and
/// GET /api/meals/recent.
public struct Meal: Decodable, Equatable, Sendable, Identifiable {
    public let id: Int
    /// The phone's local date it was logged on, "YYYY-MM-DD".
    public let day: String
    public let title: String
    public let note: String
    public let source: Source
    /// "breakfast", "lunch", "dinner" or "snack" (`Slots`), or nil for an entry made before the parts
    /// of the day. A part this app does not know is kept as it came, and shown under "Earlier entries".
    public let slot: String?
    /// The photo's tag, which its address carries (`/api/meals/<id>/thumb?v=<tag>`), or nil when the
    /// meal has no photo.
    public let thumbV: String?
    /// The same as `thumbV != nil`, for a page from before the tags.
    public let hasThumb: Bool
    /// The foods, in their order.
    public let items: [MealItem]

    public init(
        id: Int, day: String, title: String, note: String, source: Source, slot: String?, thumbV: String?, hasThumb: Bool,
        items: [MealItem]
    ) {
        self.id = id
        self.day = day
        self.title = title
        self.note = note
        self.source = source
        self.slot = slot
        self.thumbV = thumbV
        self.hasThumb = hasThumb
        self.items = items
    }

    /// The meal's calories, as its card on Today shows them before rounding: `totals(m.items).calories`.
    public var calories: Double { Nutrients.totals(items).calories }

    /// How the meal was first made: "photo" (from a photo's estimate) or "manual". Any other text is
    /// kept, not refused, as `User.Role` is.
    public struct Source: RawRepresentable, Codable, Hashable, Sendable {
        public let rawValue: String
        public init(rawValue: String) { self.rawValue = rawValue }
        public static let photo = Source(rawValue: "photo")
        public static let manual = Source(rawValue: "manual")

        public init(from decoder: any Decoder) throws {
            rawValue = try decoder.singleValueContainer().decode(String.self)
        }

        public func encode(to encoder: any Encoder) throws {
            var container = encoder.singleValueContainer()
            try container.encode(rawValue)
        }
    }

    enum CodingKeys: String, CodingKey {
        case id, day, title, note, source, slot, items
        case thumbV = "thumb_v"
        case hasThumb = "has_thumb"
    }
}

/// One food of a saved meal. The numbers are as stored; the page reads each through `num`, so one
/// missing counts as 0 (`Nutrients.totals`).
public struct MealItem: Decodable, Equatable, Sendable, FoodNumbers {
    public let name: String
    /// What the person or the AI called the amount, such as "1 cup"; "" when none.
    public let portion: String
    /// What the food weighed, or nil when that is not known.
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

    enum CodingKeys: String, CodingKey {
        case name, portion, grams, calories
        case proteinG = "protein_g"
        case carbsG = "carbs_g"
        case fatG = "fat_g"
    }
}

/// The answer to saving a meal: POST /api/meals (201) and PUT /api/meals/:id (200).
public struct MealSaved: Decodable, Equatable, Sendable {
    public let id: Int
    /// How many photos were taken off the person's oldest meals to make room for this one's (0 when
    /// none, and always 0 for a meal with no new photo).
    public let photosRemoved: Int

    public init(id: Int, photosRemoved: Int) {
        self.id = id
        self.photosRemoved = photosRemoved
    }

    /// What Today says after the save: `photosRemovedNotice` in public/app.js. Nil when no photo was
    /// taken off.
    public var notice: String? {
        if photosRemoved == 0 { return nil }
        let which = photosRemoved == 1
            ? "the photo from your oldest meal was"
            : "the photos from your \(photosRemoved) oldest meals were"
        return "Your account's room for photos is full, so \(which) removed. The meals themselves are kept."
    }

    enum CodingKeys: String, CodingKey {
        case id
        case photosRemoved = "photos_removed"
    }
}
