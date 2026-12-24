/// The answer of GET /api/meals/recent in server/meal-routes.js, with or without `?q=`: the person's latest
/// meals, newest first, a meal logged several times listed once, as it was the last time.
public struct RecentMeals: Decodable, Equatable, Sendable {
    /// At most 100.
    public let meals: [Meal]
    /// The list stopped at its limit, so there are older meals it leaves out: a search then asks the
    /// server, which looks through all of them.
    public let more: Bool

    public init(meals: [Meal], more: Bool) {
        self.meals = meals
        self.more = more
    }

    enum CodingKeys: String, CodingKey {
        case meals, more
    }

    /// The page reads `more` as `!!more`, so a missing one is false.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        meals = try c.decode([Meal].self, forKey: .meals)
        more = try c.decodeIfPresent(Bool.self, forKey: .more) ?? false
    }
}
